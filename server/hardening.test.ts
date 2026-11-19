// Upload abuse and injection: the tracker must only ever hold validated tracker
// rows, within size limits, and nothing uploaded can come back out as active content.

import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from './api.ts';
import { signSession } from './auth.ts';
import { parseCsv, toCsv } from './csv.ts';
import { cleanField, csvToRows, LIMITS, MAX_ROWS, sanitizeRow, type TrackerRow } from './tracker-model.ts';
import { createTrackerStore, MAX_FILE_BYTES, StorageLimitError } from './tracker-store.ts';

const row = (i: number, extra: Partial<TrackerRow> = {}): TrackerRow => ({
  id: `r${i}`,
  company: `Company ${i}`,
  role: 'Software Engineer Intern',
  location: 'Toronto, ON',
  url: `https://example.com/jobs/${i}`,
  status: 'Waiting',
  round: null,
  applied: '2026-11-01',
  updated: '2026-11-01',
  notes: '',
  ...extra,
});

describe('field cleaning', () => {
  it('strips control, bidi-override and zero-width characters and keeps fields on one line', () => {
    expect(cleanField('Acme\u202e lanretni\u202c', 100)).toBe('Acme lanretni');
    expect(cleanField('a\u200bb\u0000c\u0007d', 100)).toBe('a b c d');
    expect(cleanField('line one\r\nline two\tthree', 100)).toBe('line one line two three');
    expect(cleanField('x'.repeat(10_000), LIMITS.notes)).toHaveLength(LIMITS.notes);
  });

  it('caps every field and only keeps plain http(s) links', () => {
    const r = sanitizeRow({
      company: 'c'.repeat(1000),
      role: 'r'.repeat(1000),
      notes: 'n'.repeat(10_000),
      url: `https://example.com/?q=${'a'.repeat(5000)}`,
      applied: '1970-01-01',
    })!;
    expect(r.company).toHaveLength(LIMITS.company);
    expect(r.role).toHaveLength(LIMITS.role);
    expect(r.notes).toHaveLength(LIMITS.notes);
    expect(r.url).toBe(''); // a truncated URL would be wrong; drop it
    expect(r.applied).toBe('');
    for (const bad of ['javascript:alert(1)', 'data:text/html,<script>', 'file:///etc/passwd', 'https://user:pw@evil.example/']) {
      expect(sanitizeRow({ company: 'A', url: bad })!.url).toBe('');
    }
  });

  it('ignores unknown columns and rejects more than MAX_ROWS rows', () => {
    const { rows } = csvToRows('Company,Payload,Notes\nAcme,SECRET-BLOB,hi\n');
    expect(JSON.stringify(rows)).not.toContain('SECRET-BLOB');
    const big = `Company\n${Array.from({ length: MAX_ROWS + 1 }, (_, i) => `C${i}`).join('\n')}\n`;
    expect(() => csvToRows(big)).toThrow(/more than/);
  });
});

describe('csv output', () => {
  it('quotes semicolons so semicolon-locale Excel cannot split a cell into a formula', () => {
    const text = toCsv([['x;=HYPERLINK("http://evil")', '@SUM(1)', '+1', '-1', '\t=1']]);
    expect(text).toContain('"x;=HYPERLINK(""http://evil"")"');
    // Every formula-looking cell starts with an apostrophe once parsed.
    expect(parseCsv(text)[0]!.slice(1).every((c) => c.startsWith("'"))).toBe(true);
  });
});

