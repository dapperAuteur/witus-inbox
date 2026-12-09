import "server-only";
import { and, desc, gte, lt } from "drizzle-orm";
import { getDb } from "@/db";
import { submissions } from "@/db/schema";
import { MAX_REPORT_ROWS, rangeBounds, type ReportRange, type ReportRow } from "./spam-report";

/**
 * The rows the spam report counts: every submission received in the range (UTC,
 * inclusive), newest first, at most MAX_REPORT_ROWS. Archived, closed and spam rows
 * are all included: the report is about what arrived, not about the open list.
 * `truncated` is true when the range held more rows than the cap.
 */
export async function loadReportRows(range: ReportRange): Promise<{ rows: ReportRow[]; truncated: boolean }> {
  const { start, end } = rangeBounds(range);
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
    .where(and(gte(submissions.receivedAt, start), lt(submissions.receivedAt, end)))
    .orderBy(desc(submissions.receivedAt), desc(submissions.id))
    .limit(MAX_REPORT_ROWS + 1);
  const truncated = rows.length > MAX_REPORT_ROWS;
  return { rows: truncated ? rows.slice(0, MAX_REPORT_ROWS) : rows, truncated };
}
