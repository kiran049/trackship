import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../../../server/api.ts';
import { collectWorkday, MIN_GAP_MS, notDueReason } from '../../push-workday.ts';
import { LABEL, launchdPlist } from '../../schedule-workday.ts';
import { uploadPath, validateUpload, writeUpload } from './workday-upload.ts';
import { workday } from './workday.ts';

const NOW = new Date('2026-11-20T20:00:00Z');
const NVIDIA = { name: 'NVIDIA', ats: 'workday' as const, token: 'https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite' };
const URL_OK = 'https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite/job/US-CA-Santa-Clara/Software-Intern_JR1';
const good = (over: Record<string, unknown> = {}) => ({
  externalId: 'nvidia:JR1',
  company: 'NVIDIA',
  title: 'Software Engineering Intern',
  locations: ['US, CA, Santa Clara'],
  url: URL_OK,
  sourceUrl: URL_OK,
  status: 'open',
  datePosted: '2026-11-18T00:00:00.000Z',
  terms: ['Summer 2027'],
  ...over,
});
const upload = (listings: unknown[], extra: Record<string, unknown> = {}) => ({ fetchedAt: NOW.toISOString(), listings, preservePrefixes: [], ...extra });

describe('validateUpload', () => {
  it('keeps listings that belong to a watched Workday site', () => {
    const r = validateUpload(upload([good()]), [NVIDIA], NOW);
    expect(r.dropped).toBe(0);
    expect(r.listings[0]).toMatchObject({ externalId: 'nvidia:JR1', company: 'NVIDIA', url: URL_OK });
  });

  it('drops anything that could put other companies or links on the site', () => {
    const r = validateUpload(
      upload([
        good({ url: 'https://evil.example/phish' }),
        good({ sourceUrl: 'javascript:alert(1)' }),
        good({ url: 'https://nvidia.wd5.myworkdayjobs.com/OtherSite/job/x' }),
        good({ company: 'Totally Real Bank' }),
        good({ externalId: 'notwatched:JR1' }),
        good({ status: 'closed' }),
        good({ title: '' }),
        good({ locations: 'not a list' }),
      ]),
      [NVIDIA],
      NOW,
    );
    expect(r.listings).toHaveLength(0);
    expect(r.dropped).toBe(8);
  });

  it('cleans invisible characters and only keeps prefixes of watched sites', () => {
    const rlo = String.fromCodePoint(0x202e);
    const r = validateUpload(upload([good({ title: `Software${rlo} Intern` })], { preservePrefixes: ['nvidia:', 'evil:', 'nvidia'] }), [NVIDIA], NOW);
    expect(r.listings[0]!.title).toBe('Software Intern');
    expect(r.preservePrefixes).toEqual(['nvidia:']);
  });

  it('rejects malformed or stale uploads', () => {
    expect(() => validateUpload({ nope: 1 }, [NVIDIA], NOW)).toThrow(/Expected/);
    expect(() => validateUpload(upload([], { fetchedAt: '2026-11-01T00:00:00Z' }), [NVIDIA], NOW)).toThrow(/two days/);
  });
});

