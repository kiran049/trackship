import { useEffect, useState } from 'preact/hooks';
import type { Feed } from '../../ingest/types.ts';

export type FeedState =
  | { kind: 'loading' }
  /** Server is up but the first ingest hasn't finished. */
  | { kind: 'warming'; message: string }
  | { kind: 'error'; message: string }
  /** `refreshing`: an ingest is running; the new feed is swapped in when it lands. */
  | { kind: 'ready'; feed: Feed; refreshing: boolean };

const WARMING_RETRY = 3_000;
const REFRESH_POLL = 5_000;
const IDLE_POLL = 5 * 60_000;

/**
 * Loads the feed and keeps it current. The server (dev and prod) marks
 * responses with `x-ingest: running` while a refresh is in progress; we poll
 * with cheap HEAD requests until it finishes, then fetch the new version.
 */
export function useFeed(url: string): FeedState {
  const [state, setState] = useState<FeedState>({ kind: 'loading' });

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let feed: Feed | undefined;
    let etag: string | null = null;

    const later = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(tick, ms);
    };

    async function load() {
      const res = await fetch(url);
      if (cancelled) return;
      if (res.status === 503) {
        const body = (await res.json().catch(() => ({}))) as { message?: string };
        if (!feed) setState({ kind: 'warming', message: body.message ?? 'Fetching listings…' });
        return later(WARMING_RETRY);
      }
      if (!res.ok) throw new Error(`Couldn't load listings (HTTP ${res.status}).`);
      const next = (await res.json()) as Feed;
      if (cancelled) return;
      feed = next;
      etag = res.headers.get('etag');
      const refreshing = res.headers.get('x-ingest') === 'running';
      setState({ kind: 'ready', feed, refreshing });
      later(refreshing ? REFRESH_POLL : IDLE_POLL);
    }

    async function tick() {
      try {
        if (!feed) return await load();
        if (document.visibilityState === 'hidden') return later(IDLE_POLL);
        const head = await fetch(url, { method: 'HEAD', cache: 'no-store' });
        if (cancelled) return;
        const refreshing = head.headers.get('x-ingest') === 'running';
        if (!refreshing && head.ok && head.headers.get('etag') !== etag) return await load();
        setState({ kind: 'ready', feed, refreshing });
        later(refreshing ? REFRESH_POLL : IDLE_POLL);
      } catch (e) {
        if (cancelled) return;
        // Keep showing what we have; only a first load failure is an error.
        if (feed) return later(IDLE_POLL);
        setState({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
      }
    }

    const onVisible = () => {
      if (document.visibilityState === 'visible' && feed) later(0);
    };
    document.addEventListener('visibilitychange', onVisible);
    void tick();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [url]);

  return state;
}
