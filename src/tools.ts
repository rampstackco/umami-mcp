// Tool definitions and handlers for the Umami Cloud MCP server.
//
// Every tool is read-only and maps to a documented GET endpoint:
//   list_websites   -> GET /websites
//   get_stats       -> GET /websites/:id/stats
//   get_pageviews   -> GET /websites/:id/pageviews
//   get_metrics     -> GET /websites/:id/metrics
//   get_event_data  -> GET /websites/:id/event-data/events
//   cohort_report   -> composite of stats + metrics (url, referrer, event)
//
// Endpoint/param references:
//   https://docs.umami.is/docs/api/website-stats  (stats, pageviews, metrics)
//   https://docs.umami.is/docs/api/events         (event-data)
//   https://docs.umami.is/docs/api/websites       (list)
//
// Responses are compact JSON (no prose). Every time-scoped response echoes the
// resolved { startAt, endAt } epoch window so the caller can verify it.

import { UmamiClient, UmamiError, type Query } from "./client.js";
import {
  RANGE_KEYS,
  resolveRange,
  resolveWindow,
  type TimeWindow,
} from "./dates.js";

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties?: boolean;
  };
}

export type ToolHandler = (
  client: UmamiClient,
  args: Record<string, unknown>,
  now: number,
) => Promise<unknown>;

// Metric types exposed by get_metrics. The dispatch contract lists these
// seven. Note: current Umami docs label the URL dimension `path`; `url` is the
// long-standing alias Umami accepts, so we pass it through verbatim. Documented
// in the README.
const METRIC_TYPES = ["url", "referrer", "browser", "os", "device", "country", "event"] as const;

// ---- helpers ---------------------------------------------------------------

function requireString(args: Record<string, unknown>, key: string): string {
  const v = args[key];
  if (typeof v !== "string" || v.trim() === "") {
    throw new UmamiError(`Missing required string argument "${key}"`);
  }
  return v;
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") throw new UmamiError(`Argument "${key}" must be a string`);
  return v;
}

function windowFromArgs(args: Record<string, unknown>): TimeWindow {
  const start = args["start"];
  const end = args["end"];
  if (
    (typeof start !== "string" && typeof start !== "number") ||
    (typeof end !== "string" && typeof end !== "number")
  ) {
    throw new UmamiError('Both "start" and "end" are required (ISO 8601 or epoch ms)');
  }
  return resolveWindow(start, end);
}

// GET against a website-scoped endpoint, turning "unknown id" errors into an
// actionable hint (per dispatch error-handling rules).
async function getForWebsite(
  client: UmamiClient,
  websiteId: string,
  path: string,
  query?: Query,
): Promise<unknown> {
  try {
    return await client.get(`/websites/${encodeURIComponent(websiteId)}${path}`, query);
  } catch (err) {
    if (err instanceof UmamiError && (err.status === 404 || err.status === 400)) {
      throw new UmamiError(
        `${err.message} (unknown website_id "${websiteId}"? call list_websites to see valid ids)`,
        { status: err.status, body: err.body },
      );
    }
    throw err;
  }
}

function windowPayload(w: TimeWindow): { startAt: number; endAt: number } {
  return { startAt: w.startAt, endAt: w.endAt };
}

// Compute per-metric deltas from Umami's { ...current, comparison: {...prev} }
// stats shape (https://docs.umami.is/docs/api/website-stats).
function withDeltas(stats: unknown): unknown {
  if (!stats || typeof stats !== "object") return stats;
  const s = stats as Record<string, unknown>;
  const comparison = (s.comparison ?? {}) as Record<string, unknown>;
  const keys = ["pageviews", "visitors", "visits", "bounces", "totaltime"];
  const deltas: Record<string, number> = {};
  for (const k of keys) {
    const cur = typeof s[k] === "number" ? (s[k] as number) : undefined;
    const prev = typeof comparison[k] === "number" ? (comparison[k] as number) : undefined;
    if (cur !== undefined && prev !== undefined) deltas[k] = cur - prev;
  }
  return { ...s, deltas };
}

