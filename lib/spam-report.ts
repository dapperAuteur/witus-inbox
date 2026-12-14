// lib/spam-report.ts
// The numbers behind /inbox/spam-report and its CSV: per-form spam counts for a date
// range, and a few simple signals compared between spam and not spam. Everything is
// computed when the page loads, from the stored rows; nothing new is stored.
//
// This report is what drives the form fixes (plans/03-spam-verdicts-and-form-hardening.md,
// phase 3): which app and form gets spam, how much, and which cheap signal separates
// spam from real submissions on that form.
//
// Definitions (also shown on the page):
//   spam rate   confirmed spam / every submission received. Likely spam is not counted
//               until someone confirms it, and unjudged rows count in the total only,
//               so with many unjudged rows the rate is a floor.
//   links       http://, https:// or www. in any text field of the payload or the name.
//               Bare domains ("example.com") are not counted: most payloads repeat the
//               submitter's email, and its domain would count as a link.
//   message length   the longest text field in the payload (usually the message).
//   blank name  no submitter_name, or only spaces.
//   email domain     the part after the last @ of submitter_email, lowercased.
// There is no disposable-email-domain check: this repo has no such list, and adding one
// is a dependency (or a list to keep current) that plans/03 weighs first.
//
// The counts (the table and the CSV) come from one GROUP BY in the database, exact for
// any range and without reading a name, email or payload. Only the signals read rows,
// at most MAX_REPORT_ROWS of them.
// The CSV holds counts per form only: no names, emails, domains or message text.
// Pure (no env, no db, no next/*) so lib/spam-report.test.ts can pin it.

import { parseDate } from "./inbox-query";
import type { SpamVerdict } from "./spam";

export const MAX_REPORT_ROWS = 20_000;
export const DEFAULT_RANGE_DAYS = 30;
/** A group with fewer rows than this is flagged as a small sample on the page. */
export const SMALL_SAMPLE = 20;

export interface ReportRow {
  source: string;
  formType: string;
  spamVerdict: SpamVerdict | null;
  submitterEmail: string | null;
  submitterName: string | null;
  payload: unknown;
  receivedVia: string;
}

export interface ReportRange {
  from: string;
  to: string;
}

function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/**
 * The date range from `?from=&to=` (YYYY-MM-DD, UTC, inclusive). Missing or bad
 * values fall back to the last 30 days ending today; a backwards range is swapped.
 */
export function parseReportRange(
  params: { from?: string | string[]; to?: string | string[] },
  now: Date = new Date(),
): ReportRange {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const to = parseDate(one(params.to)) ?? isoDay(now);
  let from = parseDate(one(params.from));
  if (!from) {
    const start = new Date(`${to}T00:00:00Z`);
    start.setUTCDate(start.getUTCDate() - (DEFAULT_RANGE_DAYS - 1));
    from = isoDay(start);
  }
  return from > to ? { from: to, to: from } : { from, to };
}

