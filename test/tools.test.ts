import { test } from "node:test";
import assert from "node:assert/strict";

import { UmamiClient, type FetchLike } from "../src/client.js";
import { TOOL_DEFINITIONS, TOOL_HANDLERS } from "../src/tools.js";

const KEY = "k";
// Fixed clock for cohort_report range math: 2026-07-16T00:00:00Z.
const NOW = Date.UTC(2026, 6, 16, 0, 0, 0);

// Route a mocked fetch by pathname so composite tools get sensible bodies.
// Records every requested URL for snapshotting.
function routedClient(urls: string[], opts: { failEventData?: number } = {}): UmamiClient {
  const fetchImpl: FetchLike = async (url) => {
    urls.push(url);
    const path = new URL(url).pathname;
    let body: unknown = {};
    let status = 200;

    if (path.endsWith("/websites")) {
      body = { data: [{ id: "w1", name: "Site One", domain: "one.example", extra: "drop-me" }], count: 1 };
    } else if (path.endsWith("/stats")) {
      body = {
        pageviews: 100,
        visitors: 40,
        visits: 55,
        bounces: 30,
        totaltime: 9000,
        comparison: { pageviews: 80, visitors: 32, visits: 44, bounces: 20, totaltime: 8000 },
      };
    } else if (path.endsWith("/pageviews")) {
      body = { pageviews: [{ x: "2026-01-01T00:00:00Z", y: 5 }], sessions: [{ x: "2026-01-01T00:00:00Z", y: 3 }] };
    } else if (path.endsWith("/metrics")) {
      body = [{ x: "/home", y: 10 }];
    } else if (path.endsWith("/event-data/events")) {
      if (opts.failEventData) {
        status = opts.failEventData;
        return errResponse(status);
      }
      body = [{ fieldName: "plan", total: 3 }];
    }
    return okResponse(body);
  };
  return new UmamiClient({ apiKey: KEY, fetchImpl });
}

function okResponse(body: unknown) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
    json: async () => body,
  };
}

function errResponse(status: number) {
  return {
    ok: false,
    status,
    headers: { get: () => null },
    text: async () => "unavailable",
    json: async () => ({}),
  };
}

test("every tool definition has a handler and vice versa", () => {
  const defNames = TOOL_DEFINITIONS.map((d) => d.name).sort();
  const handlerNames = Object.keys(TOOL_HANDLERS).sort();
  assert.deepEqual(defNames, handlerNames);
  assert.equal(defNames.length, 6);
});

test("list_websites: projects to id/name/domain and snapshots URL", async () => {
  const urls: string[] = [];
  const client = routedClient(urls);
  const result = (await TOOL_HANDLERS.list_websites(client, {}, NOW)) as {
    count: number;
    websites: Array<Record<string, unknown>>;
  };
  assert.equal(urls[0], "https://api.umami.is/v1/websites?includeTeams=true");
  assert.equal(result.count, 1);
  assert.deepEqual(result.websites[0], { id: "w1", name: "Site One", domain: "one.example" });
});

test("get_stats: request URL includes window + filters; response has deltas", async () => {
  const urls: string[] = [];
  const client = routedClient(urls);
  const result = (await TOOL_HANDLERS.get_stats(
    client,
    { website_id: "w1", start: "2026-01-01", end: "2026-01-08", country: "US", referrer: "google.com", url: "/pricing" },
    NOW,
  )) as { window: { startAt: number; endAt: number }; stats: Record<string, unknown> };

  assert.equal(
    urls[0],
    "https://api.umami.is/v1/websites/w1/stats?startAt=" +
      Date.UTC(2026, 0, 1) +
      "&endAt=" +
      Date.UTC(2026, 0, 8) +
      "&country=US&referrer=google.com&url=%2Fpricing",
  );
  assert.equal(result.window.startAt, Date.UTC(2026, 0, 1));
  assert.deepEqual(result.stats.deltas, {
    pageviews: 20,
    visitors: 8,
    visits: 11,
    bounces: 10,
    totaltime: 1000,
  });
});