// ---- tool definitions ------------------------------------------------------

export const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: "list_websites",
    description:
      "List every website on the Umami account: id, name, and domain. Call this first to discover valid website_id values for the other tools.",
    inputSchema: {
      type: "object",
      properties: {
        include_teams: {
          type: "boolean",
          description: "Include websites owned by teams you belong to. Default true.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_stats",
    description:
      "Summary stats for a website over a window: visitors, visits, pageviews, bounces, totaltime, plus the previous period's values and computed deltas.",
    inputSchema: {
      type: "object",
      properties: {
        website_id: { type: "string", description: "Umami website id (from list_websites)." },
        start: { type: "string", description: "Window start: ISO 8601 or epoch ms. Naive datetimes are UTC." },
        end: { type: "string", description: "Window end: ISO 8601 or epoch ms." },
        country: { type: "string", description: "Optional filter: ISO country code, e.g. US." },
        referrer: { type: "string", description: "Optional filter: referrer domain." },
        url: { type: "string", description: "Optional filter: page URL/path." },
      },
      required: ["website_id", "start", "end"],
      additionalProperties: false,
    },
  },
  {
    name: "get_pageviews",
    description:
      "Pageviews and sessions as a timeseries over a window, bucketed by day or hour.",
    inputSchema: {
      type: "object",
      properties: {
        website_id: { type: "string", description: "Umami website id." },
        start: { type: "string", description: "Window start: ISO 8601 or epoch ms." },
        end: { type: "string", description: "Window end: ISO 8601 or epoch ms." },
        unit: { type: "string", enum: ["day", "hour"], description: "Bucket size. Default day." },
        country: { type: "string", description: "Optional filter: ISO country code." },
        referrer: { type: "string", description: "Optional filter: referrer domain." },
      },
      required: ["website_id", "start", "end"],
      additionalProperties: false,
    },
  },
  {
    name: "get_metrics",
    description:
      "Top values for one dimension over a window (e.g. top URLs, referrers, browsers). Returns [{ x: value, y: visitors }].",
    inputSchema: {
      type: "object",
      properties: {
        website_id: { type: "string", description: "Umami website id." },
        start: { type: "string", description: "Window start: ISO 8601 or epoch ms." },
        end: { type: "string", description: "Window end: ISO 8601 or epoch ms." },
        type: {
          type: "string",
          enum: [...METRIC_TYPES],
          description: "Dimension to break down by.",
        },
        limit: { type: "number", description: "Max rows. Default 25." },
        country: { type: "string", description: "Optional filter: ISO country code." },
        referrer: { type: "string", description: "Optional filter: referrer domain." },
      },
      required: ["website_id", "start", "end", "type"],
      additionalProperties: false,
    },
  },
  {
    name: "get_event_data",
    description:
      "Custom event-data properties collected over a window, optionally for one event name. Requires an Umami plan that exposes the event-data endpoints; returns a clear note if unavailable. For simple event counts use get_metrics with type=event.",
    inputSchema: {
      type: "object",
      properties: {
        website_id: { type: "string", description: "Umami website id." },
        start: { type: "string", description: "Window start: ISO 8601 or epoch ms." },
        end: { type: "string", description: "Window end: ISO 8601 or epoch ms." },
        event_name: { type: "string", description: "Optional: restrict to one event name." },
      },
      required: ["website_id", "start", "end"],
      additionalProperties: false,
    },
  },
  {
    name: "cohort_report",
    description:
      "One-call snapshot for a website: stats (with deltas) plus top 10 URLs, top 10 referrers, and top 10 events, over a range.",
    inputSchema: {
      type: "object",
      properties: {
        website_id: { type: "string", description: "Umami website id." },
        range: {
          type: "string",
          description: `Time range: ${RANGE_KEYS.join(" | ")}, or an ISO 8601 "start/end" pair.`,
        },
        country: { type: "string", description: "Optional filter: ISO country code." },
      },
      required: ["website_id", "range"],
      additionalProperties: false,
    },
  },
];

// ---- handlers --------------------------------------------------------------

export const TOOL_HANDLERS: Record<string, ToolHandler> = {
  async list_websites(client, args) {
    const includeTeams = args["include_teams"] === undefined ? true : Boolean(args["include_teams"]);
    const raw = (await client.get("/websites", { includeTeams })) as {
      data?: Array<{ id: string; name: string; domain: string }>;
    };
    const websites = (raw.data ?? []).map((w) => ({ id: w.id, name: w.name, domain: w.domain }));
    return { count: websites.length, websites };
  },

  async get_stats(client, args) {
    const websiteId = requireString(args, "website_id");
    const window = windowFromArgs(args);
    const query: Query = {
      startAt: window.startAt,
      endAt: window.endAt,
      country: optionalString(args, "country"),
      referrer: optionalString(args, "referrer"),
      url: optionalString(args, "url"),
    };
    const stats = await getForWebsite(client, websiteId, "/stats", query);
    return { window: windowPayload(window), stats: withDeltas(stats) };
  },

  async get_pageviews(client, args) {
    const websiteId = requireString(args, "website_id");
    const window = windowFromArgs(args);
    const unit = optionalString(args, "unit") ?? "day";
    const query: Query = {
      startAt: window.startAt,
      endAt: window.endAt,
      unit,
      // Naive datetimes are UTC; keep bucketing in UTC to match.
      timezone: "UTC",
      country: optionalString(args, "country"),
      referrer: optionalString(args, "referrer"),
    };
    const series = await getForWebsite(client, websiteId, "/pageviews", query);
    return { window: windowPayload(window), unit, series };
  },

  async get_metrics(client, args) {
    const websiteId = requireString(args, "website_id");
    const window = windowFromArgs(args);
    const type = requireString(args, "type");
    const limit = typeof args["limit"] === "number" ? (args["limit"] as number) : 25;
    const query: Query = {
      startAt: window.startAt,
      endAt: window.endAt,
      type,
      limit,
      country: optionalString(args, "country"),
      referrer: optionalString(args, "referrer"),
    };
    const metrics = await getForWebsite(client, websiteId, "/metrics", query);
    return { window: windowPayload(window), type, limit, metrics };
  },

  async get_event_data(client, args) {
    const websiteId = requireString(args, "website_id");
    const window = windowFromArgs(args);
    const eventName = optionalString(args, "event_name");
    const query: Query = {
      startAt: window.startAt,
      endAt: window.endAt,
      event: eventName,
    };
    try {
      const eventData = await getForWebsite(client, websiteId, "/event-data/events", query);
      return { window: windowPayload(window), eventData };
    } catch (err) {
      // Plan-gated endpoints answer 400/402/403/404 depending on tier. Report
      // the limitation plainly instead of faking data.
      if (err instanceof UmamiError && [400, 402, 403, 404].includes(err.status ?? 0)) {
        return {
          window: windowPayload(window),
          eventData: null,
          note: "event-data endpoints are not available for this account/plan; use get_metrics with type=event for event counts",
          apiStatus: err.status,
        };
      }
      throw err;
    }
  },

  async cohort_report(client, args, now) {
    const websiteId = requireString(args, "website_id");
    const range = requireString(args, "range");
    const country = optionalString(args, "country");
    const window = resolveRange(range, now);
    const base: Query = { startAt: window.startAt, endAt: window.endAt, country };

    const [stats, topUrls, topReferrers, topEvents] = await Promise.all([
      getForWebsite(client, websiteId, "/stats", base),
      getForWebsite(client, websiteId, "/metrics", { ...base, type: "url", limit: 10 }),
      getForWebsite(client, websiteId, "/metrics", { ...base, type: "referrer", limit: 10 }),
      getForWebsite(client, websiteId, "/metrics", { ...base, type: "event", limit: 10 }),
    ]);

    return {
      window: windowPayload(window),
      range,
      stats: withDeltas(stats),
      topUrls,
      topReferrers,
      topEvents,
    };
  },
};
