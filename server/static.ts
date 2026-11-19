// Static files from the Astro build, held in memory and pre-compressed.

import { readdir, readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, relative, sep } from 'node:path';
import { brotliCompressSync, constants as zlib, gzipSync } from 'node:zlib';
import { pickEncoding } from './feed.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
  '.webmanifest': 'application/manifest+json',
};
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt', '.xml', '.webmanifest']);

export interface Asset {
  type: string;
  identity: Buffer;
  br?: Buffer;
  gzip?: Buffer;
  etag: string;
  immutable: boolean;
}

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full)));
    else out.push(full);
  }
  return out;
}

/** The whole build is a few hundred KB, so it's loaded and compressed once at startup. */
export async function loadAssets(dist: string): Promise<Map<string, Asset>> {
  const assets = new Map<string, Asset>();
  let files: string[];
  try {
    files = await walk(dist);
  } catch {
    throw new Error(`No build found at ${dist}. Run \`npm run build\` first.`);
  }
  for (const file of files) {
    const urlPath = '/' + relative(dist, file).split(sep).join('/');
    if (urlPath.startsWith('/data/')) continue; // the feed is served live, never from the build
    const ext = extname(file).toLowerCase();
    const identity = await readFile(file);
    const compress = COMPRESSIBLE.has(ext) && identity.length > 1024;
    assets.set(urlPath, {
      type: TYPES[ext] ?? 'application/octet-stream',
      identity,
      br: compress ? brotliCompressSync(identity, { params: { [zlib.BROTLI_PARAM_QUALITY]: 11 } }) : undefined,
      gzip: compress ? gzipSync(identity, { level: 9 }) : undefined,
      etag: `"${identity.length.toString(36)}-${hash(identity)}"`,
      // Astro fingerprints everything under /_astro/, so those never change.
      immutable: urlPath.startsWith('/_astro/'),
    });
  }
  return assets;
}

function hash(buf: Buffer): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < buf.length; i++) h = Math.imul(h ^ buf[i]!, 0x01000193);
  return (h >>> 0).toString(36);
}

/** "/", "/about", "/about/" -> the matching .html file. Lookups are map keys, so no path traversal. */
export function findAsset(assets: Map<string, Asset>, pathname: string): Asset | undefined {
  let path: string;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    return undefined;
  }
  if (path.endsWith('/')) path += 'index.html';
  return assets.get(path) ?? assets.get(`${path}.html`) ?? assets.get(`${path}/index.html`);
}

export const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-frame-options': 'DENY',
};

export function sendAsset(req: IncomingMessage, res: ServerResponse, asset: Asset, status = 200) {
  const headers: Record<string, string | number> = {
    ...SECURITY_HEADERS,
    'content-type': asset.type,
    'cache-control': asset.immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    etag: asset.etag,
    vary: 'Accept-Encoding',
  };
  if (status === 200 && req.headers['if-none-match'] === asset.etag) {
    res.writeHead(304, headers).end();
    return;
  }
  const encoding = pickEncoding(req.headers['accept-encoding']);
  const body = (encoding !== 'identity' && asset[encoding]) || asset.identity;
  if (body !== asset.identity) headers['content-encoding'] = encoding;
  headers['content-length'] = body.length;
  res.writeHead(status, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}
