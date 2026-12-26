import { describe, it, expect, beforeEach } from 'vitest';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { Db } from '../connection';
import { migrate } from '../migrate';
import { getOwnerLockStatus, getSettings, setEmployeeMode, setOwnerPin, verifyOwnerPin } from './settings';

let db: Db;

beforeEach(() => {
  db = new Database(':memory:') as Db;
  db.pragma('foreign_keys = ON');
  migrate(db, join(__dirname, '../../migrations'));
});

const allSettingValues = () => (db.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>);

describe('owner PIN', () => {
  it('starts with no PIN and employee mode off; nothing verifies', () => {
    expect(getOwnerLockStatus(db)).toEqual({ pinSet: false, employeeMode: false });
    expect(verifyOwnerPin(db, '1234')).toBe(false);
  });

  it('stores only a salted hash, never the plaintext', () => {
    setOwnerPin(db, '4826');
    const rows = allSettingValues();
    const stored = rows.find((r) => r.key === 'security.ownerPinHash')!.value;
    expect(stored).toMatch(/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
    expect(rows.some((r) => r.value.includes('4826'))).toBe(false);
    // Same PIN again → different salt → different stored value.
    setOwnerPin(db, '4826', '4826');
    const again = allSettingValues().find((r) => r.key === 'security.ownerPinHash')!.value;
    expect(again).not.toBe(stored);
    // The hash is not part of the settings the renderer reads.
    expect(JSON.stringify(getSettings(db))).not.toContain('scrypt');
  });

  it('verifies the right PIN and rejects wrong or malformed ones', () => {
    setOwnerPin(db, '123456');
    expect(verifyOwnerPin(db, '123456')).toBe(true);
    expect(verifyOwnerPin(db, '123457')).toBe(false);
    expect(verifyOwnerPin(db, '12345')).toBe(false);
    expect(verifyOwnerPin(db, '')).toBe(false);
    expect(verifyOwnerPin(db, 'abcd')).toBe(false);
  });

  it('accepts only 4 to 8 digits', () => {
    expect(() => setOwnerPin(db, '123')).toThrow(expect.objectContaining({ code: 'ownerPin.format' }));
    expect(() => setOwnerPin(db, '123456789')).toThrow(expect.objectContaining({ code: 'ownerPin.format' }));
    expect(() => setOwnerPin(db, '12a4')).toThrow(expect.objectContaining({ code: 'ownerPin.format' }));
    expect(getOwnerLockStatus(db).pinSet).toBe(false);
    setOwnerPin(db, '12345678');
    expect(getOwnerLockStatus(db).pinSet).toBe(true);
  });

  it('changing the PIN requires the current one', () => {
    setOwnerPin(db, '1111');
    expect(() => setOwnerPin(db, '2222')).toThrow(expect.objectContaining({ code: 'ownerPin.wrong' }));
    expect(() => setOwnerPin(db, '2222', '9999')).toThrow(expect.objectContaining({ code: 'ownerPin.wrong' }));
    expect(verifyOwnerPin(db, '1111')).toBe(true);
    setOwnerPin(db, '2222', '1111');
    expect(verifyOwnerPin(db, '2222')).toBe(true);
    expect(verifyOwnerPin(db, '1111')).toBe(false);
  });

  it('employee mode needs a PIN to exist and the right PIN to switch', () => {
    expect(() => setEmployeeMode(db, true, '1234')).toThrow(expect.objectContaining({ code: 'ownerPin.notSet' }));
    setOwnerPin(db, '1234');
    expect(() => setEmployeeMode(db, true, '0000')).toThrow(expect.objectContaining({ code: 'ownerPin.wrong' }));
    expect(getOwnerLockStatus(db).employeeMode).toBe(false);
    expect(setEmployeeMode(db, true, '1234')).toEqual({ pinSet: true, employeeMode: true });
    expect(() => setEmployeeMode(db, false, '0000')).toThrow(expect.objectContaining({ code: 'ownerPin.wrong' }));
    expect(setEmployeeMode(db, false, '1234')).toEqual({ pinSet: true, employeeMode: false });
  });
});
