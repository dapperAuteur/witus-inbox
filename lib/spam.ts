// lib/spam.ts
// Spam verdicts on submissions (added 2026-12-09, BAM: "am I able to mark
// submissions as likely spam or spam in Inbox?").
//
//   likely_spam   a suspicion. Stays in the default list with a badge until confirmed.
//   spam          confirmed. Leaves the default list; the Spam view shows it.
//   not_spam      a real submission that looked like spam. Kept so the spam report
//                 can compare spam with what is not.
//   (clear)       back to "not judged" (NULL).
//
// Every change writes one row to spam_verdict_event (append-only), so a verdict can
// always be undone and the history says who changed what, when, and from what.
// A verdict never replies, never deletes and never texts anyone: this module and its
// route import nothing that sends.
//
// Two callers post here (POST /api/submissions/spam):
//   - the detail page's Spam buttons and the list's bulk bar, as plain HTML form
//     posts (no JavaScript needed), answered with a 303 back to the page;
//   - fetch() callers with JSON, answered with JSON.
// Pure apart from building SQL (no env, no db connection, no next/*), so
// lib/spam.test.ts can pin it.

import { sql, type SQL } from "drizzle-orm";
import { cleanIds, safeReturnPath } from "./archive";

export const SPAM_VERDICTS = ["likely_spam", "spam", "not_spam"] as const;
export type SpamVerdict = (typeof SPAM_VERDICTS)[number];

/** What a button can ask for: a verdict, or "clear" (back to not judged). */
export const VERDICT_CHOICES = [...SPAM_VERDICTS, "clear"] as const;
export type VerdictChoice = (typeof VERDICT_CHOICES)[number];

export const VERDICT_LABELS: Record<SpamVerdict, string> = {
  likely_spam: "Likely spam",
  spam: "Spam",
  not_spam: "Not spam",
};

/** Where a verdict came from. Phase 2 (plans/03) adds the Triage Agent. */
export type VerdictSource = "inbox-ui" | "triage-agent";
/** `admin` is the Inbox operator; `agent` is reserved for phase 2. */
export type VerdictRole = "admin" | "agent";

export const MAX_REASON_LENGTH = 500;

export function isSpamVerdict(value: unknown): value is SpamVerdict {
  return typeof value === "string" && (SPAM_VERDICTS as readonly string[]).includes(value);
}

function isVerdictChoice(value: unknown): value is VerdictChoice {
  return typeof value === "string" && (VERDICT_CHOICES as readonly string[]).includes(value);
}

export interface VerdictRequest {
  ids: string[];
  /** null clears the verdict. */
  verdict: SpamVerdict | null;
  reason: string | null;
  /** Where a form post goes back to. Always a same-site /inbox path. */
  returnTo: string;
}

/** An optional free-text reason: trimmed, capped, and null when blank. */
export function cleanReason(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/\s+/g, " ").trim();
  if (!trimmed) return null;
  return trimmed.slice(0, MAX_REASON_LENGTH);
}

/** A form post: `id` (repeatable), `verdict=likely_spam|spam|not_spam|clear`, optional `reason`, `return`. */
export function parseVerdictForm(form: FormData): VerdictRequest | null {
  const choice = form.get("verdict");
  if (!isVerdictChoice(choice)) return null;
  const ids = cleanIds(form.getAll("id"));
  if (!ids) return null;
  return {
    ids,
    verdict: choice === "clear" ? null : choice,
    reason: cleanReason(form.get("reason")),
    returnTo: safeReturnPath(form.get("return")),
  };
}

/** A JSON body: `{ ids: string[], verdict: "likely_spam" | "spam" | "not_spam" | "clear", reason?: string }`. */
export function parseVerdictJson(body: unknown): VerdictRequest | null {
  if (!body || typeof body !== "object") return null;
  const { ids, verdict, reason } = body as { ids?: unknown; verdict?: unknown; reason?: unknown };
  if (!Array.isArray(ids) || !isVerdictChoice(verdict)) return null;
  const clean = cleanIds(ids);
  if (!clean) return null;
  return {
    ids: clean,
    verdict: verdict === "clear" ? null : verdict,
    reason: cleanReason(reason),
    returnTo: "/inbox",
  };
}

