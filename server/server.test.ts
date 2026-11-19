import { mkdtemp, rm, writeFile, mkdir, utimes } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFeedHandler, pickEncoding } from './feed.ts';
import { findAsset, loadAssets } from './static.ts';

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'swe-tracker-test-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function serve(handler: Parameters<typeof createServer>[1]): Promise<{ url: string; server: Server }> {
  const server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

describe('pickEncoding', () => {
  it('prefers brotli, then gzip', () => {
    expect(pickEncoding('gzip, deflate, br')).toBe('br');
    expect(pickEncoding('gzip')).toBe('gzip');
    expect(pickEncoding(undefined)).toBe('identity');
  });
});

describe('feed handler', () => {
  it('answers 503 while there is no feed, then serves it with ETag and x-ingest', async () => {
    const feedPath = join(dir, 'listings.json');
    let refreshing = true;
    const handler = createFeedHandler({ feedPath, isRefreshing: () => refreshing });
    const { url, server } = await serve((req, res) => void handler(req, res));
    try {
      const warming = await fetch(url);
      expect(warming.status).toBe(503);
      expect(warming.headers.get('x-ingest')).toBe('running');
      expect(((await warming.json()) as { status: string }).status).toBe('warming');

      await writeFile(feedPath, JSON.stringify({ generatedAt: 'x', sources: [], listings: [] }));
      refreshing = false;
      const ok = await fetch(url);
      expect(ok.status).toBe(200);
      expect(ok.headers.get('x-ingest')).toBe('idle');
      expect(((await ok.json()) as { generatedAt: string }).generatedAt).toBe('x');
      const etag = ok.headers.get('etag')!;

      const notModified = await fetch(url, { headers: { 'if-none-match': etag } });
      expect(notModified.status).toBe(304);

      // A rewrite (new mtime) produces a new ETag.
      await writeFile(feedPath, JSON.stringify({ generatedAt: 'y', sources: [], listings: [] }));
      await utimes(feedPath, new Date(), new Date(Date.now() + 5000));
      const changed = await fetch(url, { headers: { 'if-none-match': etag } });
      expect(changed.status).toBe(200);
      expect(changed.headers.get('etag')).not.toBe(etag);

      const head = await fetch(url, { method: 'HEAD' });
      expect(head.status).toBe(200);
      expect(await head.text()).toBe('');
    } finally {
      server.close();
    }
  });

  it('sends brotli when asked', async () => {
    const feedPath = join(dir, 'br.json');
    await writeFile(feedPath, JSON.stringify({ hello: 'world'.repeat(500) }));
    const handler = createFeedHandler({ feedPath, isRefreshing: () => false });
    const { url, server } = await serve((req, res) => void handler(req, res));
    try {
      // Raw request so the client doesn't transparently decode.
      const { request } = await import('node:http');
      const body = await new Promise<{ enc: string | undefined; buf: Buffer }>((resolve, reject) => {
        request(url, { headers: { 'accept-encoding': 'br' } }, (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => resolve({ enc: res.headers['content-encoding'], buf: Buffer.concat(chunks) }));
        })
          .on('error', reject)
          .end();
      });
      expect(body.enc).toBe('br');
      expect(JSON.parse(brotliDecompressSync(body.buf).toString()).hello).toHaveLength(2500);
    } finally {
      server.close();
    }
  });
});

describe('static assets', () => {
  it('maps clean URLs to files and never escapes the build directory', async () => {
    const dist = join(dir, 'dist');
    await mkdir(join(dist, '_astro'), { recursive: true });
    await mkdir(join(dist, 'about'), { recursive: true });
    await mkdir(join(dist, 'data'), { recursive: true });
    await writeFile(join(dist, 'index.html'), '<h1>home</h1>');
    await writeFile(join(dist, 'about', 'index.html'), '<h1>about</h1>');
    await writeFile(join(dist, '_astro', 'app.abc123.js'), 'console.log(1)'.repeat(200));
    await writeFile(join(dist, 'data', 'listings.json'), '{}');
    const assets = await loadAssets(dist);

    expect(findAsset(assets, '/')?.identity.toString()).toBe('<h1>home</h1>');
    expect(findAsset(assets, '/about')?.identity.toString()).toBe('<h1>about</h1>');
    expect(findAsset(assets, '/about/')?.identity.toString()).toBe('<h1>about</h1>');
    expect(findAsset(assets, '/_astro/app.abc123.js')?.immutable).toBe(true);
    expect(findAsset(assets, '/_astro/app.abc123.js')?.br).toBeDefined();
    expect(findAsset(assets, '/index.html')?.immutable).toBe(false);
    expect(findAsset(assets, '/data/listings.json')).toBeUndefined(); // served live, not from the build
    expect(findAsset(assets, '/../package.json')).toBeUndefined();
    expect(findAsset(assets, '/%2e%2e/package.json')).toBeUndefined();
    expect(findAsset(assets, '/%E0%A4%A')).toBeUndefined(); // malformed escape
  });
});
