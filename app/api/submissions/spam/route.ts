import { NextResponse, type NextRequest } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getDb } from "@/db";
import { getEnv } from "@/lib/env";
import { isSameOrigin, returnUrlWithNotice, safeReturnPath } from "@/lib/archive";
import { isAdminEmail } from "@/lib/delete";
import {
  executedRowCount,
  parseVerdictForm,
  parseVerdictJson,
  setVerdictSql,
  verdictDoneKey,
  type VerdictRequest,
} from "@/lib/spam";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Set, change or clear the spam verdict on one or many submissions:
 * `verdict=likely_spam|spam|not_spam|clear`, optional `reason`.
 *
 * Every change writes one spam_verdict_event row (who, when, from what), in the same
 * statement as the change (lib/spam.ts, setVerdictSql). A verdict is only a label:
 * this route never replies, never deletes, never texts, and never changes the status
 * or the archive state. It imports nothing that sends.
 *
 * Locks, in order: proxy.ts (admin only on /api/submissions/*), a session whose email
 * is ADMIN_EMAIL (it is also the actor recorded in the history), and a same-origin
 * check for form posts.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  const session = await getServerSession(authOptions);
  const email = session?.user?.email;
  if (!email) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  if (!isAdminEmail(email, getEnv().ADMIN_EMAIL)) {
    return NextResponse.json({ ok: false }, { status: 403 });
  }

  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (!isSameOrigin(request.headers.get("origin"), host)) {
    return NextResponse.json({ ok: false }, { status: 403 });
  }

  const isJson = (request.headers.get("content-type") ?? "").includes("application/json");
  let parsed: VerdictRequest | null = null;
  let form: FormData | null = null;
  try {
    if (isJson) {
      parsed = parseVerdictJson(await request.json());
    } else {
      form = await request.formData();
      parsed = parseVerdictForm(form);
    }
  } catch {
    parsed = null;
  }
  if (!parsed) {
    if (isJson) return NextResponse.json({ ok: false }, { status: 400 });
    // A bulk form submitted with nothing ticked lands here: back to the same view, no notice.
    return NextResponse.redirect(new URL(safeReturnPath(form?.get("return")), request.url), 303);
  }

  let changed = 0;
  try {
    const result = await getDb().execute(
      setVerdictSql({
        ids: parsed.ids,
        verdict: parsed.verdict,
        actor: email.trim().toLowerCase(),
        role: "admin",
        source: "inbox-ui",
        reason: parsed.reason,
      }),
    );
    changed = executedRowCount(result);
  } catch (err) {
    const code = err instanceof Error ? err.name : "UnknownError";
    console.error("[spam] verdict=%s failed ids=%d err=%s", parsed.verdict ?? "clear", parsed.ids.length, code);
    return NextResponse.json({ ok: false }, { status: 500 });
  }

  // Counts only: no ids, names, emails or reasons in the log line.
  console.log("[spam] verdict=%s requested=%d changed=%d", parsed.verdict ?? "clear", parsed.ids.length, changed);
  if (isJson) return NextResponse.json({ ok: true, changed }, { status: 200 });
  return NextResponse.redirect(
    new URL(returnUrlWithNotice(parsed.returnTo, verdictDoneKey(parsed.verdict), changed), request.url),
    303,
  );
}
