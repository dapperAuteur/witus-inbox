import Link from "next/link";
import { loadFormCounts, loadReportRows } from "@/lib/spam-report-data";
import {
  MAX_REPORT_ROWS,
  SMALL_SAMPLE,
  compareSignals,
  filterForm,
  parseReportRange,
  percent,
  totalCounts,
  type FormCounts,
  type GroupSignals,
  type ReportRange,
  type ReportRow,
} from "@/lib/spam-report";
import { BUTTON_OUTLINE } from "@/components/ui/classes";

export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const SLUG = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

function one(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

function reportHref(range: ReportRange, source?: string, form?: string): string {
  const p = new URLSearchParams({ from: range.from, to: range.to });
  if (source) p.set("source", source);
  if (form) p.set("form", form);
  return `/inbox/spam-report?${p.toString()}`;
}

/**
 * Admin-only (proxy.ts covers /inbox/*, as for the list). Counts per app and form,
 * and simple signals for spam against not spam, for a received-date range. Computed
 * on read from the stored rows; this page writes nothing.
 */
export default async function SpamReportPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const range = parseReportRange({ from: one(sp.from), to: one(sp.to) });
  const sourceParam = one(sp.source);
  const formParam = one(sp.form);
  const source = sourceParam && SLUG.test(sourceParam) ? sourceParam : null;
  const form = formParam && formParam.length <= 120 ? formParam : null;

  // The counts are one exact GROUP BY; only the signals read rows (capped).
  let counts: FormCounts[] = [];
  let rows: ReportRow[] = [];
  let truncated = false;
  let failed = false;
  try {
    [counts, { rows, truncated }] = await Promise.all([loadFormCounts(range), loadReportRows(range)]);
  } catch (err) {
    failed = true;
    console.error("[spam-report] query failed err=%s", err instanceof Error ? err.name : "UnknownError");
  }

  const totals = totalCounts(counts);
  const judged = totals.spam + totals.likelySpam + totals.notSpam;
  const signalRows = filterForm(rows, source, form);
  const signals = compareSignals(signalRows);
  const exportHref = `/api/inbox/spam-report?${new URLSearchParams({ from: range.from, to: range.to }).toString()}`;

  return (
    <main id="main" className="mx-auto w-full max-w-4xl space-y-6 px-4 py-6 sm:py-10">
      <nav className="text-sm">
        <Link
          href="/inbox"
          className="text-sky-600 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 dark:text-sky-400"
        >
          ← Back to inbox
        </Link>
      </nav>

      <header className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">Spam report</h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          What arrived from each app and form between {range.from} and {range.to} (UTC), and how much of it you marked
          spam. Use it to decide which form to harden first. Archived, closed and spam rows all count here.
        </p>
      </header>

      <form method="get" className="flex flex-wrap items-end gap-3 rounded-md border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <label className="space-y-1">
          <span className="block text-xs font-medium uppercase tracking-wide text-slate-500">From (UTC)</span>
          <input type="date" name="from" defaultValue={range.from} className={INPUT} />
        </label>
        <label className="space-y-1">
          <span className="block text-xs font-medium uppercase tracking-wide text-slate-500">To (UTC, inclusive)</span>
          <input type="date" name="to" defaultValue={range.to} className={INPUT} />
        </label>
        {source ? <input type="hidden" name="source" value={source} /> : null}
        {form ? <input type="hidden" name="form" value={form} /> : null}
        <button type="submit" className={BUTTON_PRIMARY}>
          Show
        </button>
        <a href={exportHref} className={BUTTON_OUTLINE}>
          Export CSV (counts only)
        </a>
      </form>

      {failed ? (
        <p className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/40 dark:text-red-200">
          Could not load the report. Check the server logs.
        </p>
      ) : null}
      {truncated ? (
        <p role="status" className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
          This range holds more than {MAX_REPORT_ROWS.toLocaleString()} submissions. The counts are exact; the signals
          below use only the newest {MAX_REPORT_ROWS.toLocaleString()}. Narrow the range for signals over every row.
        </p>
      ) : null}

      <section aria-labelledby="counts-heading" className="space-y-3">
        <h2 id="counts-heading" className="text-sm font-semibold uppercase tracking-wide text-slate-500">
          Per app and form
        </h2>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          {totals.total} received, {judged} judged ({percent(totals.total ? judged / totals.total : null, 0)}). Spam rate
          is confirmed spam divided by everything received; likely spam does not count until you confirm it, and
          unjudged rows count only in the total, so the rate is a floor until most rows are judged. Pick a form to see
          its signals below.
        </p>
        {counts.length === 0 ? (
          <p className="rounded-md border border-slate-200 bg-white p-6 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900">
            Nothing was received in this range.
          </p>
        ) : (
          <div className="overflow-x-auto rounded-md border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <table className="w-full min-w-[40rem] text-left text-sm">
              <caption className="sr-only">Submissions per app and form type, with spam counts</caption>
              <thead className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800">
                <tr>
                  <th scope="col" className="p-2">App</th>
                  <th scope="col" className="p-2">Form type</th>
                  <th scope="col" className="p-2 text-right">Total</th>
                  <th scope="col" className="p-2 text-right">Spam</th>
                  <th scope="col" className="p-2 text-right">Likely</th>
                  <th scope="col" className="p-2 text-right">Not spam</th>
                  <th scope="col" className="p-2 text-right">Unjudged</th>
                  <th scope="col" className="p-2 text-right">Spam rate</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {counts.map((c) => {
                  const on = c.source === source && c.formType === form;
                  return (
                    <tr key={`${c.source}/${c.formType}`} className={on ? "bg-sky-50 dark:bg-sky-950" : undefined}>
                      <td className="p-2 font-mono text-xs">{c.source}</td>
                      <td className="p-2 font-mono text-xs">
                        <Link
                          href={on ? reportHref(range) : reportHref(range, c.source, c.formType)}
                          aria-current={on ? "true" : undefined}
                          className="underline hover:text-sky-700 dark:hover:text-sky-300"
                        >
                          {c.formType}
                        </Link>
                      </td>
                      <td className="p-2 text-right tabular-nums">{c.total}</td>
                      <td className="p-2 text-right tabular-nums">{c.spam}</td>
                      <td className="p-2 text-right tabular-nums">{c.likelySpam}</td>
                      <td className="p-2 text-right tabular-nums">{c.notSpam}</td>
                      <td className="p-2 text-right tabular-nums">{c.unjudged}</td>
                      <td className="p-2 text-right tabular-nums">{percent(c.spamRate)}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className="border-t border-slate-200 font-medium dark:border-slate-800">
                <tr>
                  <th scope="row" colSpan={2} className="p-2 text-left">All</th>
                  <td className="p-2 text-right tabular-nums">{totals.total}</td>
                  <td className="p-2 text-right tabular-nums">{totals.spam}</td>
                  <td className="p-2 text-right tabular-nums">{totals.likelySpam}</td>
                  <td className="p-2 text-right tabular-nums">{totals.notSpam}</td>
                  <td className="p-2 text-right tabular-nums">{totals.unjudged}</td>
                  <td className="p-2 text-right tabular-nums">{percent(totals.spamRate)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </section>

      <section aria-labelledby="signals-heading" className="space-y-3">
        <h2 id="signals-heading" className="text-sm font-semibold uppercase tracking-wide text-slate-500">
          Signals: spam against not spam{source && form ? `, ${source} / ${form}` : ", every form"}
        </h2>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Rows you marked Spam against rows you marked Not spam; likely spam and unjudged rows are in neither column. A
          signal is worth a form change only when the two columns differ clearly and both have enough rows.
          {source && form ? (
            <>
              {" "}
              <Link href={reportHref(range)} className="underline">
                Show every form
              </Link>
              .
            </>
          ) : null}
        </p>
        <div className="overflow-x-auto rounded-md border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <table className="w-full min-w-[32rem] text-left text-sm">
            <caption className="sr-only">Signals for spam and for not spam</caption>
            <thead className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800">
              <tr>
                <th scope="col" className="p-2">Signal</th>
                <th scope="col" className="p-2">Spam ({signals.spam.n}{smallNote(signals.spam)})</th>
                <th scope="col" className="p-2">Not spam ({signals.notSpam.n}{smallNote(signals.notSpam)})</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 align-top dark:divide-slate-800">
              <SignalRow label="Has a link (http, https or www.)" spam={percent(signals.spam.withLinks)} notSpam={percent(signals.notSpam.withLinks)} />
              <SignalRow label="Two or more links" spam={percent(signals.spam.twoPlusLinks)} notSpam={percent(signals.notSpam.twoPlusLinks)} />
              <SignalRow label="Links per submission (mean)" spam={fixed(signals.spam.meanLinks)} notSpam={fixed(signals.notSpam.meanLinks)} />
              <SignalRow label="Name blank or missing" spam={percent(signals.spam.blankName)} notSpam={percent(signals.notSpam.blankName)} />
              <SignalRow label="Message length (median characters, longest field)" spam={num(signals.spam.medianLength)} notSpam={num(signals.notSpam.medianLength)} />
              <SignalRow label="Message under 20 characters" spam={percent(signals.spam.shortMessage)} notSpam={percent(signals.notSpam.shortMessage)} />
              <SignalRow label="No email address" spam={percent(signals.spam.noEmail)} notSpam={percent(signals.notSpam.noEmail)} />
              <SignalRow label="Received via" spam={<CountList items={signals.spam.receivedVia.map((v) => [v.via, v.n])} />} notSpam={<CountList items={signals.notSpam.receivedVia.map((v) => [v.via, v.n])} />} />
              <SignalRow label="Top email domains" spam={<CountList mono items={signals.spam.topDomains.map((d) => [d.domain, d.n])} />} notSpam={<CountList mono items={signals.notSpam.topDomains.map((d) => [d.domain, d.n])} />} />
            </tbody>
          </table>
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Bare domains such as example.com are not counted as links, because most payloads repeat the sender&apos;s
          email. Message length is the longest text field in the payload. Disposable email domains are not checked:
          this app has no list of them yet (see plan 03 before adding one).
        </p>
      </section>
    </main>
  );
}

function smallNote(g: GroupSignals): string {
  return g.n > 0 && g.n < SMALL_SAMPLE ? ", small sample" : "";
}

function fixed(v: number | null): string {
  return v === null ? "n/a" : v.toFixed(2);
}

function num(v: number | null): string {
  return v === null ? "n/a" : String(v);
}

function SignalRow({ label, spam, notSpam }: { label: string; spam: React.ReactNode; notSpam: React.ReactNode }) {
  return (
    <tr>
      <th scope="row" className="p-2 font-normal text-slate-700 dark:text-slate-200">{label}</th>
      <td className="p-2 tabular-nums">{spam}</td>
      <td className="p-2 tabular-nums">{notSpam}</td>
    </tr>
  );
}

function CountList({ items, mono = false }: { items: Array<[string, number]>; mono?: boolean }) {
  if (items.length === 0) return <span className="text-slate-400">none</span>;
  return (
    <ul className="space-y-0.5">
      {items.map(([label, n]) => (
        <li key={label} className="break-all">
          <span className={mono ? "font-mono text-xs" : undefined}>{label}</span> <span className="text-slate-500">{n}</span>
        </li>
      ))}
    </ul>
  );
}

const INPUT =
  "block min-h-11 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-50";
const BUTTON_PRIMARY =
  "inline-flex min-h-11 items-center justify-center rounded-md bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500";
