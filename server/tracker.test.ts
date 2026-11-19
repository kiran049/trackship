import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from './api.ts';
import { signSession, verifySession } from './auth.ts';
import { parseCsv, toCsv } from './csv.ts';
import { csvToRows, parseStage, rowsToCsv, sanitizeRow, type TrackerRow } from './tracker-model.ts';

describe('csv', () => {
  it('parses quotes, escaped quotes, embedded newlines, CRLF, and a BOM', () => {
    expect(parseCsv('\ufeffa,b\r\n"x, y","he said ""hi"""\n"line1\nline2",\n')).toEqual([
      ['a', 'b'],
      ['x, y', 'he said "hi"'],
      ['line1\nline2', ''],
    ]);
  });

  it('round-trips and neutralizes formula cells', () => {
    const rows = [['=HYPERLINK("http://x")', '-note', 'plain', 'a,b']];
    const text = toCsv(rows);
    expect(text).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(text).toContain("'-note");
    expect(parseCsv(text)).toEqual([["'=HYPERLINK(\"http://x\")", "'-note", 'plain', 'a,b']]);
  });
});

describe('tracker model', () => {
  it('maps free-form statuses to stages and rounds', () => {
    expect(parseStage('Technical round 2')).toEqual({ status: 'Technical', round: 2 });
    expect(parseStage('behavioral')).toEqual({ status: 'Behavioral', round: null });
    expect(parseStage('HackerRank OA')).toEqual({ status: 'OA', round: null });
    expect(parseStage('phone screen')).toEqual({ status: 'Recruiter screen', round: null });
    expect(parseStage('Rejected :(')).toEqual({ status: 'Rejected', round: null });
    expect(parseStage('')).toEqual({ status: 'Waiting', round: null });
  });

  it('sanitizes rows: http(s) links only, valid dates, rounds only for interview stages', () => {
    const r = sanitizeRow({ company: ' Kira ', role: 'SWE Intern', url: 'javascript:alert(1)', status: 'OA', round: 3, applied: 'Nov 3, 2026' })!;
    expect(r).toMatchObject({ company: 'Kira', url: '', status: 'OA', round: null, applied: '2026-11-03' });
    expect(sanitizeRow({ company: 'A', status: 'Technical' })!.round).toBe(1);
    expect(sanitizeRow({ notes: 'no company or role' })).toBeNull();
  });

  it("imports a user's own spreadsheet by header names and round-trips ours", () => {
    const theirs = 'Company Name,Position,Date Applied,Stage,Extra\nStripe,SWE Intern,2026-10-01,Technical 2,x\n,,,,\nFigma,,2026-10-02,offer!,y\n';
    const { rows, skipped } = csvToRows(theirs);
    expect(skipped).toBe(0); // fully blank lines are dropped by the parser
    expect(rows.map((r) => [r.company, r.role, r.status, r.round, r.applied])).toEqual([
      ['Stripe', 'SWE Intern', 'Technical', 2, '2026-10-01'],
      ['Figma', '', 'Offer', null, '2026-10-02'],
    ]);
    expect(csvToRows(rowsToCsv(rows)).rows).toEqual(rows);
  });

  it('rejects files without a recognizable header', () => {
    expect(() => csvToRows('foo,bar\n1,2\n')).toThrow(/Company/);
  });
});

describe('sessions', () => {
  const user = { id: 'github-1', name: 'Ada', provider: 'github' as const };
  it('verifies, and rejects tampering and expiry', () => {
    const t = signSession(user, 's3cret', 2000);
    expect(verifySession(t, 's3cret', 1000)).toMatchObject(user);
    expect(verifySession(t, 'other', 1000)).toBeNull();
    expect(verifySession(t, 's3cret', 3000)).toBeNull();
    const sig = t.split('.')[1];
    const forged = Buffer.from(JSON.stringify({ ...user, id: 'github-2', exp: 2000 })).toString('base64url');
    expect(verifySession(`${forged}.${sig}`, 's3cret', 1000)).toBeNull();
  });
});

