// npm run push:workday          fetch now, by hand
// npm run schedule:workday      or let this Mac do it on its own (schedule-workday.ts)
//
// Fetches the Workday career sites in the watchlist from this computer and
// uploads the result to the production site (PUSH_URL, default
// https://trackship.tech), for when Workday refuses the server's IP.
//
// Stays polite on its own:
//   - at most once every 6 hours, counting uploads from any computer (--force to override)
//   - one site at a time, pausing between requests, identifying itself as trackship.tech
//   - at the first "429 Too Many Requests" it stops, uploads nothing, and won't
//     run again for 24 hours
//   - before asking Workday anything it checks that the server is reachable and
//     accepts the token, so no fetch is wasted on an upload that can't land
// It also saves the result locally (DATA_DIR/uploads/workday.json), so
// `npm run dev` with WORKDAY_MODE=upload shows the same data without asking Workday again.
//
// --auto is for the scheduled job, which starts this every hour: "not due yet"
// and "offline" are normal there and end quietly; a problem only you can fix
// (wrong token, server not set up, Workday blocking this computer) shows a
// macOS notification, once per problem rather than every hour.
//
// Needs INGEST_UPLOAD_TOKEN in .env: the same value as on the server.

import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { HttpError, USER_AGENT } from './http.ts';
import { dataDir } from './paths.ts';
import { loadCompanies, type WatchedCompany } from './sources/ats/common.ts';
import { fetchWorkdaySite, parseWorkdayUrl, RATE_LIMIT_BACKOFF_MS } from './sources/ats/workday.ts';
import { writeUpload } from './sources/ats/workday-upload.ts';
import type { RawListing } from './types.ts';

export const MIN_GAP_MS = 6 * 3_600_000;
/** An hourly schedule lands a few seconds either side of the 6-hour mark: don't lose an hour over that. */
const SLACK_MS = 10 * 60_000;
const hours = (ms: number) => `${Math.round(ms / 3_600_000)} h`;

export interface Collected {
  listings: RawListing[];
  /** Sites that failed: their listings stay as they were on the server. */
  preservePrefixes: string[];
  /** Set when Workday answered 429: stop, upload nothing. */
  rateLimited?: { company: string; retryAfterMs?: number };
}

/** Fetch every watched Workday site, one at a time; stop at the first 429. */
export async function collectWorkday(
  fetchImpl: typeof fetch,
  companies: WatchedCompany[],
  now: Date,
  log: (...args: unknown[]) => void = console.log,
  pauseMs?: number,
): Promise<Collected> {
  const out: Collected = { listings: [], preservePrefixes: [] };
  for (const c of companies) {
    try {
      const found = await fetchWorkdaySite(fetchImpl, c, now, { log, pauseMs });
      out.listings.push(...found);
      log(`  ${c.name.padEnd(20)} ${found.length}`);
    } catch (e) {
      if (e instanceof HttpError && e.status === 429) {
        out.rateLimited = { company: c.name, retryAfterMs: e.retryAfterMs };
        return out;
      }
      out.preservePrefixes.push(`${parseWorkdayUrl(c.token)?.tenant ?? c.token}:`);
      log(`  ${c.name.padEnd(20)} failed: ${e instanceof Error ? e.message : e}`);
    }
  }
  return out;
}

export interface PushStamp {
  lastRunAt?: string;
  /** Set after a 429: don't contact Workday before this. */
  blockedUntil?: string;
  /** --auto: the problem last shown as a notification, so each is shown once. Cleared by a good upload. */
  problem?: string;
}

/**
 * Why Workday shouldn't be asked now, or null when a fetch is due. `serverFetchedAt`
 * is when the server's current upload was fetched (from any computer).
 */
export function notDueReason(stamp: PushStamp, serverFetchedAt: string | undefined, now: Date, force: boolean): string | null {
  if (stamp.blockedUntil && Date.parse(stamp.blockedUntil) > now.getTime()) {
    return `Workday asked us to slow down; not contacting it again until ${new Date(stamp.blockedUntil).toLocaleString()}.`;
  }
  if (force) return null;
  const times = [stamp.lastRunAt, serverFetchedAt].map((t) => (t ? Date.parse(t) : NaN)).filter((t) => !Number.isNaN(t));
  const since = now.getTime() - Math.max(-Infinity, ...times);
  if (since >= MIN_GAP_MS - SLACK_MS) return null;
  return `Last Workday fetch was ${hours(since)} ago; it's checked at most every ${hours(MIN_GAP_MS)}. (--force to run anyway)`;
}

/** A macOS notification. Awaited: launchd ends the job's leftover processes when it exits. */
async function notify(message: string): Promise<void> {
  if (process.platform !== 'darwin') return;
  const script = ['-e', 'on run argv', '-e', 'display notification (item 1 of argv) with title "Trackship: Workday push"', '-e', 'end run'];
  await promisify(execFile)('osascript', [...script, message]).catch(() => {});
}

