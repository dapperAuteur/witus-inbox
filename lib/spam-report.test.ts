import { describe, expect, it } from "vitest";
import {
  REPORT_CSV_HEADER,
  compareSignals,
  countByForm,
  csvField,
  emailDomain,
  filterForm,
  finishCounts,
  isBlankName,
  linkCount,
  median,
  messageLength,
  parseReportRange,
  percent,
  rangeBounds,
  reportCsv,
  signalsFor,
  totalCounts,
  type ReportRow,
} from "./spam-report";

function row(over: Partial<ReportRow>): ReportRow {
  return {
    source: "witus-online",
    formType: "contact",
    spamVerdict: null,
    submitterEmail: "pat@example.com",
    submitterName: "Pat Doe",
    payload: { message: "Hello, I run a school and want a pilot for next term." },
    receivedVia: "webhook",
    ...over,
  };
}

// Four forms across two apps, with every verdict represented.
const ROWS: ReportRow[] = [
  row({ spamVerdict: "spam", submitterEmail: "seo@mail.ru", submitterName: null, payload: { message: "Cheap SEO https://a.example https://b.example www.c.example" } }),
  row({ spamVerdict: "spam", submitterEmail: "bot@mail.ru", submitterName: "  ", payload: { message: "hi" } }),
  row({ spamVerdict: "likely_spam", submitterEmail: "odd@gmail.com", payload: { message: "see http://x.example" } }),
  row({ spamVerdict: "not_spam", submitterEmail: "Teacher@School.EDU", submitterName: "Ms. Rivera" }),
  row({ spamVerdict: null }),
  row({ formType: "waitlist", spamVerdict: "spam", submitterEmail: "x@tempmail.example", submitterName: null, payload: { email: "x@tempmail.example" } }),
  row({ formType: "waitlist", spamVerdict: "not_spam", submitterEmail: "real@gmail.com", payload: { email: "real@gmail.com" } }),
  row({ source: "bam-landing-page", formType: "hire", spamVerdict: "not_spam", receivedVia: "email", payload: { message: "We need a producer for a show in March." } }),
];

describe("the date range", () => {
  const now = new Date("2026-12-09T15:00:00Z");

  it("defaults to the last 30 days ending today (UTC)", () => {
    expect(parseReportRange({}, now)).toEqual({ from: "2026-11-10", to: "2026-12-09" });
  });

  it("reads from and to, swaps a backwards range, and ignores bad dates", () => {
    expect(parseReportRange({ from: "2026-11-01", to: "2026-11-30" }, now)).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(parseReportRange({ from: "2026-11-30", to: "2026-11-01" }, now)).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(parseReportRange({ from: "2026-02-30", to: "nope" }, now)).toEqual({ from: "2026-11-10", to: "2026-12-09" });
    expect(parseReportRange({ to: "2026-10-31" }, now)).toEqual({ from: "2026-10-02", to: "2026-10-31" });
  });

  it("treats the end date as inclusive", () => {
    const { start, end } = rangeBounds({ from: "2026-11-01", to: "2026-11-30" });
    expect(start.toISOString()).toBe("2026-11-01T00:00:00.000Z");
    expect(end.toISOString()).toBe("2026-12-01T00:00:00.000Z");
  });
});

describe("counts per app and form", () => {
  const counts = countByForm(ROWS);

  it("has one row per app and form type, sorted by app then form", () => {
    expect(counts.map((c) => `${c.source}/${c.formType}`)).toEqual([
      "bam-landing-page/hire",
      "witus-online/contact",
      "witus-online/waitlist",
    ]);
  });

  it("splits each form into spam, likely spam, not spam and unjudged", () => {
    expect(counts.find((c) => c.formType === "contact")).toEqual({
      source: "witus-online",
      formType: "contact",
      total: 5,
      spam: 2,
      likelySpam: 1,
      notSpam: 1,
      unjudged: 1,
      spamRate: 2 / 5,
    });
    expect(counts.find((c) => c.formType === "waitlist")).toMatchObject({ total: 2, spam: 1, notSpam: 1, spamRate: 0.5 });
    expect(counts.find((c) => c.formType === "hire")).toMatchObject({ total: 1, spam: 0, spamRate: 0 });
  });

  it("adds up to the totals, and counts likely spam as not yet spam", () => {
    expect(totalCounts(counts)).toEqual({
      source: "all",
      formType: "all",
      total: 8,
      spam: 3,
      likelySpam: 1,
      notSpam: 3,
      unjudged: 1,
      spamRate: 3 / 8,
    });
  });

  it("has no rate for an empty range", () => {
    expect(countByForm([])).toEqual([]);
    expect(totalCounts([]).spamRate).toBeNull();
    expect(percent(null)).toBe("n/a");
    expect(percent(0.375)).toBe("37.5%");
  });
});