describe('api', () => {
  let dir: string;
  let server: Server;
  let base: string;

  // GitHub, mocked: any code works and signs in user 42.
  const githubFetch = (async (url: string) => {
    if (url.includes('access_token')) return Response.json({ access_token: 'tok' });
    if (url === 'https://api.github.com/user') return Response.json({ id: 42, login: 'ada', name: 'Ada', avatar_url: 'https://avatars/x' });
    throw new Error(`unexpected ${url}`);
  }) as unknown as typeof fetch;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'swe-tracker-api-'));
    const api = createApi({
      env: { GITHUB_CLIENT_ID: 'id', GITHUB_CLIENT_SECRET: 'secret', SESSION_SECRET: 'test-secret' },
      dataDir: dir,
      fetch: githubFetch,
      log: () => {},
    });
    server = createServer((req, res) => void api(req, res).then((handled) => handled || res.writeHead(404).end()));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });

  /** Run the OAuth round trip and return the session cookie. */
  async function signIn(): Promise<string> {
    const start = await fetch(`${base}/auth/github`, { redirect: 'manual' });
    expect(start.status).toBe(302);
    const authorize = new URL(start.headers.get('location')!);
    expect(authorize.origin).toBe('https://github.com');
    expect(authorize.searchParams.get('redirect_uri')).toBe(`${base}/auth/github/callback`);
    const state = authorize.searchParams.get('state')!;
    const stateCookie = start.headers.getSetCookie().find((c) => c.startsWith('oauth_state='))!.split(';')[0]!;

    const cb = await fetch(`${base}/auth/github/callback?code=abc&state=${state}`, { redirect: 'manual', headers: { cookie: stateCookie } });
    expect(cb.status).toBe(302);
    expect(cb.headers.get('location')).toBe('/#tracker');
    return cb.headers.getSetCookie().find((c) => c.startsWith('session='))!.split(';')[0]!;
  }

  it('reports who is signed in without prompting', async () => {
    const res = await fetch(`${base}/api/me`);
    expect(await res.json()).toEqual({ user: null, providers: [{ id: 'github', label: 'GitHub' }] });
  });

  it('refuses a callback whose state does not match', async () => {
    const res = await fetch(`${base}/auth/github/callback?code=abc&state=nope`, { redirect: 'manual', headers: { cookie: 'oauth_state=github.other' } });
    expect(res.headers.get('location')).toBe('/?signin=expired#tracker');
    expect(res.headers.getSetCookie().some((c) => c.startsWith('session=') && !c.startsWith('session=;'))).toBe(false);
  });

  it('404s an unconfigured provider and 401s the tracker when signed out', async () => {
    expect((await fetch(`${base}/auth/google`, { redirect: 'manual' })).status).toBe(404);
    expect((await fetch(`${base}/api/tracker`)).status).toBe(401);
  });

  it('signs in, tracks, edits, downloads, uploads, and deletes', async () => {
    const cookie = await signIn();
    const me = await (await fetch(`${base}/api/me`, { headers: { cookie } })).json();
    expect(me.user).toMatchObject({ id: 'github-42', name: 'Ada', provider: 'github' });

    const row: TrackerRow = {
      id: 'abc123',
      company: 'Kira',
      role: 'Software Engineering Intern',
      location: 'New York, NY',
      url: 'https://job.northern.dev/kira-x',
      status: 'Waiting',
      round: null,
      applied: '2026-11-19',
      updated: '2026-11-19',
      notes: '',
    };
    const put = (r: TrackerRow) =>
      fetch(`${base}/api/tracker/rows/${r.id}`, { method: 'PUT', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(r) });
    expect((await put(row)).status).toBe(200);
    expect((await put({ ...row, status: 'Technical', round: 2, notes: '=cmd' })).status).toBe(200);

    const { rows } = await (await fetch(`${base}/api/tracker`, { headers: { cookie } })).json();
    expect(rows).toEqual([{ ...row, status: 'Technical', round: 2, notes: '=cmd' }]);

    const csv = await fetch(`${base}/api/tracker.csv`, { headers: { cookie } });
    expect(csv.headers.get('content-disposition')).toMatch(/attachment; filename="internship-applications-/);
    const text = await csv.text();
    expect(text).toContain("'=cmd");

    const up = await fetch(`${base}/api/tracker.csv`, {
      method: 'PUT',
      headers: { cookie, 'content-type': 'text/csv' },
      body: `${text}Figma,Product Engineer Intern,,OA,,2026-11-01,,,,\n`,
    });
    const uploaded = await up.json();
    expect(uploaded.rows.map((r: TrackerRow) => [r.company, r.status, r.notes])).toEqual([
      ['Kira', 'Technical', '=cmd'],
      ['Figma', 'OA', ''],
    ]);

    expect((await fetch(`${base}/api/tracker/rows/abc123`, { method: 'DELETE', headers: { cookie } })).status).toBe(204);
    const after = await (await fetch(`${base}/api/tracker`, { headers: { cookie } })).json();
    expect(after.rows.map((r: TrackerRow) => r.company)).toEqual(['Figma']);
    expect(await readdir(join(dir, 'tracker'))).toEqual(['github-42.csv']);
  });

  it('refuses cross-origin writes and bad uploads', async () => {
    const cookie = await signIn();
    const cross = await fetch(`${base}/api/tracker/rows/x`, { method: 'DELETE', headers: { cookie, origin: 'https://evil.example' } });
    expect(cross.status).toBe(403);
    const bad = await fetch(`${base}/api/tracker.csv`, { method: 'PUT', headers: { cookie }, body: 'just,some,numbers\n1,2,3\n' });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toMatch(/Company/);
  });
});
