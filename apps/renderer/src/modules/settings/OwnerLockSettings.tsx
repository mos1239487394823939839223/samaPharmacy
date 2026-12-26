/**
 * Settings → «وضع الموظف والرقم السري للمدير».
 *
 * Sets or changes the owner PIN (changing needs the current one) and turns
 * employee mode on or off (needs the PIN). Every check happens in the db
 * process; this card only sends what was typed and shows the outcome.
 */

import { useState } from 'react';
import { ownerPinSchema } from '@pharmacy/shared';
import { toAsciiDigits } from '@pharmacy/core';
import { ar } from '../../i18n/ar';
import { useEmployeeMode } from '../../lib/employeeMode';
import { useToast } from '../../components/Toast';
import { errorCode, errorText } from '../../lib/errors';
import { useBusy } from '../../lib/useBusy';
import '../../styles/employee.css';

const t = ar.employee;
const digitsOnly = (v: string) => toAsciiDigits(v).replace(/\D/g, '').slice(0, 8);

function pinError(err: unknown): string {
  switch (errorCode(err)) {
    case 'ownerPin.wrong':
      return t.pinWrong;
    case 'ownerPin.format':
      return t.pinFormatError;
    case 'ownerPin.notSet':
      return t.pinStatusNone;
    default:
      return errorText(err);
  }
}

export function OwnerLockSettings() {
  const { enabled, pinSet, applyStatus } = useEmployeeMode();
  const { showToast } = useToast();
  const { busy, run } = useBusy();
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function savePin() {
    const api = window.api;
    if (!api) return;
    setError(null);
    if (pinSet && !currentPin) return setError(t.currentPinRequired);
    if (!ownerPinSchema.safeParse(newPin).success) return setError(t.pinFormatError);
    if (newPin !== confirmPin) return setError(t.pinMismatch);
    try {
      const status = await api.ownerLock.setPin(newPin, pinSet ? currentPin : undefined);
      applyStatus(status);
      // Keep the new PIN as "current" so the mode switch below works right away.
      setCurrentPin(newPin);
      setNewPin('');
      setConfirmPin('');
      showToast(t.pinSaved);
    } catch (err) {
      setError(pinError(err));
    }
  }

  async function toggleMode() {
    const api = window.api;
    if (!api) return;
    setError(null);
    if (!currentPin) return setError(t.modeNeedsPin);
    try {
      const status = await api.ownerLock.setEmployeeMode(!enabled, currentPin);
      // The owner just proved the PIN — they stay in until they press «قفل».
      applyStatus(status, { unlocked: true });
      setCurrentPin('');
      showToast(status.employeeMode ? t.modeTurnedOn : t.modeTurnedOff);
    } catch (err) {
      setError(pinError(err));
    }
  }

  const pinField = (label: string, value: string, set: (v: string) => void, onEnter?: () => void) => (
    <label className="formfield">
      <span className="formfield__label">{label}</span>
      <input
        className="field emp-settings__pin"
        type="password"
        dir="ltr"
        inputMode="numeric"
        autoComplete="new-password"
        maxLength={8}
        value={value}
        onChange={(e) => {
          set(digitsOnly(e.target.value));
          setError(null);
        }}
        onKeyDown={(e) => {
          if (onEnter && (e.code === 'Enter' || e.code === 'NumpadEnter')) {
            e.preventDefault();
            onEnter();
          }
        }}
      />
    </label>
  );

  return (
    <fieldset className="fieldset">
      <legend>{t.settingsSection}</legend>
      <p className="hint">{t.settingsHint}</p>
      <p className={pinSet ? 'hint' : 'hint strong'}>{pinSet ? t.pinStatusSet : t.pinStatusNone}</p>
      {error && (
        <div className="alert alert--error" role="alert">
          {error}
        </div>
      )}

      {pinSet && <div className="grid2">{pinField(t.currentPin, currentPin, setCurrentPin)}</div>}
      <div className="grid2">
        {pinField(t.newPin, newPin, setNewPin)}
        {pinField(t.confirmPin, confirmPin, setConfirmPin, () => void run(savePin))}
      </div>
      <div className="btn-row">
        <button type="button" className="btn btn--sm" disabled={busy || !newPin} onClick={() => void run(savePin)}>
          {pinSet ? t.changePin : t.savePin}
        </button>
      </div>

      <div className="emp-settings__mode">
        <span>
          <span className="strong">{t.modeLabel}: </span>
          <span className={enabled ? 'emp-settings__mode-state--on' : undefined}>{enabled ? t.modeOn : t.modeOff}</span>
        </span>
        <button
          type="button"
          className={enabled ? 'btn btn--sm' : 'btn btn--sm btn--primary'}
          disabled={busy || !pinSet}
          title={pinSet ? t.modeNeedsPin : t.pinStatusNone}
          onClick={() => void run(toggleMode)}
        >
          {enabled ? t.turnOff : t.turnOn}
        </button>
      </div>
      <p className="hint">{pinSet ? `${t.modeNeedsPin} · ${t.shortcutHint}` : t.pinStatusNone}</p>
    </fieldset>
  );
}
