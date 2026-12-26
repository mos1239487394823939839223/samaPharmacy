/**
 * One-time fresh start of the pharmacy data.
 *
 * Version 1.1.1 starts with an empty database instead of the one the
 * previous version left behind. Nothing is deleted (rule 9): the old
 * database (with its -wal/-shm sidecars) and its backups are moved into
 * userData/old-data/<timestamp>/, where they can still be restored from.
 *
 * It runs once per machine: a marker file records the data generation, so
 * later updates of the same generation keep the data. Bump DATA_GENERATION
 * only to deliberately start every installation fresh again.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const DATA_GENERATION = 2;
const MARKER = 'data-generation.json';
const MOVED = ['pharmacy.db', 'pharmacy.db-wal', 'pharmacy.db-shm', 'backups'];

function currentGeneration(userData: string): number {
  try {
    const raw = JSON.parse(readFileSync(path.join(userData, MARKER), 'utf8')) as { generation?: unknown };
    return typeof raw.generation === 'number' ? raw.generation : 1;
  } catch {
    return 1; // no marker: data written by a version from before this mechanism
  }
}

function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

/**
 * Must run before the database is opened. Returns the folder the old data
 * was moved to, or null when there was nothing to do.
 */
export function freshStartOnce(userData: string, now = new Date()): string | null {
  if (currentGeneration(userData) >= DATA_GENERATION) return null;

  const present = MOVED.filter((name) => existsSync(path.join(userData, name)));
  let movedTo: string | null = null;
  if (present.length > 0) {
    movedTo = path.join(userData, 'old-data', stamp(now));
    mkdirSync(movedTo, { recursive: true });
    for (const name of present) renameSync(path.join(userData, name), path.join(movedTo, name));
  }
  // Written last: if a move fails the next start tries again rather than
  // opening a half-moved database as if it were new.
  mkdirSync(userData, { recursive: true });
  writeFileSync(path.join(userData, MARKER), JSON.stringify({ generation: DATA_GENERATION }));
  return movedTo;
}