describe('storage limits', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'swe-tracker-store-'));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it('caps each user file', async () => {
    const store = createTrackerStore(join(dir, 'a'));
    const fat = Array.from({ length: MAX_ROWS }, (_, i) => row(i, { notes: 'n'.repeat(LIMITS.notes) }));
    await expect(store.update('github-1', () => ({ rows: fat, result: null }))).rejects.toThrow(StorageLimitError);
    // A realistic full season fits.
    await store.update('github-1', () => ({ rows: Array.from({ length: MAX_ROWS }, (_, i) => row(i)), result: null }));
    const size = (await readFile(join(dir, 'a', 'github-1.csv'))).length;
    expect(size).toBeLessThan(MAX_FILE_BYTES);
  });

  it('caps all trackers together, and frees space on delete', async () => {
    const store = createTrackerStore(join(dir, 'b'), { totalLimitBytes: 2000 });
    const some = (n: number) => () => ({ rows: Array.from({ length: n }, (_, i) => row(i)), result: null });
    await store.update('github-1', some(10)); // ~1.4 KB
    await expect(store.update('github-2', some(10))).rejects.toThrow(/storage on this server is full/);
    await store.update('github-1', some(5)); // shrinking is always allowed
    await store.remove('github-1');
    await store.update('github-2', some(10)); // space was freed
    expect(await readdir(join(dir, 'b'))).toEqual(['github-2.csv']);
  });
});

describe('api hardening', () => {
  let dir: string;
  let server: Server;
  let base: string;
  let cookie: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'swe-tracker-hard-'));
    const api = createApi({ env: { SESSION_SECRET: 's', GITHUB_CLIENT_ID: 'x', GITHUB_CLIENT_SECRET: 'y' }, dataDir: dir, log: () => {} });
    server = createServer((req, res) => void api(req, res).then((h) => h || res.writeHead(404).end()));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    cookie = `session=${signSession({ id: 'github-7', name: 'T', provider: 'github' }, 's', Date.now() + 3_600_000)}`;
  });
  afterAll(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });

  const upload = (body: BodyInit) => fetch(`${base}/api/tracker.csv`, { method: 'PUT', headers: { cookie }, body });

  it('stores only re-serialized rows, never the uploaded bytes', async () => {
    const res = await upload('Company,Role,Secret\n<script>alert(1)</script>,=cmd|calc,blob-blob-blob\n');
    expect(res.status).toBe(200);
    const stored = await readFile(join(dir, 'tracker', 'github-7.csv'), 'utf8');
    expect(stored).not.toContain('blob-blob-blob'); // unknown column dropped
    expect(stored.split('\r\n')[0]).toBe('\ufeffCompany,Role,Location,Status,Round,Applied,Updated,Notes,URL,ID');
    expect(stored).toContain("'=cmd|calc"); // formula neutralized on disk too
    // Served back as an attachment that can't be sniffed into HTML.
    const dl = await fetch(`${base}/api/tracker.csv`, { headers: { cookie } });
    expect(dl.headers.get('x-content-type-options')).toBe('nosniff');
    expect(dl.headers.get('content-disposition')).toMatch(/^attachment;/);
  });

  it('refuses binary files and oversized bodies', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);
    expect((await upload(png)).status).toBe(400);
    expect((await upload('Company\n' + 'A'.repeat(1024 * 1024 + 10))).status).toBe(413);
    const bigRow = await fetch(`${base}/api/tracker/rows/r1`, {
      method: 'PUT',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ company: 'A', notes: 'x'.repeat(20_000) }),
    });
    expect(bigRow.status).toBe(413);
  });

  it('rejects malformed row requests', async () => {
    const put = (path: string, body: string) =>
      fetch(`${base}/api/tracker/rows/${path}`, { method: 'PUT', headers: { cookie, 'content-type': 'application/json' }, body });
    expect((await put('%E0%A4%A', '{}')).status).toBe(400); // bad escape in id
    expect((await put('ok', '[1,2]')).status).toBe(400);
    expect((await put('ok', '{"__proto__":{"polluted":1},"company":"A"}')).status).toBe(200);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect((await put('..%2F..%2Fetc', '{"company":"A"}')).status).toBe(400); // id must match the safe pattern
  });

  it('rate-limits uploads per account', async () => {
    let last = 0;
    for (let i = 0; i < 25 && last !== 429; i++) last = (await upload('Company\nAcme\n')).status;
    expect(last).toBe(429);
  });
});
