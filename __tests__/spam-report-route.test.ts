import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// GET /api/inbox/spam-report: the counts-only CSV. The data layer is mocked; the test
// pins that the export uses the GROUP BY counts and never loads rows (names, emails,
// payloads), and that it refuses anyone but the admin.

const getServerSession = vi.fn();
const loadFormCounts = vi.fn();
const loadReportRows = vi.fn();

vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/env", () => ({ getEnv: () => ({ ADMIN_EMAIL: "admin@example.com" }) }));
vi.mock("@/lib/spam-report-data", () => ({ loadFormCounts, loadReportRows }));

const { GET } = await import("@/app/api/inbox/spam-report/route");

const URL_ = "https://inbox.test/api/inbox/spam-report?from=2026-11-10&to=2026-12-09";

beforeEach(() => {
  for (const f of [getServerSession, loadFormCounts, loadReportRows]) f.mockReset();
  getServerSession.mockResolvedValue({ user: { email: "admin@example.com" } });
  loadFormCounts.mockResolvedValue([
    { source: "witus-online", formType: "contact", total: 5, spam: 2, likelySpam: 1, notSpam: 1, unjudged: 1, spamRate: 0.4 },
  ]);
});

describe("GET /api/inbox/spam-report", () => {
  it("exports the GROUP BY counts for the range and never loads rows", async () => {
    const res = await GET(new NextRequest(URL_));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toContain("inbox-spam-report-2026-11-10-to-2026-12-09.csv");
    expect(loadFormCounts).toHaveBeenCalledWith({ from: "2026-11-10", to: "2026-12-09" });
    expect(loadReportRows).not.toHaveBeenCalled();
    const lines = (await res.text()).trim().split("\n");
    expect(lines[1]).toBe('"2026-11-10","2026-12-09","witus-online","contact",5,2,1,1,1,0.4');
    expect(lines.at(-1)).toBe('"2026-11-10","2026-12-09","all","all",5,2,1,1,1,0.4');
  });

  it("refuses without a session and for a non-admin, before reading anything", async () => {
    getServerSession.mockResolvedValueOnce(null);
    expect((await GET(new NextRequest(URL_))).status).toBe(401);
    getServerSession.mockResolvedValueOnce({ user: { email: "someone@else.example" } });
    expect((await GET(new NextRequest(URL_))).status).toBe(403);
    expect(loadFormCounts).not.toHaveBeenCalled();
  });

  it("answers 500 without details when the database fails", async () => {
    loadFormCounts.mockRejectedValue(new Error("connect ECONNREFUSED postgres://user:secret@db.example/inbox"));
    const res = await GET(new NextRequest(URL_));
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("secret");
  });
});
