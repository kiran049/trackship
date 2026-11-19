// One CSV file per user under DATA_DIR/tracker/. Writes are atomic and
// serialized per user, so two tabs saving at once can't interleave.
//
// What's written is always re-serialized from validated rows (never the bytes
// someone uploaded), and storage is capped twice: per user (MAX_FILE_BYTES)
// and for all trackers together (totalLimitBytes), so the tracker can't be
// used as free file storage or fill the volume the listings also live on.

import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { csvToRows, rowsToCsv, type TrackerRow } from './tracker-model.ts';

const USER_ID = /^(google|github)-[\w-]{1,64}$/;

/** Per user. A real 1,000-application tracker is ~300 KB. */
export const MAX_FILE_BYTES = 512 * 1024;
/** All trackers together, unless TRACKER_STORAGE_MB says otherwise. */
export const DEFAULT_TOTAL_LIMIT_BYTES = 500 * 1024 * 1024;

export class StorageLimitError extends Error {}

export interface TrackerStore {
  read(userId: string): Promise<TrackerRow[]>;
  /** Read-modify-write under the user's lock; `fn` returns the new rows and a result. */
  update<T>(userId: string, fn: (rows: TrackerRow[]) => { rows: TrackerRow[]; result: T }): Promise<T>;
  /** Delete the user's file entirely. */
  remove(userId: string): Promise<void>;
}

export function createTrackerStore(dir: string, opts: { totalLimitBytes?: number } = {}): TrackerStore {
  const totalLimit = opts.totalLimitBytes ?? DEFAULT_TOTAL_LIMIT_BYTES;
  const locks = new Map<string, Promise<unknown>>();

  const file = (userId: string) => {
    if (!USER_ID.test(userId)) throw new Error(`bad user id: ${userId}`);
    return join(dir, `${userId}.csv`);
  };

  // Bytes used by all tracker files: measured once, then adjusted by each write's delta.
  let totalBytes = 0;
  let measured: Promise<void> | undefined;
  const measure = () =>
    (measured ??= (async () => {
      try {
        for (const name of await readdir(dir)) if (name.endsWith('.csv')) totalBytes += (await stat(join(dir, name))).size;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      }
    })());
  const sizeOf = (path: string) => stat(path).then((s) => s.size, () => 0);

  async function read(userId: string): Promise<TrackerRow[]> {
    try {
      return csvToRows(await readFile(file(userId), 'utf8')).rows;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw e;
    }
  }

  async function write(userId: string, rows: TrackerRow[]) {
    const path = file(userId);
    const csv = rowsToCsv(rows);
    const bytes = Buffer.byteLength(csv);
    if (bytes > MAX_FILE_BYTES) {
      throw new StorageLimitError(
        `Your tracker is full (${Math.round(MAX_FILE_BYTES / 1024)} KB max). Remove some rows or shorten long notes, then try again.`,
      );
    }
    await measure();
    const before = await sizeOf(path);
    if (bytes > before && totalBytes - before + bytes > totalLimit) {
      throw new StorageLimitError('Tracker storage on this server is full right now. Please contact support@trackship.tech.');
    }
    await mkdir(dir, { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    await writeFile(tmp, csv);
    await rename(tmp, path);
    totalBytes += bytes - before;
  }

  /** Run `task` after any pending work for this user, so writes never interleave. */
  function locked<T>(userId: string, task: () => Promise<T>): Promise<T> {
    const run = (locks.get(userId) ?? Promise.resolve()).catch(() => {}).then(task);
    locks.set(userId, run);
    void run.finally(() => locks.get(userId) === run && locks.delete(userId)).catch(() => {});
    return run;
  }

  const update = <T>(userId: string, fn: (rows: TrackerRow[]) => { rows: TrackerRow[]; result: T }) =>
    locked(userId, async () => {
      const { rows, result } = fn(await read(userId));
      await write(userId, rows);
      return result;
    });

  const remove = (userId: string) =>
    locked(userId, async () => {
      const path = file(userId);
      await measure();
      const before = await sizeOf(path);
      await rm(path, { force: true });
      totalBytes = Math.max(0, totalBytes - before);
    });

  return { read, update, remove };
}
