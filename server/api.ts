// Sign-in and the application tracker, shared by the production server
// (server/index.ts) and `npm run dev` (server/dev.ts).
//
//   GET  /api/me                      { user | null, providers }   (never prompts)
//   GET  /auth/{google,github}        start sign-in
//   GET  /auth/{provider}/callback    finish sign-in, back to /#tracker
//   POST /auth/logout
//   GET  /api/tracker                 { rows }
//   PUT  /api/tracker/rows/{id}       add or update one row
//   DELETE /api/tracker/rows/{id}
//   GET  /api/tracker.csv             download
//   PUT  /api/tracker.csv             upload (replaces the tracker)
//   DELETE /api/tracker               delete all of the user's tracker data
//   GET  /api/ingest/workday          when the last Workday upload was fetched
//   PUT  /api/ingest/workday          Workday results from `npm run push:workday`
//                                     (bearer INGEST_UPLOAD_TOKEN; 404 when unset)
//
// Everything except /api/me and the sign-in routes needs a session.

import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { TLSSocket } from 'node:tls';
import { AuthError, providersFromEnv, randomState, sessionSecret, signSession, verifySession, type ProviderId, type User } from './auth.ts';import { csvToRows, CsvImportError, MAX_ROWS, rowsToCsv, sanitizeRow } from './tracker-model.ts';
import { createTrackerStore, StorageLimitError } from './tracker-store.ts';
import { loadCompanies } from '../ingest/sources/ats/common.ts';
import { readUpload, UploadError, validateUpload, writeUpload } from '../ingest/sources/ats/workday-upload.ts';

export interface ApiOptions {
  env: Record<string, string | undefined>;
  dataDir: string;
  fetch?: typeof fetch;
  now?: () => number;
  log?: (...args: unknown[]) => void;
  /** Called after a Workday upload is saved, so the site can refresh right away. */
  onWorkdayUpload?: () => void;
}

/** Resolves true if it handled the request, false to pass it on. */
export type ApiHandler = (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;

const SESSION_COOKIE = 'session';
const STATE_COOKIE = 'oauth_state';
const SESSION_MS = 30 * 86_400_000;
/** Request bodies: one row is tiny; an upload may carry extra columns we drop. */
const MAX_ROW_BODY = 16 * 1024;
const MAX_UPLOAD_BODY = 1024 * 1024;
const MAX_INGEST_BODY = 4 * 1024 * 1024;

/** Constant-time comparison of a presented token with the configured one. */
function tokenMatches(presented: string, expected: string): boolean {
  const a = createHash('sha256').update(presented).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}
/** Per account. Generous for a person clicking around; useless for scripted abuse. */
const RATE_LIMITS = { write: { max: 120, windowMs: 60_000 }, upload: { max: 20, windowMs: 60 * 60_000 } } as const;

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function cookies(req: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    try {
      out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      // malformed escape in someone else's cookie: ignore it
    }
  }
  return out;
}