describe('workday upload mode', () => {
  it('applies each new upload once and never contacts Workday', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wd-up-'));
    const env = { WORKDAY_MODE: 'upload', DATA_DIR: dir };
    const state: Record<string, unknown> = {};
    const noNetwork = (() => Promise.reject(new Error('network used'))) as unknown as typeof fetch;
    try {
      expect(workday.due!(env, state, NOW)).toMatch(/waiting for the first upload/);
      await writeUpload(dir, { ...upload([good()]), uploadedAt: NOW.toISOString() } as never);
      expect(workday.due!(env, state, NOW)).toBe(true);
      const res = await workday.fetch({ env, state, log: () => {}, fetch: noNetwork, now: NOW });
      expect(res.listings).toHaveLength(1);
      expect(workday.due!(env, state, NOW)).toMatch(/waiting for the next upload/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('PUT /api/ingest/workday', () => {
  const TOKEN = 'x'.repeat(40);
  let dir: string;
  let server: Server;
  let base: string;
  let refreshed = 0;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'wd-api-'));
    const api = createApi({
      env: { SESSION_SECRET: 's', INGEST_UPLOAD_TOKEN: TOKEN },
      dataDir: dir,
      log: () => {},
      now: () => NOW.getTime(),
      onWorkdayUpload: () => refreshed++,
    });
    server = createServer((req, res) => void api(req, res).then((h) => h || res.writeHead(404).end()));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });

  const put = (body: unknown, token = TOKEN) =>
    fetch(`${base}/api/ingest/workday`, { method: 'PUT', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('refuses a wrong token and saves nothing', async () => {
    expect((await put(upload([good()]), 'y'.repeat(40))).status).toBe(401);
    expect((await put(upload([good()]), '')).status).toBe(401);
    await expect(readFile(uploadPath(dir))).rejects.toThrow();
  });

  it('saves a valid upload, reports what it dropped, and triggers a refresh', async () => {
    const res = await put(upload([good(), good({ externalId: 'nvidia:JR2', url: 'https://evil.example/' })]));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ saved: 1, dropped: 1, preserved: 0 });
    const saved = JSON.parse(await readFile(uploadPath(dir), 'utf8'));
    expect(saved.listings).toHaveLength(1);
    expect(saved.uploadedAt).toBe(NOW.toISOString());
    expect(refreshed).toBe(1);
  });

  it('GET reports the last upload to the right token only', async () => {
    const get = (token = TOKEN) => fetch(`${base}/api/ingest/workday`, { headers: { authorization: `Bearer ${token}` } });
    expect((await get('y'.repeat(40))).status).toBe(401);
    const res = await get();
    expect(res.status).toBe(200);
    // The PUT test above saved one listing.
    expect(await res.json()).toEqual({ upload: { fetchedAt: NOW.toISOString(), uploadedAt: NOW.toISOString(), listings: 1 } });
  });

  it('is switched off entirely without a configured token', async () => {
    const api = createApi({ env: { SESSION_SECRET: 's' }, dataDir: dir, log: () => {} });
    const s = createServer((req, res) => void api(req, res));
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    try {
      const res = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/api/ingest/workday`, { method: 'PUT', body: '{}' });
      expect(res.status).toBe(404);
    } finally {
      s.close();
    }
  });
});

describe('push script', () => {
  it('stops at the first 429 and asks no other site', async () => {
    const urls: string[] = [];
    const limited = (async (url: string) => {
      urls.push(url);
      return new Response('<html><title>Too Many Requests</title></html>', { status: 429, headers: { 'retry-after': '7200' } });
    }) as unknown as typeof fetch;
    const others = ['intel', 'micron'].map((t) => ({ name: t, ats: 'workday' as const, token: `https://${t}.wd1.myworkdayjobs.com/External` }));
    const got = await collectWorkday(limited, [NVIDIA, ...others], NOW, () => {}, 0);
    expect(urls).toHaveLength(1);
    expect(got.rateLimited).toEqual({ company: 'NVIDIA', retryAfterMs: 7_200_000 });
    expect(got.listings).toHaveLength(0);
  });
});

describe('push schedule', () => {
  const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

  it('fetches only when no computer has fetched in the last 6 hours', () => {
    expect(notDueReason({}, undefined, NOW, false)).toBeNull();
    expect(notDueReason({ lastRunAt: ago(2 * 3_600_000) }, undefined, NOW, false)).toMatch(/2 h ago/);
    // Another computer (or a manual run) uploaded recently: the server's time counts too.
    expect(notDueReason({ lastRunAt: ago(9 * 3_600_000) }, ago(3_600_000), NOW, false)).toMatch(/1 h ago/);
    expect(notDueReason({ lastRunAt: ago(9 * 3_600_000) }, ago(7 * 3_600_000), NOW, false)).toBeNull();
  });

  it("doesn't skip an hourly tick that lands a few seconds short of 6 hours", () => {
    expect(notDueReason({ lastRunAt: ago(MIN_GAP_MS - 5_000) }, undefined, NOW, false)).toBeNull();
  });

  it('--force skips the wait but never a 429 block', () => {
    expect(notDueReason({ lastRunAt: ago(60_000) }, undefined, NOW, true)).toBeNull();
    const blocked = { blockedUntil: new Date(NOW.getTime() + 3_600_000).toISOString() };
    expect(notDueReason(blocked, undefined, NOW, true)).toMatch(/slow down/);
  });

  it('writes a launchd job that runs the push in --auto mode from the project folder', () => {
    const plist = launchdPlist({ node: '/opt/homebrew/bin/node', root: '/Users/me/R&D/swe-tracker', log: '/Users/me/Library/Logs/x.log' });
    expect(plist).toContain(`<string>${LABEL}</string>`);
    expect(plist).toContain('<string>/opt/homebrew/bin/node</string>');
    expect(plist).toContain('<string>--auto</string>');
    expect(plist).toContain('<string>/Users/me/R&amp;D/swe-tracker</string>');
    expect(plist).toMatch(/<key>StartInterval<\/key>\s*<integer>3600<\/integer>/);
  });
});
