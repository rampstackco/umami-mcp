# Live smoke test

Run this after merge, with a real `UMAMI_API_KEY` in your environment. These
checks hit the live Umami Cloud API and are the maintainer's responsibility; the
automated test suite does not make live calls and no key is committed to this
repo or CI.

## Setup

```bash
export UMAMI_API_KEY=your_key_here
npm install
npm run build
```

You can drive the server over stdio with any MCP client, or wire it into Claude
Code:

```bash
claude mcp add umami --scope user --env UMAMI_API_KEY=$UMAMI_API_KEY -- node dist/index.js
```

## Checklist

- [ ] **Server starts.** With `UMAMI_API_KEY` set, the process starts and stays
      up. With the key unset, it exits immediately with a clear
      "UMAMI_API_KEY is not set" message and never prints the key.

- [ ] **`list_websites`** returns your configured sites: each expected website
      appears with its `id`, `name`, and `domain`.

- [ ] **`cohort_report` on one of your sites, 90d, US** reproduces its known
      figures. For a mid-traffic site you might see, for example, roughly
      **3.4k visitors** and an **~62% bounce** rate over the window (use your
      own site's real baseline). Confirm the response `window.startAt` /
      `window.endAt` bracket the last 90 days and that `topUrls`,
      `topReferrers`, and `topEvents` are each populated.

- [ ] **Datacenter-bot cohort report** reproduces a known bot signature: the
      referrer and URL mix that flags a datacenter/crawler traffic cohort (for
      instance, traffic concentrated in a single hosting-provider country code).

- [ ] **Deltas are sane.** In the `cohort_report` / `get_stats` output,
      `stats.deltas` equals current minus the `comparison` (previous period)
      values for pageviews, visitors, visits, bounces, and totaltime.

- [ ] **`get_metrics` type=event** returns event counts even if
      `get_event_data` reports the event-data endpoints are plan-gated.

- [ ] **Error paths.** A bogus `website_id` returns a message suggesting
      `list_websites`. (Optional) hammering the API surfaces the 429 rate-limit
      message with a retry hint rather than a raw stack trace.

## Notes

- Rate limit is 50 calls per 15 seconds per key. `cohort_report` uses 4 calls.
- If the known numbers have drifted, re-baseline against the Umami dashboard for
  the same window before treating a mismatch as a bug.
