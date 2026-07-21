// Umami Cloud API client. Read-only and GET-only by construction: this class
// exposes a single `get()` method and never sends a body or a mutating verb.
//
// Confirmed against the Umami docs before writing (see hard gate):
//   - Base URL for Cloud:  https://api.umami.is/v1
//     https://docs.umami.is/docs/cloud/api-key
//   - Auth header:         x-umami-api-key: <key>
//     https://docs.umami.is/docs/cloud/api-key
//   - Rate limit:          50 calls / 15 seconds (per API key)
//     https://docs.umami.is/docs/cloud/api-key

export const DEFAULT_BASE_URL = "https://api.umami.is/v1";

export type QueryValue = string | number | boolean | undefined;
export type Query = Record<string, QueryValue>;

// Minimal fetch signature so tests can inject a mock without pulling DOM libs.
export type FetchLike = (
  input: string,
  init?: { method?: string; headers?: Record<string, string> },
) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
  json(): Promise<unknown>;
}>;

export interface UmamiClientOptions {
  apiKey: string;
  baseUrl?: string;
  // Injectable for tests; defaults to the global fetch (Node 20+).
  fetchImpl?: FetchLike;
}

export class UmamiError extends Error {
  readonly status?: number;
  readonly retryHint?: string;
  readonly body?: string;

  constructor(message: string, opts: { status?: number; retryHint?: string; body?: string } = {}) {
    super(message);
    this.name = "UmamiError";
    this.status = opts.status;
    this.retryHint = opts.retryHint;
    this.body = opts.body;
  }
}

/** Build a fully-qualified URL, skipping undefined query values. */
export function buildUrl(baseUrl: string, path: string, query?: Query): string {
  // `path` is always an absolute path segment like "/websites/:id/stats".
  const base = baseUrl.replace(/\/+$/, "");
  const rel = path.startsWith("/") ? path : `/${path}`;
  const url = new URL(base + rel);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined) continue;
      url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}

export class UmamiClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;

  constructor(options: UmamiClientOptions) {
    if (!options.apiKey) {
      // Fail fast; the key never gets echoed anywhere downstream.
      throw new UmamiError("Missing UMAMI_API_KEY");
    }
    this.apiKey = options.apiKey;
    this.baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
    const impl = options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike | undefined);
    if (!impl) {
      throw new UmamiError("No fetch implementation available (need Node 20+ or a fetch polyfill)");
    }
    this.fetchImpl = impl;
  }

  /**
   * Perform a GET request against the Umami Cloud API. This is the only
   * request method on the client; there is intentionally no post/put/delete.
   */
  async get(path: string, query?: Query): Promise<unknown> {
    const url = buildUrl(this.baseUrl, path, query);

    let res;
    try {
      res = await this.fetchImpl(url, {
        method: "GET",
        headers: {
          accept: "application/json",
          // Cloud auth header. Never logged or surfaced in error text.
          "x-umami-api-key": this.apiKey,
        },
      });
    } catch (err) {
      // fetch() only rejects on transport-level failures (DNS, TLS, connection
      // reset) — never on an HTTP status. Node collapses these to a bare
      // "fetch failed"; unwrap err.cause.code so the reason is visible, and add
      // the fix for the common case: an AV/proxy TLS interceptor whose root CA
      // lives in the OS store that Node ignores by default.
      throw wrapFetchError(err);
    }

    if (res.status === 401) {
      throw new UmamiError("Invalid or missing UMAMI_API_KEY", { status: 401 });
    }

    if (res.status === 429) {
      // Surface Umami's rate-limit response verbatim, plus a retry hint.
      const body = await safeText(res);
      const retryAfter = res.headers.get("retry-after");
      const hint = retryAfter
        ? `Retry after ${retryAfter}s.`
        : "Umami Cloud allows 50 calls per 15 seconds; retry in ~15s.";
      throw new UmamiError(`Rate limited by Umami. ${body}`.trim(), {
        status: 429,
        retryHint: hint,
        body,
      });
    }

    if (!res.ok) {
      const body = await safeText(res);
      throw new UmamiError(`Umami API error ${res.status}. ${body}`.trim(), {
        status: res.status,
        body,
      });
    }

    return res.json();
  }
}

/** Turn a thrown fetch() transport error into a UmamiError with a usable hint. */
export function wrapFetchError(err: unknown): UmamiError {
  const cause = (err as { cause?: { code?: unknown } } | null)?.cause;
  const code = typeof cause?.code === "string" ? cause.code : undefined;
  const base = err instanceof Error && err.message ? err.message : String(err);
  const detail = code ? `${base} (${code})` : base;
  return new UmamiError(`Network error reaching Umami: ${detail}`, {
    retryHint:
      "TLS/network error reaching Umami; on AV/proxy-intercepted machines run node with --use-system-ca.",
  });
}

async function safeText(res: { text(): Promise<string> }): Promise<string> {
  try {
    return (await res.text()).slice(0, 2000);
  } catch {
    return "";
  }
}