export interface SetVerdictArgs {
  ids: string[];
  verdict: SpamVerdict | null;
  actor: string;
  role: VerdictRole;
  source: VerdictSource;
  reason: string | null;
}

/**
 * One statement that sets the verdict on every listed submission whose verdict
 * actually changes, and writes one spam_verdict_event row per changed submission
 * with the verdict it had before. Rows whose verdict is already the requested one
 * are left alone and get no event row, so pressing Spam twice records one change.
 * One statement is one transaction on Postgres, so the submission and its event
 * row can never disagree. Returns `submission_id` of each changed row.
 *
 * Table and column names are written out because an UPDATE's SET list cannot take
 * the qualified names drizzle renders; lib/spam.test.ts checks them against
 * db/schema.ts.
 */
export function setVerdictSql(args: SetVerdictArgs): SQL {
  const idList = sql.join(
    args.ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const verdict = args.verdict === null ? sql`null::spam_verdict` : sql`${args.verdict}::spam_verdict`;
  // Clearing empties who and when too: NULL means "not judged", with no stale name.
  const by = args.verdict === null ? sql`null` : sql`${args.actor}`;
  const at = args.verdict === null ? sql`null` : sql`now()`;
  return sql`with prev as (
  select id, spam_verdict as previous from submission where id in (${idList}) for update
),
changed as (
  update submission as s
     set spam_verdict = ${verdict}, spam_verdict_by = ${by}, spam_verdict_at = ${at}
    from prev
   where s.id = prev.id and prev.previous is distinct from ${verdict}
  returning s.id, prev.previous
)
insert into spam_verdict_event (submission_id, verdict, previous_verdict, actor, role, source, reason)
select id, ${verdict}, previous, ${args.actor}, ${args.role}, ${args.source}::spam_verdict_source, ${args.reason}::text
  from changed
returning submission_id`;
}

/** The number of rows a `db.execute()` result carries (neon-http returns `{ rows }`). */
export function executedRowCount(result: unknown): number {
  if (Array.isArray(result)) return result.length;
  if (result && typeof result === "object") {
    const rows = (result as { rows?: unknown }).rows;
    if (Array.isArray(rows)) return rows.length;
  }
  return 0;
}

/** The `?done=` key a verdict change returns with. */
export type VerdictDoneKey = "marked_spam" | "marked_likely_spam" | "marked_not_spam" | "cleared_verdict";

export function verdictDoneKey(verdict: SpamVerdict | null): VerdictDoneKey {
  if (verdict === "spam") return "marked_spam";
  if (verdict === "likely_spam") return "marked_likely_spam";
  if (verdict === "not_spam") return "marked_not_spam";
  return "cleared_verdict";
}

/** The list's one-line notice for `?done=&n=` after a verdict change, or null. */
export function verdictNotice(done: unknown, n: unknown): string | null {
  const count = Number.parseInt(typeof n === "string" ? n : "", 10);
  if (!Number.isFinite(count) || count < 0) return null;
  const what = count === 1 ? "1 submission" : `${count} submissions`;
  if (done === "marked_spam") return `Marked ${what} as spam. Spam is hidden from the inbox; the Spam chip shows it.`;
  if (done === "marked_likely_spam") return `Marked ${what} as likely spam. They stay in the inbox with a badge until you confirm.`;
  if (done === "marked_not_spam") return `Marked ${what} as not spam.`;
  if (done === "cleared_verdict") return `Cleared the spam verdict on ${what}.`;
  return null;
}

/** The notice on a submission's own page after a verdict change on it, or null. */
export function verdictDetailNotice(done: unknown, n?: unknown): string | null {
  // n=0 means the verdict was already the one asked for: nothing changed, no history row.
  const unchanged = n === "0";
  if (done === "marked_spam") return unchanged ? "Already marked spam." : "Marked spam. It is hidden from the inbox and listed under Spam. Nothing was sent or deleted.";
  if (done === "marked_likely_spam") return unchanged ? "Already marked likely spam." : "Marked likely spam. It stays in the inbox with a badge until you confirm.";
  if (done === "marked_not_spam") return unchanged ? "Already marked not spam." : "Marked not spam.";
  if (done === "cleared_verdict") return unchanged ? "No spam verdict to clear." : "Spam verdict cleared.";
  return null;
}
