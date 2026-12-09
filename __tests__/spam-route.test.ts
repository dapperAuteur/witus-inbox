import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";

// POST /api/submissions/spam and the delete route's verdict-history cleanup, with the
// session, the env and the database mocked. The send paths (SMS, Mailgun, triage
// hand-off) are mocked too, so a future import of any of them into the spam route
// would show up here as a call.

const getServerSession = vi.fn();
const execute = vi.fn();
const batch = vi.fn();
const sendSms = vi.fn();
const sendMail = vi.fn();
const forwardToTriage = vi.fn();

vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/env", () => ({ getEnv: () => ({ ADMIN_EMAIL: "admin@example.com" }) }));
vi.mock("@/lib/sms", () => ({ sendSms }));
vi.mock("@/lib/mailgun", () => ({ sendMail, inboxFromAddress: () => "inbox@example.com" }));
vi.mock("@/lib/triage-handoff", () => ({ forwardToTriage }));
vi.mock("@/db", async () => {
  const { drizzle } = await import("drizzle-orm/neon-http");
  const schema = await import("@/db/schema");
  // A real drizzle instance for building queries; only execute and batch are stubbed.
  const real = drizzle("postgresql://stub:stub@stub.invalid/stub", { schema });
  return { getDb: () => Object.assign(Object.create(real), { execute, batch }) };
});

const { POST } = await import("@/app/api/submissions/spam/route");
const { POST: DELETE_POST } = await import("@/app/api/submissions/delete/route");

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const dialect = new PgDialect();

function formRequest(entries: Array<[string, string]>, url = "https://inbox.test/api/submissions/spam"): NextRequest {
  const body = new FormData();
  for (const [k, v] of entries) body.append(k, v);
  return new NextRequest(url, { method: "POST", body, headers: { origin: "https://inbox.test", host: "inbox.test" } });
}

function jsonRequest(body: unknown): NextRequest {
  return new NextRequest("https://inbox.test/api/submissions/spam", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", origin: "https://inbox.test", host: "inbox.test" },
  });
}

beforeEach(() => {
  for (const f of [getServerSession, execute, batch, sendSms, sendMail, forwardToTriage]) f.mockReset();
  getServerSession.mockResolvedValue({ user: { email: "Admin@Example.com" } });
  execute.mockResolvedValue({ rows: [{ submission_id: A }, { submission_id: B }] });
});

describe("POST /api/submissions/spam", () => {
  it("marks many as spam, records the admin as the actor, and goes back to the list with a notice", async () => {
    const res = await POST(formRequest([["id", A], ["id", B], ["verdict", "spam"], ["reason", "link farm"], ["return", "/inbox?kind=bug"]]));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://inbox.test/inbox?kind=bug&done=marked_spam&n=2");

    expect(execute).toHaveBeenCalledTimes(1);
    const q = dialect.sqlToQuery(execute.mock.calls[0][0] as SQL);
    expect(q.sql).toContain("insert into spam_verdict_event");
    // The history row: verdict, actor (lowercased session email), role, source, reason.
    expect(q.params).toEqual([A, B, "spam", "admin@example.com", "spam", "spam", "admin@example.com", "admin", "inbox-ui", "link farm"]);
  });

  it("reports how many actually changed: zero when the verdict was already set", async () => {
    execute.mockResolvedValue({ rows: [] });
    const res = await POST(formRequest([["id", A], ["verdict", "likely_spam"], ["return", `/inbox/${A}`]]));
    expect(res.headers.get("location")).toBe(`https://inbox.test/inbox/${A}?done=marked_likely_spam&n=0`);
  });

  it("clears a verdict", async () => {
    execute.mockResolvedValue({ rows: [{ submission_id: A }] });
    const res = await POST(jsonRequest({ ids: [A], verdict: "clear" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, changed: 1 });
    const q = dialect.sqlToQuery(execute.mock.calls[0][0] as SQL);
    expect(q.sql).toContain("set spam_verdict = null::spam_verdict, spam_verdict_by = null, spam_verdict_at = null");
  });

  it("never replies, texts or hands off, whatever the verdict", async () => {
    for (const verdict of ["likely_spam", "spam", "not_spam", "clear"]) {
      await POST(formRequest([["id", A], ["verdict", verdict]]));
    }
    expect(execute).toHaveBeenCalledTimes(4);
    expect(sendSms).not.toHaveBeenCalled();
    expect(sendMail).not.toHaveBeenCalled();
    expect(forwardToTriage).not.toHaveBeenCalled();
    expect(batch).not.toHaveBeenCalled();
  });

  it("refuses without a session, for a non-admin, and from another site", async () => {
    getServerSession.mockResolvedValueOnce(null);
    expect((await POST(formRequest([["id", A], ["verdict", "spam"]]))).status).toBe(401);
    getServerSession.mockResolvedValueOnce({ user: { email: "someone@else.example" } });
    expect((await POST(formRequest([["id", A], ["verdict", "spam"]]))).status).toBe(403);
    const crossSite = new NextRequest("https://inbox.test/api/submissions/spam", {
      method: "POST",
      body: new URLSearchParams({ id: A, verdict: "spam" }),
      headers: { origin: "https://evil.example", host: "inbox.test" },
    });
    expect((await POST(crossSite)).status).toBe(403);
    expect(execute).not.toHaveBeenCalled();
  });

  it("goes back without writing when nothing was ticked, and answers 400 to a bad JSON body", async () => {
    const res = await POST(formRequest([["verdict", "spam"], ["return", "/inbox?view=spam"]]));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://inbox.test/inbox?view=spam");
    expect((await POST(jsonRequest({ ids: [A], verdict: "delete" }))).status).toBe(400);
    expect(execute).not.toHaveBeenCalled();
  });

  it("answers 500 without details when the database fails", async () => {
    execute.mockRejectedValue(new Error("connect ECONNREFUSED postgres://user:secret@db.example/inbox"));
    const res = await POST(jsonRequest({ ids: [A], verdict: "spam" }));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false });
  });
});

describe("permanent delete and the verdict history", () => {
  it("removes the replies, the verdict history and the submission in one batch", async () => {
    batch.mockResolvedValue([[], [], [{ id: A }]]);
    const res = await DELETE_POST(
      formRequest([["id", A], ["confirm", "delete"], ["return", "/inbox"]], "https://inbox.test/api/submissions/delete"),
    );
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://inbox.test/inbox?done=deleted&n=1");
    const statements = (batch.mock.calls[0][0] as Array<{ toSQL: () => { sql: string } }>).map((s) => s.toSQL().sql);
    expect(statements).toHaveLength(3);
    expect(statements[0]).toContain('delete from "reply"');
    expect(statements[1]).toContain('delete from "spam_verdict_event"');
    expect(statements[2]).toContain('delete from "submission"');
  });
});
