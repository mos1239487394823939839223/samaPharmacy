import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DATA_GENERATION, freshStartOnce } from './fresh-start';

let dir: string;
const at = new Date(2026, 11, 26, 23, 5, 9);

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'fresh-start-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('freshStartOnce', () => {
  it('moves the old database, its sidecars and backups aside — nothing deleted', () => {
    writeFileSync(path.join(dir, 'pharmacy.db'), 'old');
    writeFileSync(path.join(dir, 'pharmacy.db-wal'), 'wal');
    mkdirSync(path.join(dir, 'backups'));
    writeFileSync(path.join(dir, 'backups', 'b1.db'), 'b');
    writeFileSync(path.join(dir, 'display.json'), '{"zoomFactor":1.2}');

    const moved = freshStartOnce(dir, at);
    expect(moved).toBe(path.join(dir, 'old-data', '2026-12-26T23-05-09'));
    expect(readFileSync(path.join(moved!, 'pharmacy.db'), 'utf8')).toBe('old');
    expect(existsSync(path.join(moved!, 'pharmacy.db-wal'))).toBe(true);
    expect(existsSync(path.join(moved!, 'backups', 'b1.db'))).toBe(true);
    expect(existsSync(path.join(dir, 'pharmacy.db'))).toBe(false);
    // Per-machine preferences are not pharmacy data: they stay.
    expect(existsSync(path.join(dir, 'display.json'))).toBe(true);
  });

  it('runs once: a later start (or a later update) keeps the new data', () => {
    writeFileSync(path.join(dir, 'pharmacy.db'), 'old');
    freshStartOnce(dir, at);
    writeFileSync(path.join(dir, 'pharmacy.db'), 'new');
    expect(freshStartOnce(dir, new Date(2027, 0, 1))).toBeNull();
    expect(readFileSync(path.join(dir, 'pharmacy.db'), 'utf8')).toBe('new');
  });

  it('a first install with no data just records the generation', () => {
    expect(freshStartOnce(dir, at)).toBeNull();
    expect(JSON.parse(readFileSync(path.join(dir, 'data-generation.json'), 'utf8'))).toEqual({ generation: DATA_GENERATION });
    expect(existsSync(path.join(dir, 'old-data'))).toBe(false);
  });
});
