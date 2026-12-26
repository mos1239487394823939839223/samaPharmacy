/**
 * Employee mode — a simple lock for a till run by staff who are new to
 * computers.
 *
 * When the owner turns it on (Settings), the app starts LOCKED: only the
 * daily-work screens are reachable and the home page is the big-tile
 * EmployeeHome. The owner PIN unlocks everything until «قفل» or a restart.
 *
 * The locked/unlocked state lives in memory only, so every restart is locked.
 * The PIN is checked in the db process (window.api.ownerLock.verify); the
 * renderer never sees its hash.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { OwnerLockStatus } from '@pharmacy/shared';
import type { ScreenId } from './navigation';
import { OwnerPinDialog } from '../components/OwnerPinDialog';
import { useToast } from '../components/Toast';
import { ar } from '../i18n/ar';

/** What a locked till can open. `dashboard` shows EmployeeHome while locked. */
export const EMPLOYEE_SCREENS: ReadonlySet<ScreenId> = new Set<ScreenId>([
  'dashboard',
  'sales.invoices',
  'sales.returnByInvoice',
  'sales.returnGeneral',
  'sales.shiftHandover',
  'purchases.invoices',
  'purchases.orders',
  'items.shortages',
  'items.list',
  'items.edit',
  'customers.list',
  'suppliers.list',
]);

/** Ctrl+Shift+L — owner login while locked, lock again while unlocked. */
export const OWNER_LOCK_SHORTCUT = { code: 'KeyL', ctrl: true, shift: true } as const;

interface EmployeeModeValue {
  /** Employee mode is switched on in Settings. */
  enabled: boolean;
  /** An owner PIN exists. */
  pinSet: boolean;
  /** Enabled and the owner has not unlocked this session. */
  locked: boolean;
  /** Check the PIN in the db process; unlocks on success. */
  unlock(pin: string): Promise<boolean>;
  /** Lock again (callers close blocked pages first — see App). */
  lock(): void;
  isAllowed(screen: ScreenId): boolean;
  /** Open the owner PIN dialog. */
  requestUnlock(): void;
  /** Take a fresh status from Settings. `unlocked` keeps the owner in (they just typed the PIN). */
  applyStatus(status: OwnerLockStatus, opts?: { unlocked?: boolean }): void;
}

const EmployeeModeContext = createContext<EmployeeModeValue>({
  enabled: false,
  pinSet: false,
  locked: false,
  unlock: async () => false,
  lock: () => undefined,
  isAllowed: () => true,
  requestUnlock: () => undefined,
  applyStatus: () => undefined,
});

export function useEmployeeMode(): EmployeeModeValue {
  return useContext(EmployeeModeContext);
}

export function EmployeeModeProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<OwnerLockStatus | null>(null);
  const [unlocked, setUnlocked] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const { showToast } = useToast();

  useEffect(() => {
    const api = window.api;
    if (!api?.ownerLock) {
      setStatus({ pinSet: false, employeeMode: false });
      return;
    }
    api.ownerLock
      .status()
      .then(setStatus)
      // The database is unreachable — every screen fails anyway; don't add a lock on top.
      .catch(() => setStatus({ pinSet: false, employeeMode: false }));
  }, []);

  const enabled = Boolean(status?.employeeMode);
  const locked = enabled && !unlocked;

  const unlock = useCallback(async (pin: string) => {
    const ok = (await window.api?.ownerLock.verify(pin)) ?? false;
    if (ok) setUnlocked(true);
    return ok;
  }, []);

  const lock = useCallback(() => {
    setUnlocked(false);
    setDialogOpen(false);
  }, []);

  const isAllowed = useCallback((screen: ScreenId) => !locked || EMPLOYEE_SCREENS.has(screen), [locked]);

  const applyStatus = useCallback((next: OwnerLockStatus, opts: { unlocked?: boolean } = {}) => {
    setStatus(next);
    if (opts.unlocked) setUnlocked(true);
  }, []);

  const value = useMemo<EmployeeModeValue>(
    () => ({
      enabled,
      pinSet: Boolean(status?.pinSet),
      locked,
      unlock,
      lock,
      isAllowed,
      requestUnlock: () => setDialogOpen(true),
      applyStatus,
    }),
    [enabled, status?.pinSet, locked, unlock, lock, isAllowed, applyStatus]
  );

  // Wait for the status before showing anything, so a locked till never
  // flashes the owner's screens at start-up.
  if (!status) return null;

  return (
    <EmployeeModeContext.Provider value={value}>
      {children}
      {dialogOpen && locked && (
        <OwnerPinDialog
          onSubmit={async (pin) => {
            const ok = await unlock(pin);
            if (ok) {
              setDialogOpen(false);
              showToast(ar.employee.unlocked);
            }
            return ok;
          }}
          onClose={() => setDialogOpen(false)}
        />
      )}
    </EmployeeModeContext.Provider>
  );
}
