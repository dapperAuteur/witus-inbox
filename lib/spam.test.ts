import { describe, expect, it } from "vitest";
import { PgDialect, getTableConfig } from "drizzle-orm/pg-core";
import { spamVerdict, spamVerdictEvents, spamVerdictSource, submissions } from "@/db/schema";
import { MAX_ARCHIVE_IDS, returnUrlWithNotice } from "./archive";
import {
  MAX_REASON_LENGTH,
  SPAM_VERDICTS,
  cleanReason,
  executedRowCount,
  parseVerdictForm,
  parseVerdictJson,
  setVerdictSql,
  verdictDetailNotice,
  verdictDoneKey,
  verdictNotice,
} from "./spam";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const dialect = new PgDialect();

function form(entries: Array<[string, string]>): FormData {
  const f = new FormData();
  for (const [k, v] of entries) f.append(k, v);
  return f;
}

describe("the verdict form (detail page and bulk bar)", () => {
  it("takes one or many ids, a verdict, a reason and the page to go back to", () => {
    expect(
      parseVerdictForm(form([["id", A], ["id", B], ["id", A], ["verdict", "spam"], ["reason", "  link   farm "], ["return", "/inbox?view=spam"]])),
    ).toEqual({ ids: [A, B], verdict: "spam", reason: "link farm", returnTo: "/inbox?view=spam" });
  });

  it("accepts each of the three verdicts, and clear as null", () => {
    for (const v of SPAM_VERDICTS) {
      expect(parseVerdictForm(form([["id", A], ["verdict", v]]))?.verdict).toBe(v);
    }
    expect(parseVerdictForm(form([["id", A], ["verdict", "clear"]]))).toEqual({
      ids: [A],
      verdict: null,
      reason: null,
      returnTo: "/inbox",
    });
  });

  it("refuses nothing ticked, a bad id, an unknown verdict, or too many ids", () => {
    expect(parseVerdictForm(form([["verdict", "spam"]]))).toBeNull();
    expect(parseVerdictForm(form([["id", "nope"], ["verdict", "spam"]]))).toBeNull();
    expect(parseVerdictForm(form([["id", A], ["verdict", "ham"]]))).toBeNull();
    expect(parseVerdictForm(form([["id", A], ["verdict", "delete"]]))).toBeNull();
    const many = Array.from({ length: MAX_ARCHIVE_IDS + 1 }, (_, i) =>
      ["id", `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`] as [string, string],
    );
    expect(parseVerdictForm(form([...many, ["verdict", "spam"]]))).toBeNull();
  });

  it("never sends the browser off-site", () => {
    expect(parseVerdictForm(form([["id", A], ["verdict", "spam"], ["return", "https://evil.example/inbox"]]))?.returnTo).toBe("/inbox");
    expect(parseVerdictForm(form([["id", A], ["verdict", "spam"], ["return", "//evil.example"]]))?.returnTo).toBe("/inbox");
  });

  it("keeps the reason optional, single-line and capped", () => {
    expect(cleanReason("   ")).toBeNull();
    expect(cleanReason(undefined)).toBeNull();
    expect(cleanReason("a\nb\tc")).toBe("a b c");
    expect(cleanReason("x".repeat(MAX_REASON_LENGTH + 50))).toHaveLength(MAX_REASON_LENGTH);
  });
});

describe("the JSON body", () => {
  it("takes ids, a verdict and an optional reason", () => {
    expect(parseVerdictJson({ ids: [A], verdict: "likely_spam", reason: "odd" })).toEqual({
      ids: [A],
      verdict: "likely_spam",
      reason: "odd",
      returnTo: "/inbox",
    });
    expect(parseVerdictJson({ ids: [A, B], verdict: "clear" })?.verdict).toBeNull();
  });

  it("refuses anything else", () => {
    expect(parseVerdictJson(null)).toBeNull();
    expect(parseVerdictJson({ ids: A, verdict: "spam" })).toBeNull();
    expect(parseVerdictJson({ ids: [A] })).toBeNull();
    expect(parseVerdictJson({ ids: [], verdict: "spam" })).toBeNull();
    expect(parseVerdictJson({ ids: [A], verdict: "SPAM" })).toBeNull();
  });
});