/** `[start, end)` instants for a range: from 00:00 UTC to the start of the day after `to`. */
export function rangeBounds(range: ReportRange): { start: Date; end: Date } {
  const start = new Date(`${range.from}T00:00:00Z`);
  const end = new Date(`${range.to}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 1);
  return { start, end };
}

export interface FormCounts {
  source: string;
  formType: string;
  total: number;
  spam: number;
  likelySpam: number;
  notSpam: number;
  unjudged: number;
  /** spam / total, or null when total is 0. */
  spamRate: number | null;
}

export function spamRate(spam: number, total: number): number | null {
  return total > 0 ? spam / total : null;
}

function emptyCounts(source: string, formType: string): FormCounts {
  return { source, formType, total: 0, spam: 0, likelySpam: 0, notSpam: 0, unjudged: 0, spamRate: null };
}

function addVerdict(c: FormCounts, verdict: SpamVerdict | null): void {
  c.total += 1;
  if (verdict === "spam") c.spam += 1;
  else if (verdict === "likely_spam") c.likelySpam += 1;
  else if (verdict === "not_spam") c.notSpam += 1;
  else c.unjudged += 1;
}

function byAppThenForm(a: FormCounts, b: FormCounts): number {
  return a.source.localeCompare(b.source) || a.formType.localeCompare(b.formType);
}

/** One row per (source, form_type), sorted by app then form type. */
export function countByForm(rows: readonly ReportRow[]): FormCounts[] {
  const byKey = new Map<string, FormCounts>();
  for (const r of rows) {
    const key = `${r.source}\u0000${r.formType}`;
    let c = byKey.get(key);
    if (!c) {
      c = emptyCounts(r.source, r.formType);
      byKey.set(key, c);
    }
    addVerdict(c, r.spamVerdict);
  }
  const out = [...byKey.values()];
  for (const c of out) c.spamRate = spamRate(c.spam, c.total);
  return out.sort(byAppThenForm);
}

/**
 * One row of the per-form count query (lib/spam-report-data.ts, loadFormCounts): the
 * database counts every row in the range, with no cap, and reads no name, email or
 * payload. Counts may arrive as strings (Postgres bigint over HTTP).
 */
export interface FormCountRow {
  source: string;
  formType: string;
  total: number | string;
  spam: number | string;
  likelySpam: number | string;
  notSpam: number | string;
  unjudged: number | string;
}

function toCount(v: number | string): number {
  const n = typeof v === "number" ? v : Number.parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** The count query's rows as FormCounts, with the spam rate, sorted by app then form type. */
export function finishCounts(rows: readonly FormCountRow[]): FormCounts[] {
  return rows
    .map((r) => {
      const c: FormCounts = {
        source: r.source,
        formType: r.formType,
        total: toCount(r.total),
        spam: toCount(r.spam),
        likelySpam: toCount(r.likelySpam),
        notSpam: toCount(r.notSpam),
        unjudged: toCount(r.unjudged),
        spamRate: null,
      };
      c.spamRate = spamRate(c.spam, c.total);
      return c;
    })
    .sort(byAppThenForm);
}

/** The sum of every form's counts. */
export function totalCounts(counts: readonly FormCounts[]): FormCounts {
  const t = emptyCounts("all", "all");
  for (const c of counts) {
    t.total += c.total;
    t.spam += c.spam;
    t.likelySpam += c.likelySpam;
    t.notSpam += c.notSpam;
    t.unjudged += c.unjudged;
  }
  t.spamRate = spamRate(t.spam, t.total);
  return t;
}

// ---------------------------------------------------------------- signals

const MAX_DEPTH = 6;
const MAX_VALUES = 500;
const LINK = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;

/** Every string value in a payload, depth-first, capped so a huge payload cannot stall the page. */
export function textValues(payload: unknown): string[] {
  const out: string[] = [];
  const walk = (v: unknown, depth: number) => {
    if (out.length >= MAX_VALUES || depth > MAX_DEPTH) return;
    if (typeof v === "string") out.push(v);
    else if (Array.isArray(v)) for (const x of v) walk(x, depth + 1);
    else if (v && typeof v === "object") for (const x of Object.values(v)) walk(x, depth + 1);
  };
  walk(payload, 0);
  return out;
}

export function linkCount(row: Pick<ReportRow, "payload" | "submitterName">): number {
  let n = 0;
  for (const s of [...textValues(row.payload), row.submitterName ?? ""]) n += s.match(LINK)?.length ?? 0;
  return n;
}

export function messageLength(row: Pick<ReportRow, "payload">): number {
  let longest = 0;
  for (const s of textValues(row.payload)) longest = Math.max(longest, s.trim().length);
  return longest;
}

export function isBlankName(row: Pick<ReportRow, "submitterName">): boolean {
  return !row.submitterName || row.submitterName.trim() === "";
}

export function emailDomain(row: Pick<ReportRow, "submitterEmail">): string | null {
  const email = row.submitterEmail?.trim().toLowerCase();
  if (!email) return null;
  const at = email.lastIndexOf("@");
  if (at < 0 || at === email.length - 1) return null;
  return email.slice(at + 1).replace(/\.+$/, "") || null;
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

export interface GroupSignals {
  n: number;
  /** Shares are 0..1, or null for an empty group. */
  withLinks: number | null;
  twoPlusLinks: number | null;
  meanLinks: number | null;
  blankName: number | null;
  noEmail: number | null;
  medianLength: number | null;
  /** Share whose longest text field is under 20 characters. */
  shortMessage: number | null;
  receivedVia: Array<{ via: string; n: number }>;
  topDomains: Array<{ domain: string; n: number }>;
}

const share = (k: number, n: number) => (n > 0 ? k / n : null);

/** Map entries by count, highest first, ties A to Z. */
function mostFirst(m: Map<string, number>): Array<[string, number]> {
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

export function signalsFor(rows: readonly ReportRow[], topN = 8): GroupSignals {
  const n = rows.length;
  let withLinks = 0;
  let twoPlus = 0;
  let links = 0;
  let blank = 0;
  let noEmail = 0;
  let short = 0;
  const lengths: number[] = [];
  const via = new Map<string, number>();
  const domains = new Map<string, number>();
  for (const r of rows) {
    const k = linkCount(r);
    links += k;
    if (k > 0) withLinks += 1;
    if (k > 1) twoPlus += 1;
    if (isBlankName(r)) blank += 1;
    const len = messageLength(r);
    lengths.push(len);
    if (len < 20) short += 1;
    via.set(r.receivedVia, (via.get(r.receivedVia) ?? 0) + 1);
    const d = emailDomain(r);
    if (d) domains.set(d, (domains.get(d) ?? 0) + 1);
    else noEmail += 1;
  }
  return {
    n,
    withLinks: share(withLinks, n),
    twoPlusLinks: share(twoPlus, n),
    meanLinks: n > 0 ? links / n : null,
    blankName: share(blank, n),
    noEmail: share(noEmail, n),
    medianLength: median(lengths),
    shortMessage: share(short, n),
    receivedVia: mostFirst(via).map(([v, k]) => ({ via: v, n: k })),
    topDomains: mostFirst(domains)
      .slice(0, topN)
      .map(([d, k]) => ({ domain: d, n: k })),
  };
}

/** The signals for confirmed spam and for not spam, side by side. Likely spam and unjudged rows are in neither. */
export function compareSignals(rows: readonly ReportRow[]): { spam: GroupSignals; notSpam: GroupSignals } {
  return {
    spam: signalsFor(rows.filter((r) => r.spamVerdict === "spam")),
    notSpam: signalsFor(rows.filter((r) => r.spamVerdict === "not_spam")),
  };
}

/** Rows for one app and form type, or all rows when neither is given. */
export function filterForm(rows: readonly ReportRow[], source: string | null, formType: string | null): ReportRow[] {
  return rows.filter((r) => (!source || r.source === source) && (!formType || r.formType === formType));
}

// ---------------------------------------------------------------- CSV

/** Counts only. No column can hold a name, an email, a domain or message text. */
export const REPORT_CSV_HEADER = [
  "from",
  "to",
  "source",
  "form_type",
  "total",
  "spam",
  "likely_spam",
  "not_spam",
  "unjudged",
  "spam_rate",
] as const;

/**
 * Quote a CSV field. A value that a spreadsheet would read as a formula (starting
 * with = + - @, a tab or a carriage return) gets a leading apostrophe.
 */
export function csvField(value: string | number | null): string {
  if (value === null) return "";
  if (typeof value === "number") return String(value);
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function reportCsv(counts: readonly FormCounts[], range: ReportRange): string {
  const lines = [REPORT_CSV_HEADER.join(",")];
  for (const c of [...counts, totalCounts(counts)]) {
    lines.push(
      [
        csvField(range.from),
        csvField(range.to),
        csvField(c.source),
        csvField(c.formType),
        csvField(c.total),
        csvField(c.spam),
        csvField(c.likelySpam),
        csvField(c.notSpam),
        csvField(c.unjudged),
        csvField(c.spamRate === null ? null : Number(c.spamRate.toFixed(4))),
      ].join(","),
    );
  }
  return lines.join("\n") + "\n";
}

/** "12.5%" for a 0..1 share, or "n/a" when there is nothing to divide. */
export function percent(value: number | null, digits = 1): string {
  return value === null ? "n/a" : `${(value * 100).toFixed(digits)}%`;
}
