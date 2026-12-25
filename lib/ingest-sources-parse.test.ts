import { describe, expect, it } from "vitest";
import { buildSourceMap } from "./ingest-sources-parse";

const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);
const list = (...entries: [string, string][]) =>
  JSON.stringify(entries.map(([slug, hmac_secret]) => ({ slug, hmac_secret })));

describe("buildSourceMap", () => {
  it("reads the main list alone, as before", () => {
    const map = buildSourceMap(list(["tour-witus", A], ["fdac", B]), undefined, () => {});
    expect([...map.keys()].sort()).toEqual(["fdac", "tour-witus"]);
    expect(map.get("tour-witus")).toBe(A);
  });

  it("adds slugs from the extra list without touching the main list", () => {
    const map = buildSourceMap(list(["tour-witus", A]), list(["work-witus", C]), () => {});
    expect(map.get("tour-witus")).toBe(A);
    expect(map.get("work-witus")).toBe(C);
  });

  it("keeps the main list's secret when the extra list repeats a slug, and logs the slug only", () => {
    const logs: string[] = [];
    const map = buildSourceMap(list(["tour-witus", A]), list(["tour-witus", C]), (m) => logs.push(m));
    expect(map.get("tour-witus")).toBe(A);
    expect(logs).toEqual(["[ingest-sources] INGEST_SOURCES_EXTRA repeats tour-witus; INGEST_SOURCES keeps it"]);
    expect(logs.join(" ")).not.toContain(C);
  });

  it("ignores a broken extra list and keeps every main entry", () => {
    const logs: string[] = [];
    const map = buildSourceMap(list(["tour-witus", A]), "{not json", (m) => logs.push(m));
    expect(map.get("tour-witus")).toBe(A);
    expect(logs).toEqual(["[ingest-sources] INGEST_SOURCES_EXTRA is not valid JSON"]);
  });

  it("refuses an extra entry whose secret is too short, without dropping the main list", () => {
    const logs: string[] = [];
    const map = buildSourceMap(list(["tour-witus", A]), list(["work-witus", "short"]), (m) => logs.push(m));
    expect(map.has("work-witus")).toBe(false);
    expect(map.get("tour-witus")).toBe(A);
    expect(logs).toEqual(["[ingest-sources] INGEST_SOURCES_EXTRA schema invalid"]);
  });

  it("works with only the extra list set", () => {
    const map = buildSourceMap(undefined, list(["work-witus", C]), () => {});
    expect([...map.keys()]).toEqual(["work-witus"]);
  });
});