test("get_pageviews: default unit=day and timezone=UTC", async () => {
  const urls: string[] = [];
  const client = routedClient(urls);
  const result = (await TOOL_HANDLERS.get_pageviews(
    client,
    { website_id: "w1", start: "2026-01-01", end: "2026-01-02" },
    NOW,
  )) as { unit: string };
  assert.equal(result.unit, "day");
  assert.match(urls[0], /[?&]unit=day(&|$)/);
  assert.match(urls[0], /[?&]timezone=UTC(&|$)/);
});

test("get_metrics: default limit 25 and passes type through", async () => {
  const urls: string[] = [];
  const client = routedClient(urls);
  const result = (await TOOL_HANDLERS.get_metrics(
    client,
    { website_id: "w1", start: "2026-01-01", end: "2026-01-02", type: "url" },
    NOW,
  )) as { limit: number; type: string };
  assert.equal(result.limit, 25);
  assert.equal(result.type, "url");
  assert.match(urls[0], /[?&]type=url(&|$)/);
  assert.match(urls[0], /[?&]limit=25(&|$)/);
});

test("get_event_data: returns data when available", async () => {
  const urls: string[] = [];
  const client = routedClient(urls);
  const result = (await TOOL_HANDLERS.get_event_data(
    client,
    { website_id: "w1", start: "2026-01-01", end: "2026-01-02", event_name: "signup" },
    NOW,
  )) as { eventData: unknown };
  assert.deepEqual(result.eventData, [{ fieldName: "plan", total: 3 }]);
  assert.match(urls[0], /\/event-data\/events\?/);
  assert.match(urls[0], /[?&]event=signup(&|$)/);
});

test("get_event_data: plan-gated 403 returns a note, not an error", async () => {
  const urls: string[] = [];
  const client = routedClient(urls, { failEventData: 403 });
  const result = (await TOOL_HANDLERS.get_event_data(
    client,
    { website_id: "w1", start: "2026-01-01", end: "2026-01-02" },
    NOW,
  )) as { eventData: unknown; note?: string; apiStatus?: number };
  assert.equal(result.eventData, null);
  assert.match(result.note ?? "", /not available/);
  assert.equal(result.apiStatus, 403);
});

test("cohort_report: composes 4 calls and resolves range against now", async () => {
  const urls: string[] = [];
  const client = routedClient(urls);
  const result = (await TOOL_HANDLERS.cohort_report(
    client,
    { website_id: "w1", range: "90d", country: "US" },
    NOW,
  )) as {
    window: { startAt: number; endAt: number };
    stats: Record<string, unknown>;
    topUrls: unknown;
    topReferrers: unknown;
    topEvents: unknown;
  };

  assert.equal(urls.length, 4);
  assert.equal(result.window.endAt, NOW);
  assert.equal(result.window.startAt, NOW - 90 * 24 * 60 * 60 * 1000);
  assert.ok(result.stats.deltas);
  // The three metric calls request the documented dimensions at limit 10.
  const joined = urls.join("\n");
  assert.match(joined, /type=url&limit=10/);
  assert.match(joined, /type=referrer&limit=10/);
  assert.match(joined, /type=event&limit=10/);
});

test("cohort_report: ISO start/end pair via slash", async () => {
  const urls: string[] = [];
  const client = routedClient(urls);
  const result = (await TOOL_HANDLERS.cohort_report(
    client,
    { website_id: "w1", range: "2026-01-01/2026-02-01" },
    NOW,
  )) as { window: { startAt: number; endAt: number } };
  assert.equal(result.window.startAt, Date.UTC(2026, 0, 1));
  assert.equal(result.window.endAt, Date.UTC(2026, 1, 1));
});

test("unknown website_id (404) suggests list_websites", async () => {
  const urls: string[] = [];
  const fetchImpl: FetchLike = async (url) => {
    urls.push(url);
    return errResponse(404);
  };
  const client = new UmamiClient({ apiKey: KEY, fetchImpl });
  await assert.rejects(
    () => TOOL_HANDLERS.get_stats(client, { website_id: "bad", start: "2026-01-01", end: "2026-01-02" }, NOW),
    /call list_websites/,
  );
});