describe("the statement that records a verdict", () => {
  const render = (verdict: Parameters<typeof setVerdictSql>[0]["verdict"], reason: string | null = null) =>
    dialect.sqlToQuery(
      setVerdictSql({ ids: [A, B], verdict, actor: "admin@example.com", role: "admin", source: "inbox-ui", reason }),
    );

  it("updates only rows whose verdict changes, and writes one history row per change with the previous verdict", () => {
    const { sql, params } = render("spam", "link farm");
    expect(sql).toContain("select id, spam_verdict as previous from submission where id in ($1::uuid, $2::uuid) for update");
    expect(sql).toContain("update submission as s");
    expect(sql).toContain("prev.previous is distinct from");
    expect(sql).toContain("returning s.id, prev.previous");
    expect(sql).toContain("insert into spam_verdict_event (submission_id, verdict, previous_verdict, actor, role, source, reason)");
    expect(sql).toContain("from changed");
    expect(sql).toContain("returning submission_id");
    expect(params).toEqual([A, B, "spam", "admin@example.com", "spam", "spam", "admin@example.com", "admin", "inbox-ui", "link farm"]);
  });

  it("records who and when on a verdict, and empties both on Clear", () => {
    expect(render("likely_spam").sql).toContain("spam_verdict_at = now()");
    const cleared = render(null);
    expect(cleared.sql).toContain("set spam_verdict = null::spam_verdict, spam_verdict_by = null, spam_verdict_at = null");
    // The history row still names who cleared it.
    expect(cleared.params).toEqual([A, B, "admin@example.com", "admin", "inbox-ui", null]);
  });

  it("only names tables, columns and enum labels that db/schema.ts defines", () => {
    const sub = getTableConfig(submissions);
    expect(sub.name).toBe("submission");
    const subCols = sub.columns.map((c) => c.name);
    for (const c of ["id", "spam_verdict", "spam_verdict_by", "spam_verdict_at"]) expect(subCols).toContain(c);

    const ev = getTableConfig(spamVerdictEvents);
    expect(ev.name).toBe("spam_verdict_event");
    expect(ev.columns.map((c) => c.name).sort()).toEqual(
      ["actor", "created_at", "id", "previous_verdict", "reason", "role", "source", "submission_id", "verdict"].sort(),
    );
    expect(spamVerdict.enumName).toBe("spam_verdict");
    expect(spamVerdict.enumValues).toEqual([...SPAM_VERDICTS]);
    expect(spamVerdictSource.enumName).toBe("spam_verdict_source");
    expect(spamVerdictSource.enumValues).toContain("inbox-ui");
  });
});

describe("counting what changed", () => {
  it("reads neon-http's { rows } result and a plain array", () => {
    expect(executedRowCount({ rows: [{ submission_id: A }, { submission_id: B }] })).toBe(2);
    expect(executedRowCount([{ submission_id: A }])).toBe(1);
    expect(executedRowCount({ rows: [] })).toBe(0);
    expect(executedRowCount(undefined)).toBe(0);
  });
});

describe("the notices", () => {
  it("names each change on the list", () => {
    expect(verdictNotice(verdictDoneKey("spam"), "3")).toBe(
      "Marked 3 submissions as spam. Spam is hidden from the inbox; the Spam chip shows it.",
    );
    expect(verdictNotice(verdictDoneKey("likely_spam"), "1")).toContain("1 submission as likely spam");
    expect(verdictNotice(verdictDoneKey("not_spam"), "2")).toBe("Marked 2 submissions as not spam.");
    expect(verdictNotice(verdictDoneKey(null), "1")).toBe("Cleared the spam verdict on 1 submission.");
    expect(verdictNotice("archived", "1")).toBeNull();
    expect(verdictNotice("marked_spam", "x")).toBeNull();
  });

  it("says when nothing changed on the detail page", () => {
    expect(verdictDetailNotice("marked_spam", "1")).toContain("Nothing was sent or deleted");
    expect(verdictDetailNotice("marked_spam", "0")).toBe("Already marked spam.");
    expect(verdictDetailNotice("cleared_verdict", "1")).toBe("Spam verdict cleared.");
    expect(verdictDetailNotice("closed")).toBeNull();
  });

  it("rides back on the return URL like the archive notices", () => {
    expect(returnUrlWithNotice(`/inbox/${A}`, verdictDoneKey("spam"), 1)).toBe(`/inbox/${A}?done=marked_spam&n=1`);
  });
});
