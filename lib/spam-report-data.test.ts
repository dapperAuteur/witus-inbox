import { describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/neon-http";
import * as schema from "@/db/schema";
import { formCountsQuery } from "./spam-report-data";

// The per-form counts are one GROUP BY. Rendered here against a real drizzle instance
// (nothing runs): the query must count every verdict, have no row cap, and never read
// a submitter's name, email or payload.
const db = drizzle("postgresql://stub:stub@stub.invalid/stub", { schema });

describe("formCountsQuery", () => {
  const { sql, params } = formCountsQuery(db as never, { from: "2026-11-10", to: "2026-12-09" }).toSQL();

  it("counts every verdict per app and form type, for the range", () => {
    expect(sql).toContain('group by "submission"."source", "submission"."form_type"');
    expect(sql).toContain("count(*)::int");
    expect(sql).toContain(`(count(*) filter (where "submission"."spam_verdict" = 'spam'))::int`);
    expect(sql).toContain(`(count(*) filter (where "submission"."spam_verdict" = 'likely_spam'))::int`);
    expect(sql).toContain(`(count(*) filter (where "submission"."spam_verdict" = 'not_spam'))::int`);
    expect(sql).toContain(`(count(*) filter (where "submission"."spam_verdict" is null))::int`);
    expect(sql).toContain('"submission"."received_at" >= $1');
    expect(sql).toContain('"submission"."received_at" < $2');
    expect(params).toEqual(["2026-11-10T00:00:00.000Z", "2026-12-10T00:00:00.000Z"]);
  });

  it("has no row cap and reads no name, email, payload or IP", () => {
    expect(sql).not.toContain("limit");
    for (const col of ["submitter_email", "submitter_name", "payload", "ip", "user_agent"]) {
      expect(sql).not.toContain(`"${col}"`);
    }
  });
});
