import { z } from "zod";

const SourceEntry = z.object({
  slug: z.string().min(1),
  hmac_secret: z
    .string()
    .min(32, "hmac_secret must be at least 32 chars; generate via `openssl rand -hex 32`"),
});
const SourcesSchema = z.array(SourceEntry);

type Log = (message: string) => void;

function parseList(raw: string | undefined, name: string, log: Log): z.infer<typeof SourcesSchema> {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    log(`[ingest-sources] ${name} is not valid JSON`);
    return [];
  }
  const result = SourcesSchema.safeParse(parsed);
  if (!result.success) {
    log(`[ingest-sources] ${name} schema invalid`);
    return [];
  }
  return result.data;
}

/**
 * The publisher slugs and their HMAC secrets, from two variables.
 *
 * `INGEST_SOURCES` is the main list. `INGEST_SOURCES_EXTRA` (same shape) adds slugs WITHOUT
 * rewriting the main list. Why both: on Vercel the main list is a Sensitive variable, so nobody
 * can read it back, and changing it means pasting the whole JSON again; one stale secret in that
 * paste silently breaks an app that delivers today. On 2026-12-25 Work.WitUS was refused with
 * "unknown source" because its slug was missing from production, while ten other apps delivered
 * fine, so the safe fix was to add, never to rewrite.
 *
 * The main list wins: a slug already there keeps its secret, and the same slug in the extra list
 * is ignored with one log line naming the slug only. A bad extra list never takes the main list
 * down with it; each is parsed on its own.
 */
export function buildSourceMap(
  base: string | undefined,
  extra: string | undefined,
  log: Log = (m) => console.error(m),
): Map<string, string> {
  const map = new Map<string, string>();
  for (const entry of parseList(base, "INGEST_SOURCES", log)) {
    map.set(entry.slug, entry.hmac_secret);
  }
  for (const entry of parseList(extra, "INGEST_SOURCES_EXTRA", log)) {
    if (map.has(entry.slug)) {
      log(`[ingest-sources] INGEST_SOURCES_EXTRA repeats ${entry.slug}; INGEST_SOURCES keeps it`);
      continue;
    }
    map.set(entry.slug, entry.hmac_secret);
  }
  return map;
}
