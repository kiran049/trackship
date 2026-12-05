// Production server: `npm start` (Railway runs this via the Dockerfile).
//
// Serves the static Astro build from dist/, the live feed at
// /data/listings.json, sign-in and the tracker API (server/api.ts), and
// /healthz, and keeps the feed fresh by running
// ingest on a timer (INGEST_INTERVAL_MINUTES, default 60). No separate cron.

import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { dataDir, feedPath, ROOT } from '../ingest/paths.ts';
import { createIngestRunner, intervalFromEnv, readEnv } from '../ingest/scheduler.ts';
import { createApi } from './api.ts';
import { createFeedHandler } from './feed.ts';
import { findAsset, loadAssets, SECURITY_HEADERS, sendAsset } from './static.ts';

const env = readEnv();
const DIST = resolve(ROOT, 'dist');
const PORT = Number(env.PORT) || 4321;
const FEED_PATH = feedPath(env);

const log = (...args: unknown[]) => console.log(new Date().toISOString(), ...args);

const assets = await loadAssets(DIST);
const notFound = assets.get('/404.html');

const runner =
  env.INGEST_SCHEDULE === '0'
    ? undefined
    : createIngestRunner({ feedPath: FEED_PATH, intervalMs: intervalFromEnv(env), log: (line) => log('[ingest]', line) });
const serveFeed = createFeedHandler({ feedPath: FEED_PATH, isRefreshing: () => runner?.status.running ?? false });
const api = createApi({ env, dataDir: dataDir(env), log, onWorkdayUpload: () => runner?.runSoon() });

const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url ?? '/', 'http://localhost');
  try {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    if (await api(req, res)) return;
    if (pathname === '/healthz') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ ok: true, ingest: runner?.status ?? 'disabled' }));
      return;
    }
    if (pathname === '/data/listings.json') {
      await serveFeed(req, res);
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' }).end();
      return;
    }
    const asset = findAsset(assets, pathname);
    if (asset) sendAsset(req, res, asset);
    else if (notFound) sendAsset(req, res, notFound, 404);
    else res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
  } catch (e) {
    log('request failed', pathname, e);
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' });
    res.end('Internal error');
  }
});

server.listen(PORT, () => {
  log(`listening on :${PORT}, data in ${resolve(FEED_PATH, '..')}`);
  runner?.start();
});

// Railway sends SIGTERM before replacing the container. Ingest writes
// atomically, so killing a run halfway loses nothing.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    log(`${signal}, shutting down`);
    runner?.stop();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