/** Returns the exit code. */
async function main(): Promise<number> {
  const env = process.env;
  const args = process.argv.slice(2);
  const force = args.includes('--force');
  const auto = args.includes('--auto');
  const target = (env.PUSH_URL || 'https://trackship.tech').replace(/\/+$/, '');
  const token = env.INGEST_UPLOAD_TOKEN;
  const now = new Date();

  const stampPath = join(dataDir(env), 'push-workday.json');
  const stamp: PushStamp = await readFile(stampPath, 'utf8').then((s) => JSON.parse(s) as PushStamp, () => ({}));
  const saveStamp = async () => {
    await mkdir(dirname(stampPath), { recursive: true });
    await writeFile(stampPath, JSON.stringify(stamp, null, 1));
  };

  // The scheduled job's log gets a few lines an hour: start each message with the time.
  const time = () => (auto ? `${new Date().toISOString()} ` : '');
  const say = (msg: string) => console.log(`${time()}${msg}`);
  /** Not due, or offline: routine for the scheduled job, so it ends quietly. */
  const skip = (msg: string) => {
    say(msg);
    return auto ? 0 : 1;
  };
  /** Something that needs fixing by hand. Under --auto, notifies once per distinct `key`. */
  const problem = async (key: string, msg: string) => {
    console.error(`${time()}${msg}`);
    if (auto && stamp.problem !== key) await notify(msg);
    stamp.problem = key;
    await saveStamp();
    return 1;
  };

  try {
    if (!token) return await problem('no-token', 'INGEST_UPLOAD_TOKEN is not set. Put the same value in .env and in the server\'s variables (see README).');

    // Decide from the local stamp first, so most hourly runs make no request at all.
    const early = notDueReason(stamp, undefined, now, force);
    if (early) return skip(early);

    // Is the server there and does it take our token? Ask before Workday.
    const auth = { authorization: `Bearer ${token}`, 'user-agent': USER_AGENT };
    let check: Response;
    try {
      check = await fetch(`${target}/api/ingest/workday`, { headers: auth, signal: AbortSignal.timeout(20_000) });
    } catch (e) {
      return skip(`Can't reach ${target} (${e instanceof Error ? e.message : e}); will try again later.`);
    }
    if (check.status === 404) {
      return await problem('server-404', `${target} doesn't accept uploads yet: set INGEST_UPLOAD_TOKEN in Railway's variables and deploy the latest code.`);
    }
    if (check.status === 401) return await problem('server-401', `${target} refused the upload token: INGEST_UPLOAD_TOKEN in .env must match Railway's.`);
    if (!check.ok) return skip(`${target} answered HTTP ${check.status}; will try again later.`);
    const server = (await check.json().catch(() => ({}))) as { upload?: { fetchedAt?: string } | null };
    const notDue = notDueReason(stamp, server.upload?.fetchedAt ?? undefined, now, force);
    if (notDue) return skip(notDue);

    const companies = loadCompanies().filter((c) => c.ats === 'workday');
    say(`Fetching ${companies.length} Workday career sites (one at a time; this takes a few minutes)...`);
    stamp.lastRunAt = now.toISOString();
    await saveStamp();
    const t0 = Date.now();
    const got = await collectWorkday(globalThis.fetch, companies, now);

    if (got.rateLimited) {
      const wait = Math.max(RATE_LIMIT_BACKOFF_MS, got.rateLimited.retryAfterMs ?? 0);
      stamp.blockedUntil = new Date(now.getTime() + wait).toISOString();
      return await problem(
        `rate-limited:${stamp.blockedUntil}`,
        `Workday answered "429 Too Many Requests" at ${got.rateLimited.company}, so nothing was uploaded. Not contacting Workday again for ${hours(wait)}; the site keeps the last upload until then.`,
      );
    }
    const okSites = companies.length - got.preservePrefixes.length;
    if (companies.length > 0 && okSites === 0) {
      return await problem('all-failed', `All ${companies.length} Workday sites failed, so nothing was uploaded. The log says why.`);
    }
    say(`${got.listings.length} internships from ${okSites}/${companies.length} sites in ${Math.round((Date.now() - t0) / 1000)}s`);

    const body = { fetchedAt: now.toISOString(), listings: got.listings, preservePrefixes: got.preservePrefixes };
    await writeUpload(dataDir(env), { ...body, uploadedAt: new Date().toISOString() });

    let res: Response;
    try {
      res = await fetch(`${target}/api/ingest/workday`, {
        method: 'PUT',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (e) {
      console.error(`${time()}Upload to ${target} failed: ${e instanceof Error ? e.message : e}. Next try in about ${hours(MIN_GAP_MS)}.`);
      return 1;
    }
    const reply = (await res.json().catch(() => ({}))) as { saved?: number; dropped?: number; error?: string };
    if (!res.ok) {
      const msg = `Upload to ${target} failed (HTTP ${res.status}): ${reply.error ?? 'no details'}`;
      if (res.status >= 500) {
        console.error(`${time()}${msg}`);
        return 1;
      }
      return await problem(`upload-${res.status}`, msg);
    }
    stamp.problem = undefined;
    await saveStamp();
    say(`Uploaded to ${target}: ${reply.saved} saved${reply.dropped ? `, ${reply.dropped} rejected by the server` : ''}. The site refreshes in about a minute.`);
    return 0;
  } catch (e) {
    return await problem(`crash:${e instanceof Error ? e.message : e}`, `push:workday stopped with an error: ${e instanceof Error ? e.message : e}`);
  }
}

// Run main() only when executed directly, not when imported by tests.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then(
    (code) => process.exit(code),
    (e) => {
      console.error(e instanceof Error ? e.message : e);
      process.exit(1);
    },
  );
}
