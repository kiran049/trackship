// One CSV file per user under DATA_DIR/tracker/. Writes are atomic and
// serialized per user, so two tabs saving at once can't interleave.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { csvToRows, rowsToCsv, type TrackerRow } from './tracker-model.ts';

const USER_ID = /^(google|github)-[\w-]{1,64}$/;

export interface TrackerStore {
  read(userId: string): Promise<TrackerRow[]>;
  /** Read-modify-write under the user's lock; `fn` returns the new rows and a result. */
  update<T>(userId: string, fn: (rows: TrackerRow[]) => { rows: TrackerRow[]; result: T }): Promise<T>;
}

export function createTrackerStore(dir: string): TrackerStore {
  const locks = new Map<string, Promise<unknown>>();

  const file = (userId: string) => {
    if (!USER_ID.test(userId)) throw new Error(`bad user id: ${userId}`);
    return join(dir, `${userId}.csv`);
  };

  async function read(userId: string): Promise<TrackerRow[]> {
    try {
      return csvToRows(await readFile(file(userId), 'utf8')).rows;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw e;
    }
  }

  async function write(userId: string, rows: TrackerRow[]) {
    await mkdir(dir, { recursive: true });
    const path = file(userId);
    const tmp = `${path}.${process.pid}.tmp`;
    await writeFile(tmp, rowsToCsv(rows));
    await rename(tmp, path);
  }

  function update<T>(userId: string, fn: (rows: TrackerRow[]) => { rows: TrackerRow[]; result: T }): Promise<T> {
    const run = (locks.get(userId) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const { rows, result } = fn(await read(userId));
      await write(userId, rows);
      return result;
    });
    locks.set(userId, run);
    void run.finally(() => locks.get(userId) === run && locks.delete(userId)).catch(() => {});
    return run;
  }

  return { read, update };
}
