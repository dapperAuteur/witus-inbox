import "server-only";
import { and, desc, gte, lt, sql, type SQL } from "drizzle-orm";
import { getDb } from "@/db";
import { submissions } from "@/db/schema";
import {
  MAX_REPORT_ROWS,
  finishCounts,
  rangeBounds,
  type FormCounts,
  type ReportRange,
  type ReportRow,
} from "./spam-report";

type Db = ReturnType<typeof getDb>;

function inRange(range: ReportRange) {
  const { start, end } = rangeBounds(range);
  return and(gte(submissions.receivedAt, start), lt(submissions.receivedAt, end));
}

/** `count(*)` of the rows that match `condition` (or all rows), as a number. */
function countWhere(condition?: SQL) {
  return condition
    ? sql<number>`(count(*) filter (where ${condition}))::int`.mapWith(Number)
    : sql<number>`count(*)::int`.mapWith(Number);
}

/**
 * The per app and form counts for a range (UTC, inclusive), as one GROUP BY: exact for
 * any range (no row cap), and it reads no name, email, payload or IP, so the CSV export
 * that uses it never loads personal data. Exported for lib/spam-report-data.test.ts.
 */
export function formCountsQuery(db: Db, range: ReportRange) {
  return db
    .select({
      source: submissions.source,
      formType: submissions.formType,
      total: countWhere(),
      spam: countWhere(sql`${submissions.spamVerdict} = 'spam'`),
      likelySpam: countWhere(sql`${submissions.spamVerdict} = 'likely_spam'`),
      notSpam: countWhere(sql`${submissions.spamVerdict} = 'not_spam'`),
      unjudged: countWhere(sql`${submissions.spamVerdict} is null`),
    })
    .from(submissions)
    .where(inRange(range))
    .groupBy(submissions.source, submissions.formType);
}

export async function loadFormCounts(range: ReportRange): Promise<FormCounts[]> {
  return finishCounts(await formCountsQuery(getDb(), range));
}

/**
 * The rows the spam report's signals read: every submission received in the range
 * (UTC, inclusive), newest first, at most MAX_REPORT_ROWS. Archived, closed and spam
 * rows are all included: the report is about what arrived, not about the open list.
 * `truncated` is true when the range held more rows than the cap. The counts do not
 * come from here (loadFormCounts), so a cap never makes them wrong.
 */
export async function loadReportRows(range: ReportRange): Promise<{ rows: ReportRow[]; truncated: boolean }> {
  const rows = await getDb()
    .select({
      source: submissions.source,
      formType: submissions.formType,
      spamVerdict: submissions.spamVerdict,
      submitterEmail: submissions.submitterEmail,
      submitterName: submissions.submitterName,
      payload: submissions.payload,
      receivedVia: submissions.receivedVia,
    })
    .from(submissions)
    .where(inRange(range))
    .orderBy(desc(submissions.receivedAt), desc(submissions.id))
    .limit(MAX_REPORT_ROWS + 1);
  const truncated = rows.length > MAX_REPORT_ROWS;
  return { rows: truncated ? rows.slice(0, MAX_REPORT_ROWS) : rows, truncated };
}
