/**
 * «دخول المدير» — the owner PIN prompt. Keyboard only: digits (top row or
 * Numpad, read from event.code so an Arabic layout doesn't matter), Backspace,
 * Enter submits, Esc cancels.
 *
 * Keys are taken on `window` in the capture phase, ahead of every page's
 * document-level shortcuts and the barcode scanner, so nothing behind the
 * dialog reacts while it is open.
 */

import { useEffect, useRef, useState, type SVGProps } from 'react';
import { ar } from '../i18n/ar';
import '../styles/employee.css';

const t = ar.employee;
const MAX_LEN = 8;
const MIN_LEN = 4;
/** After this many wrong PINs in a row, wait COOLDOWN_S before trying again. */
const MAX_ATTEMPTS = 5;
const COOLDOWN_S = 30;

/** 'Digit7' / 'Numpad7' → '7'. */
export function digitOf(code: string): string | null {
  const m = /^(?:Digit|Numpad)(\d)$/.exec(code);
  return m ? m[1]! : null;
}

export function OwnerPinDialog({ onSubmit, onClose }: { onSubmit: (pin: string) => Promise<boolean>; onClose: () => void }) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failures, setFailures] = useState(0);
  const [waitUntil, setWaitUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const inputRef = useRef<HTMLInputElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);

  const waiting = waitUntil > now;
  const secondsLeft = Math.ceil((waitUntil - now) / 1000);

  // Tick the cool-down countdown.
  useEffect(() => {
    if (!waiting) return;
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [waiting]);

  // Focus the PIN box; give focus back to where it was when the dialog closes.
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    inputRef.current?.focus();
    return () => previous?.focus?.();
  }, []);

  const state = useRef({ pin, busy, waiting });
  state.current = { pin, busy, waiting };

  async function submit() {
    const { pin: value, busy: isBusy, waiting: isWaiting } = state.current;
    if (isBusy || isWaiting || value.length < MIN_LEN) return;
    setBusy(true);
    try {
      const ok = await onSubmit(value);
      if (ok) return;
      const n = failures + 1;
      setFailures(n);
      setPin('');
      if (n >= MAX_ATTEMPTS) {
        setFailures(0);
        setWaitUntil(Date.now() + COOLDOWN_S * 1000);
        setNow(Date.now());
        setError(null);
      } else {
        setError(t.pinWrong);
      }
    } catch {
      setError(t.failed);
    } finally {
      setBusy(false);
      inputRef.current?.focus();
    }
  }

  const submitRef = useRef(submit);
  submitRef.current = submit;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      // Nothing behind the dialog sees a key while it is open.
      e.stopPropagation();
      if (e.isComposing) return;
      if (e.code === 'Tab') {
        // Move between the box and the buttons, never out to the page behind.
        const focusable = [...(cardRef.current?.querySelectorAll<HTMLElement>('input:not(:disabled), button:not(:disabled)') ?? [])];
        if (focusable.length === 0) return;
        e.preventDefault();
        const i = focusable.indexOf(document.activeElement as HTMLElement);
        const next = e.shiftKey ? (i <= 0 ? focusable.length - 1 : i - 1) : (i + 1) % focusable.length;
        focusable[next]!.focus();
        return;
      }
      if (e.code === 'Escape') {
        e.preventDefault();
        closeRef.current();
        return;
      }
      if (e.code === 'Enter' || e.code === 'NumpadEnter') {
        e.preventDefault();
        void submitRef.current();
        return;
      }
      if (e.ctrlKey || e.altKey || e.metaKey) {
        e.preventDefault();
        return;
      }
      if (e.code === 'Backspace') {
        e.preventDefault();
        setPin((p) => p.slice(0, -1));
        setError(null);
        return;
      }
      const d = digitOf(e.code);
      e.preventDefault();
      if (d && !state.current.waiting) {
        setPin((p) => (p.length < MAX_LEN ? p + d : p));
        setError(null);
      }
    }
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  return (
    <div className="modal-backdrop emp-pin" role="dialog" aria-modal="true" aria-labelledby="emp-pin-title">
      <div className="modal panel stack emp-pin__card" ref={cardRef}>
        <span className="emp-pin__icon" aria-hidden="true">
          <LockIcon />
        </span>
        <h2 id="emp-pin-title" className="emp-pin__title">
          {t.pinDialogTitle}
        </h2>
        <p className="emp-pin__hint">{t.pinDialogHint}</p>
        <label className="formfield">
          <span className="formfield__label">{t.pinLabel}</span>
          <input
            ref={inputRef}
            className="field emp-pin__input"
            type="password"
            dir="ltr"
            inputMode="numeric"
            autoComplete="off"
            readOnly
            value={pin}
            disabled={waiting}
            aria-invalid={Boolean(error)}
          />
        </label>
        {waiting ? (
          <div className="alert alert--error" role="alert">
            {t.pinTooMany.replace('{s}', String(secondsLeft))}
          </div>
        ) : (
          error && (
            <div className="alert alert--error" role="alert">
              {error}
            </div>
          )
        )}
        <div className="btn-row emp-pin__actions">
          <button
            type="button"
            className="btn btn--primary"
            disabled={busy || waiting || pin.length < MIN_LEN}
            onClick={() => void submit()}
          >
            {t.pinEnter}
          </button>
          <button type="button" className="btn" onClick={onClose}>
            {t.pinCancel}
          </button>
        </div>
      </div>
    </div>
  );
}

type IconProps = SVGProps<SVGSVGElement>;

/** Same 24-viewbox/stroke contract as components/icons.tsx. */
export function LockIcon({ className, ...rest }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" className={className ? `icon ${className}` : 'icon'} aria-hidden="true" {...rest}>
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </svg>
  );
}

export function UnlockIcon({ className, ...rest }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" className={className ? `icon ${className}` : 'icon'} aria-hidden="true" {...rest}>
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 7.5-2" />
    </svg>
  );
}
