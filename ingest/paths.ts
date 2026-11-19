import { resolve } from 'node:path';

export const ROOT = resolve(import.meta.dirname, '..');

type Env = Record<string, string | undefined>;

/**
 * Where state.json and listings.json live: DATA_DIR if set, else the Railway
 * volume if one is attached, else ./data.
 */
export function dataDir(env: Env = process.env): string {
  return resolve(ROOT, env.DATA_DIR || env.RAILWAY_VOLUME_MOUNT_PATH || 'data');
}

export const statePath = (env: Env = process.env) => resolve(ROOT, env.STATE_PATH || resolve(dataDir(env), 'state.json'));
export const feedPath = (env: Env = process.env) => resolve(ROOT, env.FEED_PATH || resolve(dataDir(env), 'listings.json'));
