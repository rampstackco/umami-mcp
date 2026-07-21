// Date handling for the Umami Cloud API.
//
// The API takes `startAt` / `endAt` as epoch milliseconds
// (https://docs.umami.is/docs/api/website-stats). This module converts the
// caller-facing inputs (ISO 8601 strings or a range shorthand) into that
// epoch-ms window.
//
// Timezone rule (per dispatch): naive datetimes with no offset are treated as
// UTC. JavaScript's Date.parse treats a bare `YYYY-MM-DDTHH:mm:ss` as *local*
// time, so we append `Z` when no zone is present to force UTC.

export interface TimeWindow {
  startAt: number;
  endAt: number;
}

// Range shorthand accepted by cohort_report and reused for convenience.
const RANGE_MS: Record<string, number> = {
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
  "90d": 90 * 24 * 60 * 60 * 1000,
};

export const RANGE_KEYS = Object.keys(RANGE_MS);

/**
 * Convert a single ISO 8601 string or epoch value to epoch milliseconds.
 * Accepts: a number (assumed epoch ms), a numeric string (epoch ms), or an
 * ISO 8601 datetime. Naive datetimes (no timezone) are interpreted as UTC.
 */
export function toEpochMs(value: string | number): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`Invalid timestamp: ${value}`);
    return value;
  }

  const s = value.trim();
  if (s === "") throw new Error("Empty date value");

  // Bare integer string: treat as epoch milliseconds.
  if (/^\d+$/.test(s)) return Number(s);

  // Does the string already carry a timezone (Z or +hh:mm / -hh:mm)?
  const hasZone = /[zZ]$/.test(s) || /[+-]\d{2}:?\d{2}$/.test(s);

  // A time component without a zone is naive: force UTC by appending Z.
  // A date-only value (`YYYY-MM-DD`) is already parsed as UTC by Date.parse.
  const normalized = hasZone ? s : s.includes("T") ? `${s}Z` : s;

  const ms = Date.parse(normalized);
  if (Number.isNaN(ms)) throw new Error(`Invalid ISO 8601 date: ${value}`);
  return ms;
}

/**
 * Resolve a range shorthand ("24h" | "7d" | "30d" | "90d") into an epoch-ms
 * window ending at `now`. `now` is injected so callers stay deterministic in
 * tests; the server passes Date.now().
 */
export function resolveRangeShorthand(range: string, now: number): TimeWindow {
  const ms = RANGE_MS[range.trim().toLowerCase()];
  if (ms === undefined) {
    throw new Error(
      `Unknown range "${range}". Use one of ${RANGE_KEYS.join(", ")}, ` +
        `an ISO 8601 "start/end" pair, or explicit start and end.`,
    );
  }
  return { startAt: now - ms, endAt: now };
}

/**
 * Resolve an explicit start/end pair (ISO or epoch) into an epoch-ms window.
 */
export function resolveWindow(start: string | number, end: string | number): TimeWindow {
  const startAt = toEpochMs(start);
  const endAt = toEpochMs(end);
  if (endAt < startAt) {
    throw new Error(`end (${endAt}) is before start (${startAt})`);
  }
  return { startAt, endAt };
}

/**
 * Resolve the flexible `range` field used by cohort_report. Accepts:
 *   - a shorthand: "24h" | "7d" | "30d" | "90d"
 *   - an explicit ISO pair joined by a slash: "2026-01-01/2026-02-01"
 */
export function resolveRange(range: string, now: number): TimeWindow {
  const trimmed = range.trim();
  if (trimmed.includes("/")) {
    const [start, end] = trimmed.split("/", 2);
    return resolveWindow(start.trim(), end.trim());
  }
  return resolveRangeShorthand(trimmed, now);
}
