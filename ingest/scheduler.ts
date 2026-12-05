// Runs `ingest/run.ts` in a child process on a timer. Used by `npm run dev`
// (astro.config.mjs) and by the production server (server/index.ts), so the
// feed refreshes itself in both without a separate cron.
//
// A run starts right away when the feed is missing or older than the interval,
// otherwise when it becomes that old. Runs never overlap; a failed run is
// retried sooner than a full interval but never in a tight loop.

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { ROOT } from './paths.ts';

const MINUTE = 60_000;

/** process.env layered over .env, without modifying process.env. */
export function readEnv(): Record<string, string | undefined> {
  const file = resolve(ROOT, '.env');
  let fromFile: Record<string, string | undefined> = {};
  try {
    if (existsSync(file)) fromFile = parseEnv(readFileSync(file, 'utf8'));
  } catch {
    // malformed .env: ingest will report it; the server still starts
  }
  return { ...fromFile, ...process.env };
}

/** INGEST_INTERVAL_MINUTES, default 60, minimum 5. */
export function intervalFromEnv(env: Record<string, string | undefined>): number {
  const minutes = Number(env.INGEST_INTERVAL_MINUTES);
  return Math.max(5, Number.isFinite(minutes) && minutes > 0 ? minutes : 60) * MINUTE;
}

export interface IngestStatus {
  running: boolean;
  lastStartedAt?: string;
  lastFinishedAt?: string;
  lastExitCode?: number | null;
  nextRunAt?: string;
}

export interface IngestRunnerOptions {
  feedPath: string;
  intervalMs: number;
  log: (line: string) => void;
  /** Kill a run that takes longer than this. */
  timeoutMs?: number;
}

export interface IngestRunner {
  status: IngestStatus;
  start(): void;
  stop(): void;
  /** Run as soon as possible (after the current run, if one is going), e.g. when new data was uploaded. */
  runSoon(): void;
}

export function createIngestRunner({ feedPath, intervalMs, log, timeoutMs = 15 * MINUTE }: IngestRunnerOptions): IngestRunner {
  const status: IngestStatus = { running: false };
  let timer: NodeJS.Timeout | undefined;
  let child: ChildProcess | undefined;
  let stopped = false;
  let rerun = false;

  const scheduleIn = (ms: number) => {
    clearTimeout(timer);
    if (stopped) return;
    status.nextRunAt = new Date(Date.now() + ms).toISOString();
    timer = setTimeout(run, ms);
  };

  async function scheduleFromFeedAge() {
    let age = Infinity;
    try {
      age = Date.now() - (await stat(feedPath)).mtimeMs;
    } catch {
      // no feed yet
    }
    if (age === Infinity) log('no listings yet, fetching now (about a minute the first time)');
    else if (age >= intervalMs) log(`listings are ${Math.round(age / MINUTE)} min old, refreshing`);
    scheduleIn(Math.max(0, intervalMs - age));
  }

  function run() {
    if (status.running || stopped) return;
    status.running = true;
    status.lastStartedAt = new Date().toISOString();
    const t0 = Date.now();

    child = spawn(process.execPath, ['--env-file-if-exists=.env', '--import', 'tsx', 'ingest/run.ts'], {
      cwd: ROOT,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const forward = (chunk: Buffer) => {
      for (const line of chunk.toString().split(/\r?\n/)) if (line.trim() && !line.includes('.env not found')) log(line);
    };
    child.stdout?.on('data', forward);
    child.stderr?.on('data', forward);
    const killer = setTimeout(() => {
      log(`run exceeded ${timeoutMs / MINUTE} min, stopping it`);
      child?.kill();
    }, timeoutMs);

    child.on('error', (e) => log(`could not start ingest: ${e.message}`));
    child.on('close', (code) => {
      clearTimeout(killer);
      child = undefined;
      status.running = false;
      status.lastFinishedAt = new Date().toISOString();
      status.lastExitCode = code;
      const secs = ((Date.now() - t0) / 1000).toFixed(0);
      if (rerun) {
        rerun = false;
        log(`done in ${secs}s; running again for data that arrived meanwhile`);
        scheduleIn(0);
      } else if (code === 0) {
        log(`done in ${secs}s, next run in ${Math.round(intervalMs / MINUTE)} min`);
        scheduleIn(intervalMs);
      } else {
        const retry = Math.min(intervalMs, 10 * MINUTE);
        log(`failed (exit ${code}) after ${secs}s, retrying in ${Math.round(retry / MINUTE)} min`);
        scheduleIn(retry);
      }
    });
  }

  return {
    status,
    start: () => void scheduleFromFeedAge(),
    runSoon() {
      if (status.running) rerun = true;
      else scheduleIn(1000);
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      child?.kill();
    },
  };
}
