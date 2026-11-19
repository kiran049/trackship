import { useCallback, useEffect, useState } from 'preact/hooks';
import type { Listing } from '../../ingest/types.ts';
import type { TrackerRow } from '../../server/tracker-model.ts';

export interface Account {
  user: { id: string; name: string; avatar?: string; provider: string } | null;
  providers: { id: string; label: string }[];
}

export interface Tracker {
  /** null until /api/me answers. */
  account: Account | null;
  /** null when signed out or still loading. */
  rows: TrackerRow[] | null;
  error: string | null;
  clearError(): void;
  has(id: string): boolean;
  /** Add a listing (no-op if it's already tracked). */
  track(l: Listing): void;
  save(row: TrackerRow): void;
  remove(id: string): void;
  upload(file: File): Promise<string | null>;
  /** Erase the user's tracker file on the server. */
  deleteAll(): Promise<void>;
  signOut(): Promise<void>;
}

export const todayLocal = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD

export function rowFromListing(l: Listing): TrackerRow {
  const today = todayLocal();
  return {
    id: l.id,
    company: l.company,
    role: l.title,
    location: l.locations.join('; '),
    url: l.url,
    status: 'Waiting',
    round: null,
    applied: today,
    updated: today,
    notes: '',
  };
}

async function errorOf(res: Response): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  return body.error ?? `Request failed (HTTP ${res.status}).`;
}

/**
 * Account + tracker rows. Asking who's signed in never prompts; the page only
 * shows sign-in buttons on the Tracker tab. Edits are optimistic and rolled
 * back if the server refuses them.
 */
export function useTracker(): Tracker {
  const [account, setAccount] = useState<Account | null>(null);
  const [rows, setRows] = useState<TrackerRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/me')
      .then((r) => (r.ok ? (r.json() as Promise<Account>) : { user: null, providers: [] }))
      .catch(() => ({ user: null, providers: [] }))
      .then(setAccount);
  }, []);

  const reload = useCallback(() => {
    fetch('/api/tracker')
      .then(async (r) => (r.ok ? ((await r.json()) as { rows: TrackerRow[] }).rows : Promise.reject(new Error(await errorOf(r)))))
      .then(setRows)
      .catch((e: Error) => setError(e.message));
  }, []);

  const userId = account?.user?.id;
  useEffect(() => {
    setRows(null);
    if (userId) reload();
  }, [userId]);

  /** Apply `change` locally, then run `request`; if the server refuses, show why and reload its copy. */
  const mutate = useCallback((change: (rs: TrackerRow[]) => TrackerRow[], request: () => Promise<Response>) => {
    setRows((rs) => (rs ? change(rs) : rs));
    request()
      .then(async (r) => {
        if (r.status === 401) setAccount((a) => (a ? { ...a, user: null } : a));
        if (!r.ok) throw new Error(await errorOf(r));
      })
      .catch((e: Error) => {
        setError(e.message);
        reload();
      });
  }, []);

  const put = (row: TrackerRow) =>
    fetch(`/api/tracker/rows/${encodeURIComponent(row.id)}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(row),
    });

  const save = useCallback(
    (row: TrackerRow) => {
      const next = { ...row, updated: todayLocal() };
      mutate((rs) => rs.map((r) => (r.id === row.id ? next : r)), () => put(next));
    },
    [mutate],
  );

  const track = useCallback(
    (l: Listing) => {
      if (rows?.some((r) => r.id === l.id)) return;
      const row = rowFromListing(l);
      mutate((rs) => (rs.some((r) => r.id === row.id) ? rs : [row, ...rs]), () => put(row));
    },
    [rows, mutate],
  );

  const remove = useCallback(
    (id: string) => mutate((rs) => rs.filter((r) => r.id !== id), () => fetch(`/api/tracker/rows/${encodeURIComponent(id)}`, { method: 'DELETE' })),
    [mutate],
  );

  const upload = useCallback(async (file: File) => {
    const res = await fetch('/api/tracker.csv', { method: 'PUT', headers: { 'content-type': 'text/csv' }, body: await file.text() });
    if (!res.ok) {
      setError(await errorOf(res));
      return null;
    }
    const body = (await res.json()) as { rows: TrackerRow[]; skipped: number };
    setRows(body.rows);
    return `Imported ${body.rows.length} row${body.rows.length === 1 ? '' : 's'}${body.skipped ? ` (${body.skipped} empty skipped)` : ''}.`;
  }, []);

  const deleteAll = useCallback(async () => {
    const res = await fetch('/api/tracker', { method: 'DELETE' }).catch(() => null);
    if (res?.ok) setRows([]);
    else setError(res ? await errorOf(res) : "Couldn't reach the server.");
  }, []);

  const signOut = useCallback(async () => {
    await fetch('/auth/logout', { method: 'POST' }).catch(() => {});
    setAccount((a) => (a ? { ...a, user: null } : a));
  }, []);

  return {
    account,
    rows,
    error,
    clearError: () => setError(null),
    has: (id) => !!rows?.some((r) => r.id === id),
    track,
    save,
    remove,
    upload,
    deleteAll,
    signOut,
  };
}