function cookie(name: string, value: string, opts: { maxAge: number; secure: boolean; path?: string }): string {
  return [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${opts.path ?? '/'}`,
    `Max-Age=${Math.floor(opts.maxAge / 1000)}`,
    'HttpOnly',
    'SameSite=Lax',
    ...(opts.secure ? ['Secure'] : []),
  ].join('; ');
}

/** The site's public origin: PUBLIC_URL, else from the request (proxy headers first). */
function originOf(req: IncomingMessage, env: ApiOptions['env']): string {
  if (env.PUBLIC_URL) return env.PUBLIC_URL.replace(/\/+$/, '');
  const first = (h: string | string[] | undefined) => (Array.isArray(h) ? h[0] : h)?.split(',')[0]?.trim();
  const proto = first(req.headers['x-forwarded-proto']) || ((req.socket as TLSSocket).encrypted ? 'https' : 'http');
  return `${proto}://${first(req.headers['x-forwarded-host']) || req.headers.host}`;
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

/** Sliding-window counter per key, in memory. */
function createRateLimiter(now: () => number) {
  const hits = new Map<string, number[]>();
  return (key: string, { max, windowMs }: { max: number; windowMs: number }) => {
    const t = now();
    if (hits.size > 10_000) for (const [k, v] of hits) if (t - (v.at(-1) ?? 0) > 3_600_000) hits.delete(k);
    const recent = (hits.get(key) ?? []).filter((x) => t - x < windowMs);
    if (recent.length >= max) throw new HttpError(429, 'Too many changes too quickly. Wait a minute and try again.');
    recent.push(t);
    hits.set(key, recent);
  };
}

function redirect(res: ServerResponse, location: string, setCookies: string[] = []) {
  res.writeHead(302, { location, 'set-cookie': setCookies });
  res.end();
}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  if (Number(req.headers['content-length']) > limit) throw new HttpError(413, `Too large (${Math.round(limit / 1024)} KB max).`);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HttpError(413, `Too large (${Math.round(limit / 1024)} KB max).`);
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

/** A CSV is text: refuse binaries (images, archives, executables) before parsing anything. */
function csvText(buf: Buffer): string {
  if (buf.includes(0)) throw new HttpError(400, "That doesn't look like a CSV file.");
  const text = new TextDecoder('utf-8', { fatal: false }).decode(buf);
  const replaced = text.length ? (text.match(/\ufffd/g)?.length ?? 0) / text.length : 0;
  if (replaced > 0.01) throw new HttpError(400, "That doesn't look like a CSV file (save it as CSV UTF-8).");
  return text;
}

const today = (now: number) => new Date(now).toISOString().slice(0, 10);

export function createApi(opts: ApiOptions): ApiHandler {
  const { env } = opts;
  const providers = providersFromEnv(env);
  const secret = sessionSecret(env, opts.dataDir);
  const storageMb = Number(env.TRACKER_STORAGE_MB);
  const store = createTrackerStore(join(opts.dataDir, 'tracker'), {
    totalLimitBytes: storageMb > 0 ? storageMb * 1024 * 1024 : undefined,
  });
  const fetchImpl = opts.fetch ?? globalThis.fetch;
  const now = opts.now ?? Date.now;
  const log = opts.log ?? console.log;
  const rateLimit = createRateLimiter(now);

  function requireUser(req: IncomingMessage): User {
    const user = verifySession(cookies(req)[SESSION_COOKIE], secret, now());
    if (!user) throw new HttpError(401, 'Sign in to use the tracker.');
    return user;
  }

  /** Cross-site requests never carry the SameSite=Lax cookie; also refuse a foreign Origin outright. */
  function requireSameOrigin(req: IncomingMessage) {
    const origin = req.headers.origin;
    if (origin && origin !== originOf(req, env)) throw new HttpError(403, 'Cross-origin request refused.');
  }

  async function auth(req: IncomingMessage, res: ServerResponse, url: URL) {
    const origin = originOf(req, env);
    const secure = origin.startsWith('https:');
    const parts = url.pathname.split('/').filter(Boolean); // ['auth', provider, 'callback'?]

    if (parts[1] === 'logout' && parts.length === 2) {
      if (req.method !== 'POST') throw new HttpError(405, 'Use POST.');
      requireSameOrigin(req);
      res.writeHead(204, { 'set-cookie': cookie(SESSION_COOKIE, '', { maxAge: 0, secure }) }).end();
      return;
    }

    const provider = providers.get(parts[1] as ProviderId);
    if (!provider || parts.length > 3 || (parts[2] && parts[2] !== 'callback') || req.method !== 'GET') {
      throw new HttpError(404, provider ? 'Not found.' : `Sign-in with "${parts[1]}" isn't set up on this server.`);
    }
    const redirectUri = `${origin}/auth/${provider.id}/callback`;

    if (!parts[2]) {
      const state = randomState();
      redirect(res, provider.authorizeUrl(redirectUri, state), [
        cookie(STATE_COOKIE, `${provider.id}.${state}`, { maxAge: 10 * 60_000, secure, path: '/auth' }),
      ]);
      return;
    }

    const clearState = cookie(STATE_COOKIE, '', { maxAge: 0, secure, path: '/auth' });
    const fail = (reason: string) => redirect(res, `/?signin=${reason}#tracker`, [clearState]);
    if (url.searchParams.get('error')) return fail('cancelled');
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    if (!code || !state || cookies(req)[STATE_COOKIE] !== `${provider.id}.${state}`) return fail('expired');
    try {
      const user = await provider.signIn(code, redirectUri, fetchImpl);
      const token = signSession(user, secret, now() + SESSION_MS);
      redirect(res, '/#tracker', [clearState, cookie(SESSION_COOKIE, token, { maxAge: SESSION_MS, secure })]);
    } catch (e) {
      log(`[auth] ${provider.id} sign-in failed:`, e instanceof AuthError ? e.message : e);
      fail('failed');
    }
  }

  async function api(req: IncomingMessage, res: ServerResponse, url: URL) {
    const path = url.pathname;
    const method = req.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD') requireSameOrigin(req);

    if (path === '/api/me' && method === 'GET') {
      const user = verifySession(cookies(req)[SESSION_COOKIE], secret, now());
      return send(res, 200, { user, providers: [...providers.values()].map((p) => ({ id: p.id, label: p.label })) });
    }

    // Workday results pushed by `npm run push:workday`. Off (404) unless a token is configured.
    if (path === '/api/ingest/workday' && (method === 'PUT' || method === 'GET')) {
      const expected = env.INGEST_UPLOAD_TOKEN;
      if (!expected || expected.length < 32) throw new HttpError(404, 'Not found.');
      const presented = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
      if (!tokenMatches(presented, expected)) throw new HttpError(401, 'Bad upload token.');
      // GET: what the server last received. The push checks this before asking
      // Workday anything: the server is up, the token works, and whether a fetch is due.
      if (method === 'GET') {
        rateLimit('ingest:workday:check', { max: 30, windowMs: 3_600_000 });
        const saved = readUpload(opts.dataDir);
        return send(res, 200, { upload: saved && { fetchedAt: saved.fetchedAt, uploadedAt: saved.uploadedAt, listings: saved.listings.length } });
      }
      rateLimit('ingest:workday', { max: 12, windowMs: 3_600_000 });
      let body: unknown;
      try {
        body = JSON.parse((await readBody(req, MAX_INGEST_BODY)).toString('utf8'));
      } catch (e) {
        if (e instanceof HttpError) throw e;
        throw new HttpError(400, 'Expected JSON.');
      }
      let checked;
      try {
        checked = validateUpload(body, loadCompanies(), new Date(now()));
      } catch (e) {
        if (e instanceof UploadError) throw new HttpError(400, e.message);
        throw e;
      }
      const { dropped, ...upload } = checked;
      await writeUpload(opts.dataDir, { ...upload, uploadedAt: new Date(now()).toISOString() });
      log(`[ingest] Workday upload saved: ${upload.listings.length} listing(s), ${dropped} dropped`);
      opts.onWorkdayUpload?.();
      return send(res, 200, { saved: upload.listings.length, dropped, preserved: upload.preservePrefixes.length });
    }

    if (path === '/api/tracker' && method === 'GET') {
      return send(res, 200, { rows: await store.read(requireUser(req).id) });
    }

    if (path === '/api/tracker' && method === 'DELETE') {
      await store.remove(requireUser(req).id);
      res.writeHead(204).end();
      return;
    }

    if (path === '/api/tracker.csv' && method === 'GET') {
      const rows = await store.read(requireUser(req).id);
      res.writeHead(200, {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="internship-applications-${today(now())}.csv"`,
      });
      res.end(rowsToCsv(rows));
      return;
    }

    // Uploads are parsed into validated rows; only rows are stored, never the uploaded bytes.
    if (path === '/api/tracker.csv' && method === 'PUT') {
      const user = requireUser(req);
      rateLimit(`upload:${user.id}`, RATE_LIMITS.upload);
      let parsed;
      try {
        parsed = csvToRows(csvText(await readBody(req, MAX_UPLOAD_BODY)));
      } catch (e) {
        if (e instanceof CsvImportError) throw new HttpError(400, e.message);
        throw e;
      }
      await store.update(user.id, () => ({ rows: parsed.rows, result: null }));
      return send(res, 200, parsed);
    }

    const rowMatch = path.match(/^\/api\/tracker\/rows\/([^/]+)$/);
    if (rowMatch && (method === 'PUT' || method === 'DELETE')) {
      const user = requireUser(req);
      rateLimit(`write:${user.id}`, RATE_LIMITS.write);
      let id: string;
      try {
        id = decodeURIComponent(rowMatch[1]!);
      } catch {
        throw new HttpError(400, 'Bad row id.');
      }
      if (method === 'DELETE') {
        await store.update(user.id, (rows) => ({ rows: rows.filter((r) => r.id !== id), result: null }));
        res.writeHead(204).end();
        return;
      }
      let body: unknown;
      try {
        body = JSON.parse((await readBody(req, MAX_ROW_BODY)).toString('utf8'));
      } catch (e) {
        if (e instanceof HttpError) throw e;
        throw new HttpError(400, 'Expected a JSON row.');
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Expected a JSON row.');
      const row = sanitizeRow({ ...(body as Record<string, unknown>), id });
      if (!row || row.id !== id) throw new HttpError(400, 'A row needs a company or role, and a valid id.');
      row.updated ||= today(now());
      const saved = await store.update(user.id, (rows) => {
        const i = rows.findIndex((r) => r.id === id);
        if (i === -1 && rows.length >= MAX_ROWS) throw new HttpError(400, `The tracker holds at most ${MAX_ROWS} rows.`);
        return { rows: i === -1 ? [row, ...rows] : rows.map((r, j) => (j === i ? row : r)), result: row };
      });
      return send(res, 200, { row: saved });
    }

    throw new HttpError(404, 'Not found.');
  }

  return async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const isAuth = url.pathname.startsWith('/auth/');
    if (!isAuth && !url.pathname.startsWith('/api/')) return false;
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-content-type-options', 'nosniff'); // the CSV download must never be sniffed as HTML
    try {
      await (isAuth ? auth(req, res, url) : api(req, res, url));
    } catch (e) {
      if (res.headersSent) {
        res.end();
      } else if (e instanceof HttpError) {
        send(res, e.status, { error: e.message });
      } else if (e instanceof StorageLimitError) {
        send(res, 413, { error: e.message });
      } else {
        log('[api] request failed', url.pathname, e);
        send(res, 500, { error: 'Something went wrong on the server.' });
      }
    }
    return true;
  };
}
