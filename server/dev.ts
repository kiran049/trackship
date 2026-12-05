// Astro integration for `npm run dev`: serves the live feed, sign-in, and the
// tracker API like the production server does, and refreshes the feed in the
// background, so there's no
// need to run `npm run ingest` by hand. Set INGEST_ON_DEV=0 to turn the
// background refresh off.

import type { AstroIntegration } from 'astro';
import { dataDir, feedPath } from '../ingest/paths.ts';
import { createIngestRunner, intervalFromEnv, readEnv, type IngestRunner } from '../ingest/scheduler.ts';
import { createApi } from './api.ts';
import { createFeedHandler } from './feed.ts';

export function liveFeed(): AstroIntegration {
  let runner: IngestRunner | undefined;
  return {
    name: 'live-feed',
    hooks: {
      'astro:server:setup': ({ server, logger }) => {
        const env = readEnv();
        const path = feedPath(env);
        const log = logger.fork('ingest');

        runner?.stop(); // dev server restarted (e.g. config edit)
        const current =
          env.INGEST_ON_DEV === '0'
            ? undefined
            : createIngestRunner({ feedPath: path, intervalMs: intervalFromEnv(env), log: (line) => log.info(line) });
        runner = current;

        const serveFeed = createFeedHandler({ feedPath: path, isRefreshing: () => current?.status.running ?? false });
        const api = createApi({
          env,
          dataDir: dataDir(env),
          log: (...args) => logger.fork('api').info(args.join(' ')),
          onWorkdayUpload: () => current?.runSoon(),
        });
        server.middlewares.use((req, res, next) => {
          if (req.url?.split('?')[0]?.endsWith('/data/listings.json')) serveFeed(req, res).catch(next);
          else api(req, res).then((handled) => handled || next(), next);
        });
        current?.start();
      },
      'astro:server:done': () => {
        runner?.stop();
        runner = undefined;
      },
    },
  };
}
