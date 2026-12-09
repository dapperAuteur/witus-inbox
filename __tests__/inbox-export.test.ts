import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";

// GET /api/inbox/export with the database mocked: the CSV is the current view, so
// the default view leaves confirmed spam out and the Spam view exports it; the
// spam_verdict column is last; and a visitor's formula-looking value is defused.

let where: SQL | undefined;
let rows: unknown[] = [];
const chain = {
  select: () => chain,
  from: () => chain,
  where: (w: SQL | undefined) => {
    where = w;
    return chain;
  },
  orderBy: () => chain,
  limit: () => Promise.resolve(rows),
};
vi.mock("@/db", () => ({ getDb: () => chain }));

const { GET } = await import("@/app/api/inbox/export/route");
const dialect = new PgDialect();

function row(over: Record<string, unknown>) {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    source: "witus-online",
    formType: "contact",
    submitterName: "Pat",
    submitterEmail: "pat@example.com",
    status: "new",
    priority: "normal",
    receivedAt: new Date("2026-12-01T10:00:00Z"),
    payload: { message: "hi" },
    archivedAt: null,
    spamVerdict: null,
    ...over,
  };
}

beforeEach(() => {
  where = undefined;
  rows = [];
});

describe("GET /api/inbox/export", () => {
  it("leaves confirmed spam out of the default view and exports it from the Spam view", async () => {
    await GET(new NextRequest("https://inbox.test/api/inbox/export"));
    expect(dialect.sqlToQuery(where!).sql).toContain(`"submission"."spam_verdict" is distinct from 'spam'`);
    await GET(new NextRequest("https://inbox.test/api/inbox/export?view=spam"));
    expect(dialect.sqlToQuery(where!).sql).toContain(`"submission"."spam_verdict" in ('spam', 'likely_spam')`);
  });

  it("puts spam_verdict last, empty when not judged", async () => {
    rows = [row({ spamVerdict: "likely_spam" }), row({})];
    const lines = (await (await GET(new NextRequest("https://inbox.test/api/inbox/export?view=spam"))).text()).trim().split("\n");
    expect(lines[0].split(",").at(-1)).toBe("spam_verdict");
    expect(lines[1].endsWith(',"likely_spam"')).toBe(true);
    expect(lines[2].endsWith(",")).toBe(true);
  });

  it("defuses a name or form type a spreadsheet would run as a formula", async () => {
    rows = [row({ submitterName: '=HYPERLINK("https://evil.example","click")', formType: "+cmd", spamVerdict: "spam" })];
    const text = await (await GET(new NextRequest("https://inbox.test/api/inbox/export?view=spam"))).text();
    expect(text).toContain(`"'=HYPERLINK(""https://evil.example"",""click"")"`);
    expect(text).toContain(`"'+cmd"`);
    expect(text).toContain('"2026-12-01T10:00:00.000Z"');
  });
});
