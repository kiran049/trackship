/** Says who we are and where to reach us, on every request we make. */
export const USER_AGENT = 'swe-internship-tracker (+https://trackship.tech)';

/** Error pages are often full HTML: keep the <title> or the visible text, not the markup. */
function excerpt(body: string): string {
  if (!/^\s*</.test(body)) return body.slice(0, 200);
  const title = body.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim();
  const text = body.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return (title || text).slice(0, 160);
}

export class HttpError extends Error {
  constructor(
    public status: number,
    public url: string,
    body: string,
    /** From a Retry-After header, when the server sent one. */
    public retryAfterMs?: number,
  ) {
    super(`HTTP ${status} for ${url}: ${excerpt(body)}`);
  }
}

function retryAfter(res: Response): number | undefined {
  const h = res.headers.get('retry-after');
  if (!h) return undefined;
  const secs = Number(h);
  const ms = Number.isFinite(secs) ? secs * 1000 : Date.parse(h) - Date.now();
  return ms > 0 ? ms : undefined;
}

/** fetch + JSON with a timeout and a couple of retries on 5xx/network errors. */
export async function fetchJson<T>(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit & { timeoutMs?: number; retries?: number } = {},
): Promise<T> {
  const { timeoutMs = 30_000, retries = 2, ...rest } = init;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetchImpl(url, {
        ...rest,
        headers: { 'user-agent': USER_AGENT, accept: 'application/json', ...(rest.headers ?? {}) },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        const err = new HttpError(res.status, url, await res.text().catch(() => ''), retryAfter(res));
        if (res.status < 500) throw err; // don't retry 4xx
        lastErr = err;
      } else {
        return (await res.json()) as T;
      }
    } catch (e) {
      if (e instanceof HttpError && e.status < 500) throw e;
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
  }
  throw lastErr;
}

/** Run `fn` over items with at most `limit` in flight. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  });
  await Promise.all(workers);
  return out;
}
