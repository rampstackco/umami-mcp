import { test } from "node:test";
import assert from "node:assert/strict";

import {
  toEpochMs,
  resolveRangeShorthand,
  resolveWindow,
  resolveRange,
} from "../src/dates.js";

// A fixed "now" so range math is deterministic: 2026-07-16T00:00:00Z.
const NOW = Date.UTC(2026, 6, 16, 0, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

test("toEpochMs: ISO with Z is parsed as UTC", () => {
  assert.equal(toEpochMs("2026-01-01T00:00:00Z"), Date.UTC(2026, 0, 1, 0, 0, 0));
});

test("toEpochMs: naive datetime (no zone) is treated as UTC", () => {
  // If this were parsed as local time the result would shift by the offset.
  assert.equal(toEpochMs("2026-01-01T12:00:00"), Date.UTC(2026, 0, 1, 12, 0, 0));
});

test("toEpochMs: date-only is UTC midnight", () => {
  assert.equal(toEpochMs("2026-01-01"), Date.UTC(2026, 0, 1, 0, 0, 0));
});

test("toEpochMs: offset zone is honored", () => {
  assert.equal(toEpochMs("2026-01-01T00:00:00+02:00"), Date.UTC(2025, 11, 31, 22, 0, 0));
});

test("toEpochMs: numeric string is epoch ms", () => {
  assert.equal(toEpochMs("1700000000000"), 1700000000000);
});

test("toEpochMs: number passes through", () => {
  assert.equal(toEpochMs(1700000000000), 1700000000000);
});

test("toEpochMs: invalid string throws", () => {
  assert.throws(() => toEpochMs("not-a-date"), /Invalid ISO 8601/);
});

test("toEpochMs: empty string throws", () => {
  assert.throws(() => toEpochMs("   "), /Empty date/);
});

test("resolveRangeShorthand: 24h/7d/30d/90d end at now", () => {
  assert.deepEqual(resolveRangeShorthand("24h", NOW), { startAt: NOW - DAY, endAt: NOW });
  assert.deepEqual(resolveRangeShorthand("7d", NOW), { startAt: NOW - 7 * DAY, endAt: NOW });
  assert.deepEqual(resolveRangeShorthand("30d", NOW), { startAt: NOW - 30 * DAY, endAt: NOW });
  assert.deepEqual(resolveRangeShorthand("90d", NOW), { startAt: NOW - 90 * DAY, endAt: NOW });
});

test("resolveRangeShorthand: case-insensitive", () => {
  assert.deepEqual(resolveRangeShorthand("7D", NOW), { startAt: NOW - 7 * DAY, endAt: NOW });
});

test("resolveRangeShorthand: unknown range throws with guidance", () => {
  assert.throws(() => resolveRangeShorthand("5w", NOW), /Unknown range/);
});

test("resolveWindow: explicit ISO pair", () => {
  const w = resolveWindow("2026-01-01", "2026-02-01");
  assert.equal(w.startAt, Date.UTC(2026, 0, 1));
  assert.equal(w.endAt, Date.UTC(2026, 1, 1));
});

test("resolveWindow: end before start throws", () => {
  assert.throws(() => resolveWindow("2026-02-01", "2026-01-01"), /before start/);
});

test("resolveRange: shorthand path", () => {
  assert.deepEqual(resolveRange("30d", NOW), { startAt: NOW - 30 * DAY, endAt: NOW });
});

test("resolveRange: ISO start/end pair via slash", () => {
  const w = resolveRange("2026-01-01/2026-02-01", NOW);
  assert.equal(w.startAt, Date.UTC(2026, 0, 1));
  assert.equal(w.endAt, Date.UTC(2026, 1, 1));
});
