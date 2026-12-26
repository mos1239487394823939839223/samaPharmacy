/**
 * «مورد جديد» — add a supplier without leaving the purchase invoice: name
 * (required) and phone (optional). Everything else stays on the suppliers
 * screen. Enter saves, Esc closes.
 */

import { useState } from 'react';
import type { SupplierRow } from '@pharmacy/shared';
import { toAsciiDigits } from '@pharmacy/core';
import { ar } from '../i18n/ar';
import { errorText } from '../lib/errors';
import { useBusy } from '../lib/useBusy';
import '../styles/receive.css';

const t = ar.receive.quickSupplier;

interface Props {
  initialName?: string;
  onCreated: (supplier: SupplierRow) => void;
  onClose: () => void;
}

export function QuickSupplierDialog({ initialName = '', onCreated, onClose }: Props) {
  const [name, setName] = useState(initialName.trim());
  const [phone, setPhone] = useState('');
  const [error, setError] = useState<string | null>(null);
  const { busy, run } = useBusy();

  async function save() {
    setError(null);
    if (!name.trim()) return setError(t.nameRequired);
    if (!window.api) return setError(ar.status.noBridge);
    try {
      const id = await window.api.suppliers.create({ nameAr: name.trim(), phone1: phone.trim() || null });
      const row = await window.api.suppliers.get(id);
      if (row) onCreated(row);
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t.title}
      onKeyDown={(e) => {
        if (e.code === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <form
        className="modal panel stack rcv-dialog"
        onSubmit={(e) => {
          e.preventDefault();
          void run(save);
        }}
      >
        <h2 className="section-heading">{t.title}</h2>
        {error && <div className="alert alert--error">{error}</div>}
        <label className="formfield">
          <span className="formfield__label">
            {t.name}
            <span className="req"> *</span>
          </span>
          <input className="field" autoFocus value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="formfield">
          <span className="formfield__label">
            {t.phone} <span className="muted small">({t.phoneHint})</span>
          </span>
          <input
            className="field"
            dir="ltr"
            inputMode="tel"
            value={phone}
            onChange={(e) => setPhone(toAsciiDigits(e.target.value))}
          />
        </label>
        <div className="rcv-dialog__actions">
          <button type="submit" className="btn btn--primary" disabled={busy}>
            <span>{t.save}</span>
            <span className="btn__badge" dir="ltr">
              Enter
            </span>
          </button>
          <button type="button" className="btn" onClick={onClose}>
            <span>{ar.common.cancel}</span>
            <span className="btn__badge btn__badge--muted" dir="ltr">
              Esc
            </span>
          </button>
        </div>
      </form>
    </div>
  );
}
