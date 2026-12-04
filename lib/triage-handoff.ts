import "server-only";
import { signPayload } from "./hmac";

/**
 * Hand-off of a stored submission to the WitUS Triage Agent's
 * `POST /api/triage/start` (guardrail gap W6, triage-agent task 21).
 *
 * Before: one attempt, and skipped silently when the env vars were unset, so
 * a blip or a missing setting meant a submission was never triaged and nobody
 * knew. Now:
 *   - a skip is logged with the names of the missing variables (never values);
 *   - a failed attempt is retried with backoff, but only when retrying is safe:
 *     a network error before any response, 429, 500, 502 or 503. A 504 or a
 *     client timeout is NOT retried, because the first attempt may still be
 *     running on the agent and a retry would open a second triage run for the
 *     same submission. Other 4xx (bad signature, bad body) are not retried
 *     because they would fail the same way;
 *   - each attempt is signed afresh (the agent rejects stale timestamps);
 *   - null fields are left out of the body: the agent's schema takes
 *     `optional()` strings, which reject `null`.
 */

export interface TriageStartBody {
  submissionId: string;
  source: string;
  formType: string;
  submitterEmail?: string | null;
  submitterName?: string | null;
  payload: Record<string, unknown>;
  priority: "normal" | "high";
  receivedAt: string;
  traceparent?: string | null;
  tracestate?: string | null;
}

export interface TriageHandoffConfig {
  url: string;
  secret: string;
}

export type HandoffOutcome =
  | { result: "delivered"; attempts: number; status: number }
  | { result: "rejected"; attempts: number; status: number }
  | { result: "gave_up"; attempts: number; status?: number; error?: string }
  | { result: "skipped"; missing: string[] };

export interface HandoffOptions {
  /** Total attempts, including the first. Default 3. */
  maxAttempts?: number;
  /** Delays before attempt 2, 3, ... in ms. Default [1000, 3000]. */
  backoffMs?: number[];
  /** Per-attempt timeout in ms. Default 65s, past the agent's 60s maxDuration. */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

const RETRYABLE_STATUS = new Set([429, 500, 502, 503]);

/**
 * Read the hand-off settings. Returns null, and logs which names are unset,
 * when either is missing: the submission is stored, but it will not be
 * triaged, and the log says so.
 */
export function triageHandoffConfig(
  env: { TRIAGE_START_URL?: string; TRIAGE_INGEST_SECRET?: string },
  context: { submissionId: string; source: string },
): TriageHandoffConfig | null {
  const missing = [
    env.TRIAGE_START_URL ? null : "TRIAGE_START_URL",
    env.TRIAGE_INGEST_SECRET ? null : "TRIAGE_INGEST_SECRET",
  ].filter((n): n is string => n !== null);
  if (missing.length > 0) {
    console.warn(
      "[triage] hand-off skipped: %s not set; submission id=%s source=%s will not be triaged",
      missing.join(" and "),
      context.submissionId,
      context.source,
    );
    return null;
  }
  return { url: env.TRIAGE_START_URL!, secret: env.TRIAGE_INGEST_SECRET! };
}

/** JSON body with null and undefined fields left out. */
export function serializeStartBody(body: TriageStartBody): string {
  const clean = Object.fromEntries(
    Object.entries(body).filter(([, v]) => v !== null && v !== undefined),
  );
  return JSON.stringify(clean);
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function forwardToTriage(
  config: TriageHandoffConfig,
  body: TriageStartBody,
  options: HandoffOptions = {},
): Promise<HandoffOutcome> {
  const maxAttempts = options.maxAttempts ?? 3;
  const backoff = options.backoffMs ?? [1000, 3000];
  const timeoutMs = options.timeoutMs ?? 65_000;
  const doFetch = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? defaultSleep;
  const raw = serializeStartBody(body);
  const id = body.submissionId;

  let lastStatus: number | undefined;
  let lastError: string | undefined;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (attempt > 1) {
      await sleep(backoff[Math.min(attempt - 2, backoff.length - 1)] ?? 0);
    }
    const { timestamp, signature } = signPayload(config.secret, raw);
    try {
      const res = await doFetch(config.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-triage-timestamp": timestamp,
          "x-triage-signature": `sha256=${signature}`,
        },
        body: raw,
        cache: "no-store",
        signal: AbortSignal.timeout(timeoutMs),
      });
      lastStatus = res.status;
      if (res.ok) {
        if (attempt > 1) {
          console.log("[triage] hand-off delivered id=%s attempt=%d", id, attempt);
        }
        return { result: "delivered", attempts: attempt, status: res.status };
      }
      if (!RETRYABLE_STATUS.has(res.status)) {
        console.error(
          "[triage] start webhook rejected id=%s status=%d attempt=%d (not retried)",
          id,
          res.status,
          attempt,
        );
        return { result: "rejected", attempts: attempt, status: res.status };
      }
      console.warn(
        "[triage] start webhook status=%d id=%s attempt=%d/%d",
        res.status,
        id,
        attempt,
        maxAttempts,
      );
    } catch (err) {
      // Error class only; never the URL or the payload.
      const code = err instanceof Error ? err.name : "UnknownError";
      lastError = code;
      if (code === "TimeoutError" || code === "AbortError") {
        console.error(
          "[triage] start webhook timed out id=%s attempt=%d (not retried: the agent may still be running it)",
          id,
          attempt,
        );
        return { result: "gave_up", attempts: attempt, error: code };
      }
      console.warn(
        "[triage] start webhook failed id=%s err=%s attempt=%d/%d",
        id,
        code,
        attempt,
        maxAttempts,
      );
    }
  }

  console.error(
    "[triage] hand-off gave up id=%s attempts=%d status=%s err=%s",
    id,
    maxAttempts,
    lastStatus ?? "none",
    lastError ?? "none",
  );
  return { result: "gave_up", attempts: maxAttempts, status: lastStatus, error: lastError };
}
