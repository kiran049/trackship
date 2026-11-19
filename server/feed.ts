// Serves data/listings.json at /data/listings.json, in dev (as Vite middleware)
// and in production (server/index.ts).
//
// - Compressed once per feed version (brotli/gzip), with an ETag for 304s.
// - `x-ingest: running` tells the page a refresh is in progress, so it can
//   pick up the new feed without a manual reload.
// - Before the first ingest finishes there is no feed: answer 503 + JSON so
//   the page shows "fetching listings" and retries.

import { readFile, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { promisify } from 'node:util';
import { brotliCompress, constants as zlib, gzip } from 'node:zlib';

const brotli = promisify(brotliCompress);
const gz = promisify(gzip);

interface Cached {
  mtimeMs: number;
  size: number;
  etag: string;
  identity: Buffer;
  br: Buffer;
  gzip: Buffer;
}

export interface FeedHandlerOptions {
  feedPath: string;
  isRefreshing: () => boolean;
}

export type FeedHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

export function pickEncoding(acceptEncoding: string | undefined): 'br' | 'gzip' | 'identity' {
  const accepted = (acceptEncoding ?? '').toLowerCase();
  if (/\bbr\b/.test(accepted)) return 'br';
  if (/\bgzip\b/.test(accepted)) return 'gzip';
  return 'identity';
}

export function createFeedHandler({ feedPath, isRefreshing }: FeedHandlerOptions): FeedHandler {
  let cached: Cached | undefined;
  let loading: Promise<Cached | undefined> | undefined;

  async function load(): Promise<Cached | undefined> {
    let st;
    try {
      st = await stat(feedPath);
    } catch {
      return undefined;
    }
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached;
    const identity = await readFile(feedPath);
    const [br, gzip] = await Promise.all([
      brotli(identity, { params: { [zlib.BROTLI_PARAM_QUALITY]: 6, [zlib.BROTLI_PARAM_SIZE_HINT]: identity.length } }),
      gz(identity, { level: 6 }),
    ]);
    cached = { mtimeMs: st.mtimeMs, size: st.size, etag: `"${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`, identity, br, gzip };
    return cached;
  }

  return async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' }).end();
      return;
    }
    loading ??= load().finally(() => (loading = undefined));
    const feed = await loading;
    const common = {
      'cache-control': 'no-cache',
      'x-ingest': isRefreshing() ? 'running' : 'idle',
      vary: 'Accept-Encoding',
    };

    if (!feed) {
      const body = JSON.stringify({
        status: 'warming',
        message: isRefreshing()
          ? 'Fetching listings for the first time. This takes about a minute.'
          : 'No listings yet. Run `npm run ingest` (or wait for the next scheduled run).',
      });
      res.writeHead(503, { ...common, 'content-type': 'application/json', 'retry-after': '5' });
      res.end(req.method === 'HEAD' ? undefined : body);
      return;
    }

    if (req.headers['if-none-match'] === feed.etag) {
      res.writeHead(304, { ...common, etag: feed.etag }).end();
      return;
    }

    const encoding = pickEncoding(req.headers['accept-encoding']);
    const body = encoding === 'identity' ? feed.identity : feed[encoding];
    res.writeHead(200, {
      ...common,
      'content-type': 'application/json; charset=utf-8',
      'content-length': body.length,
      etag: feed.etag,
      ...(encoding !== 'identity' && { 'content-encoding': encoding }),
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  };
}
