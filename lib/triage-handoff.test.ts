import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifySignature } from "./hmac";
import {
  forwardToTriage,
  serializeStartBody,
  triageHandoffConfig,
  type TriageStartBody,
} from "./triage-handoff";

// Fakes only: a made-up URL that is never contacted (fetch is injected) and a
// throwaway secret.
const CONFIG = { url: "https://triage.example.test/api/triage/start", secret: "s".repeat(64) };

const BODY: TriageStartBody = {
  submissionId: "4b1f0e8e-1111-4111-8111-111111111111",
  source: "flashlearnai",
  formType: "contact-form",
  submitterEmail: null,
  submitterName: null,
  payload: { message: "hi" },
  priority: "normal",
  receivedAt: "2026-12-04T00:00:00.000Z",
  traceparent: null,
  tracestate: null,
};

function responder(...statuses: Array<number | Error>) {
  const calls: RequestInit[] = [];
  const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
    calls.push(init ?? {});
    const next = statuses[Math.min(calls.length - 1, statuses.length - 1)];
    if (next instanceof Error) throw next;
    return new Response(null, { status: next });
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls };
}

describe("triage hand-off", () => {
  const sleep = vi.fn<(ms: number) => Promise<void>>(async () => {});

  beforeEach(() => {
    sleep.mockClear();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it("logs, rather than silently skips, when the settings are unset", () => {
    const ctx = { submissionId: BODY.submissionId, source: BODY.source };
    expect(triageHandoffConfig({}, ctx)).toBeNull();
    expect(console.warn).toHaveBeenCalledTimes(1);
    const message = vi.mocked(console.warn).mock.calls[0].join(" ");
    expect(message).toContain("TRIAGE_START_URL and TRIAGE_INGEST_SECRET");
    expect(message).toContain(BODY.submissionId);

    vi.mocked(console.warn).mockClear();
    expect(triageHandoffConfig({ TRIAGE_START_URL: CONFIG.url }, ctx)).toBeNull();
    expect(vi.mocked(console.warn).mock.calls[0].join(" ")).toContain("TRIAGE_INGEST_SECRET");
    expect(vi.mocked(console.warn).mock.calls[0].join(" ")).not.toContain(CONFIG.url);

    expect(
      triageHandoffConfig({ TRIAGE_START_URL: CONFIG.url, TRIAGE_INGEST_SECRET: CONFIG.secret }, ctx),
    ).toEqual(CONFIG);
  });

  it("leaves null fields out of the body (the agent's schema rejects null)", () => {
    const parsed = JSON.parse(serializeStartBody(BODY)) as Record<string, unknown>;
    expect(Object.values(parsed)).not.toContain(null);
    expect(parsed).not.toHaveProperty("traceparent");
    expect(parsed).not.toHaveProperty("submitterEmail");
    expect(parsed.submissionId).toBe(BODY.submissionId);
  });

  it("retries a 503 with backoff and delivers on the next attempt, signing each attempt", async () => {
    const { fetchImpl, calls } = responder(503, 200);
    const outcome = await forwardToTriage(CONFIG, BODY, { fetchImpl, sleep });

    expect(outcome).toEqual({ result: "delivered", attempts: 2, status: 200 });
    expect(sleep).toHaveBeenCalledWith(1000);
    for (const init of calls) {
      const headers = init.headers as Record<string, string>;
      expect(
        verifySignature({
          secret: CONFIG.secret,
          timestamp: headers["x-triage-timestamp"],
          rawBody: init.body as string,
          signature: headers["x-triage-signature"].replace(/^sha256=/, ""),
        }),
      ).toBe(true);
    }
  });

  it("retries network errors up to the limit, then logs that it gave up", async () => {
    const { fetchImpl } = responder(new TypeError("fetch failed"));
    const outcome = await forwardToTriage(CONFIG, BODY, { fetchImpl, sleep });

    expect(outcome).toMatchObject({ result: "gave_up", attempts: 3, error: "TypeError" });
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([1000, 3000]);
    expect(vi.mocked(console.error).mock.calls.at(-1)?.[0]).toContain("gave up");
  });

  it.each([400, 401, 504])("does not retry a %d", async (status) => {
    const { fetchImpl } = responder(status);
    const outcome = await forwardToTriage(CONFIG, BODY, { fetchImpl, sleep });
    expect(outcome).toEqual({ result: "rejected", attempts: 1, status });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("does not retry a timeout (the agent may still be running the first attempt)", async () => {
    const timeout = new Error("timed out");
    timeout.name = "TimeoutError";
    const { fetchImpl } = responder(timeout);
    const outcome = await forwardToTriage(CONFIG, BODY, { fetchImpl, sleep });
    expect(outcome).toMatchObject({ result: "gave_up", attempts: 1, error: "TimeoutError" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