describe("signals", () => {
  it("counts http, https and www. links in any text field and the name, not bare domains or emails", () => {
    expect(linkCount(ROWS[0])).toBe(3);
    expect(linkCount(row({ payload: { email: "pat@example.com", site: "example.com" } }))).toBe(0);
    expect(linkCount(row({ submitterName: "Buy www.pills.example", payload: { a: ["see https://x.example", { b: "http://y.example" }] } }))).toBe(3);
  });

  it("measures the longest text field, and flags blank or missing names", () => {
    expect(messageLength(row({ payload: { name: "Pat", message: "  twelve chars  " } }))).toBe(12);
    expect(messageLength(row({ payload: {} }))).toBe(0);
    expect(isBlankName(row({ submitterName: null }))).toBe(true);
    expect(isBlankName(row({ submitterName: "   " }))).toBe(true);
    expect(isBlankName(row({ submitterName: "Pat" }))).toBe(false);
  });

  it("lowercases the email domain and treats a missing email as no domain", () => {
    expect(emailDomain(row({ submitterEmail: "Teacher@School.EDU" }))).toBe("school.edu");
    expect(emailDomain(row({ submitterEmail: null }))).toBeNull();
    expect(emailDomain(row({ submitterEmail: "broken@" }))).toBeNull();
  });

  it("takes the middle value for the median", () => {
    expect(median([])).toBeNull();
    expect(median([5, 1, 3])).toBe(3);
    expect(median([1, 2, 3, 4])).toBe(3);
  });

  it("compares confirmed spam with not spam, leaving likely spam and unjudged out", () => {
    const { spam, notSpam } = compareSignals(ROWS);
    expect(spam.n).toBe(3);
    expect(notSpam.n).toBe(3);
    expect(spam.withLinks).toBeCloseTo(1 / 3);
    expect(spam.twoPlusLinks).toBeCloseTo(1 / 3);
    expect(spam.blankName).toBe(1);
    expect(notSpam.blankName).toBe(0);
    expect(spam.topDomains).toEqual([
      { domain: "mail.ru", n: 2 },
      { domain: "tempmail.example", n: 1 },
    ]);
    expect(notSpam.topDomains.map((d) => d.domain)).toEqual(["example.com", "gmail.com", "school.edu"]);
    expect(notSpam.receivedVia).toEqual([
      { via: "webhook", n: 2 },
      { via: "email", n: 1 },
    ]);
    expect(spam.shortMessage).toBeCloseTo(2 / 3);
  });

  it("narrows to one form when asked", () => {
    expect(filterForm(ROWS, "witus-online", "waitlist")).toHaveLength(2);
    expect(filterForm(ROWS, null, null)).toHaveLength(ROWS.length);
    expect(signalsFor([]).withLinks).toBeNull();
  });
});

describe("counts from the database's GROUP BY", () => {
  it("matches counting the rows in memory, with bigint strings read as numbers", () => {
    const fromDb = countByForm(ROWS).map((c) => ({
      source: c.source,
      formType: c.formType,
      total: String(c.total),
      spam: String(c.spam),
      likelySpam: c.likelySpam,
      notSpam: String(c.notSpam),
      unjudged: c.unjudged,
    }));
    expect(finishCounts([...fromDb].reverse())).toEqual(countByForm(ROWS));
  });

  it("has no rate for a form with no rows, and reads a bad count as zero", () => {
    const [c] = finishCounts([{ source: "a", formType: "b", total: "0", spam: "x", likelySpam: 0, notSpam: 0, unjudged: 0 }]);
    expect(c).toMatchObject({ total: 0, spam: 0, spamRate: null });
  });
});

describe("the CSV export", () => {
  const range = { from: "2026-11-10", to: "2026-12-09" };
  const csv = reportCsv(countByForm(ROWS), range);

  it("has the count columns only, one row per form and a total", () => {
    const lines = csv.trim().split("\n");
    expect(lines[0]).toBe(REPORT_CSV_HEADER.join(","));
    expect(lines[0]).toBe("from,to,source,form_type,total,spam,likely_spam,not_spam,unjudged,spam_rate");
    expect(lines).toHaveLength(1 + 3 + 1);
    expect(lines[2]).toBe('"2026-11-10","2026-12-09","witus-online","contact",5,2,1,1,1,0.4');
    expect(lines.at(-1)).toBe('"2026-11-10","2026-12-09","all","all",8,3,1,3,1,0.375');
  });

  it("carries no submitter name, email, email domain or message text", () => {
    for (const r of ROWS) {
      if (r.submitterEmail) {
        expect(csv).not.toContain(r.submitterEmail);
        expect(csv.toLowerCase()).not.toContain(r.submitterEmail.toLowerCase().split("@")[1]);
      }
      if (r.submitterName?.trim()) expect(csv).not.toContain(r.submitterName.trim());
    }
    expect(csv).not.toContain("@");
    expect(csv).not.toContain("http");
    expect(csv).not.toContain("Hello");
  });

  it("defuses a value a spreadsheet would run as a formula", () => {
    expect(csvField("=cmd()")).toBe(`"'=cmd()"`);
    expect(csvField("-x")).toBe(`"'-x"`);
    expect(csvField('say "hi"')).toBe(`"say ""hi"""`);
    expect(csvField(null)).toBe("");
    expect(csvField(3)).toBe("3");
  });
});
