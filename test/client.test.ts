import { test } from "node:test";
import assert from "node:assert/strict";

import { UmamiClient, UmamiError, buildUrl, type FetchLike } from "../src/client.js";

const KEY = "secret-key-should-never-leak";

// Build a mock fetch that records calls and returns a canned response.
function mockFetch(
  response: { status?: number; body?: unknown; text?: string; headers?: Record<string, string> },
  calls: Array<{ url: string; init?: { method?: string; headers?: Record<string, string> } }>,
): FetchLike {
  return async (url, init) => {
    calls.push({ url, init });
    const status = response.status ?? 200;
    const headers = response.headers ?? {};
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
      text: async () => response.text ?? JSON.stringify(response.body ?? {}),
      json: async () => response.body ?? {},
    };
  };
}

test("buildUrl: joins base + path and skips undefined query values", () => {
  const url = buildUrl("https://api.umami.is/v1", "/websites/abc/stats", {
    startAt: 100,
    endAt: 200,
    country: undefined,
    referrer: "google.com",
  });
  assert.equal(url, "https://api.umami.is/v1/websites/abc/stats?startAt=100&endAt=200&referrer=google.com");
});

test("buildUrl: trailing slash on base is normalized", () => {
  const url = buildUrl("https://api.umami.is/v1/", "/websites");
  assert.equal(url, "https://api.umami.is/v1/websites");
});

test("get: sends GET with x-umami-api-key header and accept json", async () => {
  const calls: Array<{ url: string; init?: { method?: string; headers?: Record<string, string> } }> = [];
  const client = new UmamiClient({
    apiKey: KEY,
    fetchImpl: mockFetch({ body: { ok: true } }, calls),
  });
  await client.get("/websites");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init?.method, "GET");
  assert.equal(calls[0].init?.headers?.["x-umami-api-key"], KEY);
  assert.equal(calls[0].init?.headers?.["accept"], "application/json");
  assert.equal(calls[0].url, "https://api.umami.is/v1/websites");
});

test("get: 401 maps to a clean message and never echoes the key", async () => {
  const calls: never[] = [];
  const client = new UmamiClient({
    apiKey: KEY,
    fetchImpl: mockFetch({ status: 401, text: "unauthorized" }, calls),
  });
  await assert.rejects(
    () => client.get("/websites"),
    (err: unknown) => {
      assert.ok(err instanceof UmamiError);
      assert.equal(err.status, 401);
      assert.equal(err.message, "Invalid or missing UMAMI_API_KEY");
      assert.ok(!err.message.includes(KEY));
      return true;
    },
  );
});

test("get: 429 surfaces the body verbatim plus a retry hint", async () => {
  const calls: never[] = [];
  const client = new UmamiClient({
    apiKey: KEY,
    fetchImpl: mockFetch(
      { status: 429, text: "too many requests", headers: { "retry-after": "15" } },
      calls,
    ),
  });
  await assert.rejects(
    () => client.get("/websites"),
    (err: unknown) => {
      assert.ok(err instanceof UmamiError);
      assert.equal(err.status, 429);
      assert.ok(err.message.includes("too many requests"));
      assert.match(err.retryHint ?? "", /Retry after 15s/);
      return true;
    },
  );
});

test("get: 429 without retry-after header falls back to the 15s hint", async () => {
  const calls: never[] = [];
  const client = new UmamiClient({
    apiKey: KEY,
    fetchImpl: mockFetch({ status: 429, text: "slow down" }, calls),
  });
  await assert.rejects(
    () => client.get("/websites"),
    (err: unknown) => {
      assert.ok(err instanceof UmamiError);
      assert.match((err as UmamiError).retryHint ?? "", /50 calls per 15 seconds/);
      return true;
    },
  );
});

test("get: other non-2xx surfaces status and body", async () => {
  const calls: never[] = [];
  const client = new UmamiClient({
    apiKey: KEY,
    fetchImpl: mockFetch({ status: 404, text: "not found" }, calls),
  });
  await assert.rejects(
    () => client.get("/websites/nope/stats"),
    (err: unknown) => {
      assert.ok(err instanceof UmamiError);
      assert.equal((err as UmamiError).status, 404);
      assert.ok((err as UmamiError).message.includes("not found"));
      return true;
    },
  );
});

test("get: a thrown transport error unwraps cause.code and adds the CA hint", async () => {
  // Node's fetch rejects with a bare "fetch failed" whose real reason hides in
  // err.cause.code (e.g. AV/proxy TLS interception -> UNABLE_TO_VERIFY_LEAF_SIGNATURE).
  const failing: FetchLike = async () => {
    const e = new TypeError("fetch failed");
    (e as { cause?: unknown }).cause = { code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" };
    throw e;
  };
  const client = new UmamiClient({ apiKey: KEY, fetchImpl: failing });
  await assert.rejects(
    () => client.get("/websites"),
    (err: unknown) => {
      assert.ok(err instanceof UmamiError);
      assert.ok(err.message.includes("UNABLE_TO_VERIFY_LEAF_SIGNATURE"));
      assert.match(err.retryHint ?? "", /--use-system-ca/);
      assert.ok(!err.message.includes(KEY));
      return true;
    },
  );
});

test("constructor: missing key fails fast", () => {
  assert.throws(() => new UmamiClient({ apiKey: "" }), /Missing UMAMI_API_KEY/);
});
