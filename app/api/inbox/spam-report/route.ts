import { type NextRequest } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getEnv } from "@/lib/env";
import { isAdminEmail } from "@/lib/delete";
import { loadFormCounts } from "@/lib/spam-report-data";
import { parseReportRange, reportCsv } from "@/lib/spam-report";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * CSV of the spam report's per-form counts for `?from=&to=` (UTC, inclusive; default
 * the last 30 days). Counts only: no submitter names, emails, email domains or message
 * text, so the file can be shared while deciding which form to fix. The counts come from
 * one GROUP BY (loadFormCounts), so they are exact for any range and no name, email or
 * payload is read to make them. proxy.ts limits /api/inbox/* to the admin; the session
 * check here is the second lock.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const session = await getServerSession(authOptions);
  if (!session?.user?.email) return new Response("Sign in first.", { status: 401 });
  if (!isAdminEmail(session.user.email, getEnv().ADMIN_EMAIL)) return new Response("Not allowed.", { status: 403 });

  const sp = new URL(request.url).searchParams;
  const range = parseReportRange({ from: sp.get("from") ?? undefined, to: sp.get("to") ?? undefined });

  let csv: string;
  try {
    const counts = await loadFormCounts(range);
    csv = reportCsv(counts, range);
    console.log("[spam-report/export] from=%s to=%s forms=%d", range.from, range.to, counts.length);
  } catch (err) {
    const code = err instanceof Error ? err.name : "UnknownError";
    console.error("[spam-report/export] query failed err=%s", code);
    return new Response("Failed to load the report.", { status: 500 });
  }

  return new Response(csv, {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="inbox-spam-report-${range.from}-to-${range.to}.csv"`,
      "cache-control": "no-store",
    },
  });
}
