import { NextResponse, after, type NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { submissions } from "@/db/schema";
import { getEnv } from "@/lib/env";
import { verifySignature } from "@/lib/hmac";
import { getSourceSecret } from "@/lib/ingest-sources";
import { sendSms } from "@/lib/sms";
import { forwardToTriage, triageHandoffConfig } from "@/lib/triage-handoff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const IngestPayload = z.object({
  form_type: z.string().min(1).max(120),
  submitter_email: z.string().email().max(255).optional(),
  submitter_name: z.string().min(1).max(255).optional(),
  priority: z.enum(["normal", "high"]).default("normal"),
  payload: z.record(z.string(), z.unknown()),
});

function reject(status: number): NextResponse {
  return NextResponse.json({ ok: false }, { status });
}

// W3C trace context (https://www.w3.org/TR/trace-context/): version-traceid-spanid-flags.
// An all-zero trace or span id is invalid per spec, but a simple shape check is enough here —
// a malformed value just means we store nothing, same as a sender that sent no header.
const TRACEPARENT_RE = /^[0-9a-f]{2}-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/;

/**
 * Capture ONLY the W3C trace-context headers from the incoming request, never headers wholesale.
 * traceparent is trace id + span id + flags (not PII); tracestate is vendor key=value pairs,
 * capped at the spec's 512-char limit and only kept alongside a valid traceparent.
 * Persisted with the submission so the async hop to the triage agent can continue the trace.
 */
function extractTraceContext(request: NextRequest): {
  traceparent: string | null;
  tracestate: string | null;
} {
  const traceparent = request.headers.get("traceparent");
  if (!traceparent || !TRACEPARENT_RE.test(traceparent)) {
    return { traceparent: null, tracestate: null };
  }
  const rawState = request.headers.get("tracestate");
  const tracestate = rawState && rawState.length <= 512 ? rawState : null;
  return { traceparent, tracestate };
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const source = request.headers.get("x-witus-source");
  const timestamp = request.headers.get("x-witus-timestamp");
  const signatureHeader = request.headers.get("x-witus-signature");

  if (!source || !timestamp || !signatureHeader) {
    return reject(401);
  }

  const secret = getSourceSecret(source);
  if (!secret) {
    console.warn("[ingest] unknown source");
    return reject(401);
  }

  const signature = signatureHeader.startsWith("sha256=")
    ? signatureHeader.slice("sha256=".length)
    : signatureHeader;

  const rawBody = await request.text();

  if (!verifySignature({ secret, timestamp, rawBody, signature })) {
    console.warn("[ingest] hmac verify failed source=%s", source);
    return reject(401);
  }

  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    console.warn("[ingest] invalid JSON source=%s", source);
    return reject(400);
  }

  const parsed = IngestPayload.safeParse(json);
  if (!parsed.success) {
    console.warn("[ingest] schema invalid source=%s", source);
    return reject(400);
  }

  // Trace context from the sending app, persisted with the row and forwarded on the triage hop.
  const trace = extractTraceContext(request);

  const db = getDb();
  let submissionId: string | undefined;
  try {
    const inserted = await db
      .insert(submissions)
      .values({
        source,
        formType: parsed.data.form_type,
        submitterEmail: parsed.data.submitter_email ?? null,
        submitterName: parsed.data.submitter_name ?? null,
        payload: parsed.data.payload,
        priority: parsed.data.priority,
        receivedVia: "webhook",
        traceparent: trace.traceparent,
        tracestate: trace.tracestate,
      })
      .returning({ id: submissions.id });
    submissionId = inserted[0]?.id;
  } catch (err) {
    // Log error code only. Drizzle includes query params (which include
    // submitter email + payload) in its default error shape; never surface that.
    const code = err instanceof Error ? err.name : "UnknownError";
    console.error("[ingest] insert failed source=%s err=%s", source, code);
    return reject(500);
  }

  if (!submissionId) {
    console.error("[ingest] insert returned no id source=%s", source);
    return reject(500);
  }

  console.log(
    "[ingest] accepted source=%s form_type=%s id=%s",
    source,
    parsed.data.form_type,
    submissionId
  );

  if (parsed.data.priority === "high") {
    const result = await sendSms({
      text: `WitUS Inbox: new high-priority ${source}/${parsed.data.form_type}. Triage at https://inbox.witus.online/inbox/${submissionId}`,
    });
    if (!result.ok) {
      console.error("[sms] failed detail=%s", result.detail);
    }
  }

  // Fire-and-forget: hand the full submission to the WitUS Triage Agent. The
  // agent owns its own DB, so it needs the whole payload, not just an id.
  // Runs via after() so a slow/failed triage call never delays or fails this
  // response. Retries with backoff when it is safe to, and logs (never
  // silently skips) when the settings are unset (lib/triage-handoff.ts).
  const handoff = triageHandoffConfig(getEnv(), { submissionId, source });
  if (handoff) {
    const startBody = {
      submissionId,
      source,
      formType: parsed.data.form_type,
      submitterEmail: parsed.data.submitter_email ?? null,
      submitterName: parsed.data.submitter_name ?? null,
      payload: parsed.data.payload,
      priority: parsed.data.priority,
      receivedAt: new Date().toISOString(),
      // Additive: the sending app's W3C trace context (left out when the
      // sender didn't propagate one). The agent uses this to continue the
      // distributed trace across the async hop.
      traceparent: trace.traceparent,
      tracestate: trace.tracestate,
    };
    after(async () => {
      await forwardToTriage(handoff, startBody);
    });
  }

  return NextResponse.json({ ok: true, id: submissionId }, { status: 200 });
}
