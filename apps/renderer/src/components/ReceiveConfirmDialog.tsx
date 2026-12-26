/**
 * Small in-app yes/no dialog for the receive-goods form (never
 * window.confirm — that one cannot be styled, read aloud in Arabic, or kept
 * keyboard-only). The «yes» button has focus, so Enter answers yes and Esc
 * answers no; Tab stays between the two buttons.
 */

import { useRef, type ReactNode } from 'react';
import '../styles/receive.css';

interface Props {
  title: string;
  children?: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  busy?: boolean;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ReceiveConfirmDialog({ title, children, confirmLabel, cancelLabel, busy, danger, onConfirm, onCancel }: Props) {
  const yesRef = useRef<HTMLButtonElement>(null);
  const noRef = useRef<HTMLButtonElement>(null);

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.code === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (!busy) onCancel();
    } else if (e.code === 'Enter' || e.code === 'NumpadEnter') {
      // On a focused button Enter clicks it natively; anywhere else it means «yes».
      if ((e.target as HTMLElement).tagName === 'BUTTON') return;
      e.preventDefault();
      if (!busy) onConfirm();
    } else if (e.code === 'Tab') {
      e.preventDefault();
      (document.activeElement === yesRef.current ? noRef.current : yesRef.current)?.focus();
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={title} onKeyDown={onKeyDown}>
      <div className="modal panel stack rcv-dialog">
        <h2 className="section-heading">{title}</h2>
        {children}
        <div className="rcv-dialog__actions">
          <button
            ref={yesRef}
            type="button"
            className={danger ? 'btn btn--danger' : 'btn btn--primary'}
            autoFocus
            disabled={busy}
            onClick={onConfirm}
          >
            <span>{confirmLabel}</span>
            <span className="btn__badge" dir="ltr">
              Enter
            </span>
          </button>
          <button ref={noRef} type="button" className="btn" disabled={busy} onClick={onCancel}>
            <span>{cancelLabel}</span>
            <span className="btn__badge btn__badge--muted" dir="ltr">
              Esc
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
