// Sign-in with Google or GitHub (OAuth authorization-code flow), and a signed
// session cookie. No user table: the account id is "<provider>-<provider's user
// id>", and the cookie carries the name and avatar to show.
//
// Only public profile scopes are requested (Google: openid profile; GitHub: none).

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type ProviderId = 'google' | 'github';

export interface User {
  /** "github-123", "google-1045..." */
  id: string;
  name: string;
  avatar?: string;
  provider: ProviderId;
}

export interface Provider {
  id: ProviderId;
  label: string;
  authorizeUrl(redirectUri: string, state: string): string;
  /** Exchange the callback's code for the user's profile. */
  signIn(code: string, redirectUri: string, fetchImpl: typeof fetch): Promise<User>;
}

type Env = Record<string, string | undefined>;

export class AuthError extends Error {}

async function json<T>(res: Response, what: string): Promise<T> {
  if (!res.ok) throw new AuthError(`${what} failed (HTTP ${res.status})`);
  return (await res.json()) as T;
}

function google(clientId: string, clientSecret: string): Provider {
  return {
    id: 'google',
    label: 'Google',
    authorizeUrl: (redirectUri, state) =>
      `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'openid profile',
        state,
        prompt: 'select_account',
      })}`,
    async signIn(code, redirectUri, fetchImpl) {
      const token = await json<{ access_token?: string }>(
        await fetchImpl('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code' }),
          signal: AbortSignal.timeout(10_000),
        }),
        'Google token exchange',
      );
      if (!token.access_token) throw new AuthError('Google returned no access token');
      const me = await json<{ sub?: string; name?: string; picture?: string }>(
        await fetchImpl('https://openidconnect.googleapis.com/v1/userinfo', {
          headers: { authorization: `Bearer ${token.access_token}` },
          signal: AbortSignal.timeout(10_000),
        }),
        'Google profile',
      );
      if (!me.sub) throw new AuthError('Google returned no user id');
      return { id: `google-${me.sub}`, name: me.name || 'Google user', avatar: me.picture, provider: 'google' };
    },
  };
}

function github(clientId: string, clientSecret: string): Provider {
  return {
    id: 'github',
    label: 'GitHub',
    authorizeUrl: (redirectUri, state) =>
      `https://github.com/login/oauth/authorize?${new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, state })}`,
    async signIn(code, redirectUri, fetchImpl) {
      const token = await json<{ access_token?: string; error_description?: string }>(
        await fetchImpl('https://github.com/login/oauth/access_token', {
          method: 'POST',
          headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri }),
          signal: AbortSignal.timeout(10_000),
        }),
        'GitHub token exchange',
      );
      if (!token.access_token) throw new AuthError(token.error_description || 'GitHub returned no access token');
      const me = await json<{ id?: number; login?: string; name?: string | null; avatar_url?: string }>(
        await fetchImpl('https://api.github.com/user', {
          headers: {
            authorization: `Bearer ${token.access_token}`,
            accept: 'application/vnd.github+json',
            'user-agent': 'swe-internship-tracker',
          },
          signal: AbortSignal.timeout(10_000),
        }),
        'GitHub profile',
      );
      if (!me.id) throw new AuthError('GitHub returned no user id');
      return { id: `github-${me.id}`, name: me.name || me.login || 'GitHub user', avatar: me.avatar_url, provider: 'github' };
    },
  };
}

/** Providers with both a client id and secret configured. */
export function providersFromEnv(env: Env): Map<ProviderId, Provider> {
  const out = new Map<ProviderId, Provider>();
  if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) out.set('google', google(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET));
  if (env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET) out.set('github', github(env.GITHUB_CLIENT_ID, env.GITHUB_CLIENT_SECRET));
  return out;
}

// ---------------------------------------------------------------- sessions

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');

export function signSession(user: User, secret: string, expiresAt: number): string {
  const body = b64(JSON.stringify({ ...user, exp: expiresAt }));
  return `${body}.${b64(createHmac('sha256', secret).update(body).digest())}`;
}

export function verifySession(token: string | undefined, secret: string, now = Date.now()): User | null {
  if (!token) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const want = createHmac('sha256', secret).update(body).digest();
  const got = Buffer.from(sig, 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString()) as User & { exp?: number };
    if (!p.exp || p.exp < now || typeof p.id !== 'string') return null;
    return { id: p.id, name: p.name, avatar: p.avatar, provider: p.provider };
  } catch {
    return null;
  }
}

/**
 * SESSION_SECRET if set; otherwise a random one generated once and kept in the
 * data dir, so sessions survive restarts without any setup.
 */
export function sessionSecret(env: Env, dataDir: string): string {
  if (env.SESSION_SECRET) return env.SESSION_SECRET;
  const file = join(dataDir, 'session-secret');
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  mkdirSync(dataDir, { recursive: true });
  const secret = randomBytes(32).toString('hex');
  writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}

export const randomState = () => randomBytes(16).toString('base64url');
