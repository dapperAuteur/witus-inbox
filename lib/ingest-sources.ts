import "server-only";
import { getEnv } from "./env";
import { buildSourceMap } from "./ingest-sources-parse";

let cached: Map<string, string> | null = null;

// INGEST_SOURCES plus INGEST_SOURCES_EXTRA; lib/ingest-sources-parse.ts says why there are two
// and which one wins.
function loadSources(): Map<string, string> {
  if (cached) return cached;
  const env = getEnv();
  cached = buildSourceMap(env.INGEST_SOURCES, env.INGEST_SOURCES_EXTRA);
  return cached;
}

export function getSourceSecret(slug: string): string | null {
  return loadSources().get(slug) ?? null;
}

/**
 * Returns every slug currently configured in `INGEST_SOURCES`, sorted.
 * Used by the inbox UI to surface ecosystem apps in the source filter even
 * before they have submitted anything — so a newly-added sibling appears
 * the moment its secret is provisioned, not the moment its first webhook
 * lands.
 */
export function listConfiguredSourceSlugs(): string[] {
  return Array.from(loadSources().keys()).sort();
}
