// Entry point: `npm run ingest` (also run automatically by `npm run dev` and
// the production server, see ingest/scheduler.ts).
//
// Reads data/state.json, runs every enabled source, reconciles, dedupes, and
// writes data/listings.json for the frontend.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { attachLogos, loadDomainOverrides } from './logos.ts';
import { feedPath, statePath } from './paths.ts';
import { buildListings, emptyState, reconcile, type State } from './pipeline.ts';
import { SOURCES } from './sources/index.ts';
import type { Feed, SourceRunInfo } from './types.ts';

const STATE_PATH = statePath();
const FEED_PATH = feedPath();

async function readState(): Promise<State> {
  try {
    const s = JSON.parse(await readFile(STATE_PATH, 'utf8')) as State;
    return s.version === 1 ? s : emptyState();
  } catch {
    return emptyState();
  }
}

async function writeJson(path: string, data: unknown, pretty = false) {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, pretty ? 1 : 0));
  await rename(tmp, path);
}

async function main() {
  const now = new Date();
  const env = process.env;
  const only = (env.SOURCES ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const state = await readState();
  const runInfo: SourceRunInfo[] = [];

  for (const source of SOURCES) {
    const log = (...args: unknown[]) => console.log(`[${source.id}]`, ...args);
    const prev = state.sources[source.id] ?? { entries: {}, scratch: {} };
    state.sources[source.id] = prev;

    const enabled = only.length && !only.includes(source.id) ? 'not in SOURCES' : source.enabled(env);
    const due = enabled === true && source.due ? source.due(env, prev.scratch, now) : true;
    if (enabled !== true || due !== true) {
      const count = Object.keys(prev.entries).length;
      const reason = enabled !== true ? enabled : (due as string);
      log(`skipped: ${reason}`);
      // Waiting for its own schedule: keep reporting how the last real run went,
      // so a failure stays visible (and explains a count of 0) until the next run.
      const last = enabled === true ? prev.lastRun : undefined;
      if (last?.status === 'error') {
        runInfo.push({ id: source.id, label: source.label, status: 'error', message: `${last.message} (at ${last.at}; ${reason})`, count });
      } else {
        runInfo.push({ id: source.id, label: source.label, status: 'skipped', message: reason, count });
      }
      continue;
    }

    const t0 = Date.now();
    try {
      const result = await source.fetch({ env, state: prev.scratch, log, fetch: globalThis.fetch, now });
      prev.entries = reconcile(prev.entries, result, source, now);
      prev.lastSuccessAt = now.toISOString();
      prev.lastRun = { at: now.toISOString(), status: 'ok' };
      const count = Object.keys(prev.entries).length;
      log(`ok: ${result.listings.length} fetched, ${count} stored (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
      runInfo.push({ id: source.id, label: source.label, status: 'ok', count });
    } catch (e) {
      // Keep previous entries untouched so a transient failure doesn't close everything.
      const message = e instanceof Error ? e.message : String(e);
      prev.lastRun = { at: now.toISOString(), status: 'error', message };
      log(`error: ${message}`);
      runInfo.push({ id: source.id, label: source.label, status: 'error', message, count: Object.keys(prev.entries).length });
    }
  }

  // Drop state for sources that no longer exist.
  const known = new Set(SOURCES.map((s) => s.id));
  for (const id of Object.keys(state.sources)) if (!known.has(id)) delete state.sources[id];

  const entries = SOURCES.flatMap((s) => Object.values(state.sources[s.id]?.entries ?? {}));
  const listings = buildListings(entries, {
    now,
    priority: SOURCES.map((s) => s.id),
    labels: Object.fromEntries(SOURCES.map((s) => [s.id, s.label])),
    authoritative: new Set(SOURCES.filter((s) => s.mode === 'snapshot').map((s) => s.id)),
    ids: state.ids,
  });

  state.logos ??= {};
  await attachLogos(listings, {
    cache: state.logos,
    overrides: await loadDomainOverrides(),
    now,
    log: (...args) => console.log('[logos]', ...args),
  });

  const feed: Feed = { generatedAt: now.toISOString(), sources: runInfo, listings };
  await writeJson(STATE_PATH, state);
  await writeJson(FEED_PATH, feed);

  const open = listings.filter((l) => l.status === 'open').length;
  const multi = listings.filter((l) => l.sources.length > 1).length;
  console.log(`\nwrote ${listings.length} listings (${open} open, ${multi} merged across sources) -> ${FEED_PATH}`);
  const ran = runInfo.filter((r) => r.status !== 'skipped');
  if (ran.length && ran.every((r) => r.status === 'error')) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
