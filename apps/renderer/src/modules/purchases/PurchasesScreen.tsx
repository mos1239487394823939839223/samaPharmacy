/**
 * فواتير الشراء — list plus form host.
 */

import { useEffect, useMemo, useState } from 'react';
import { SearchInput } from '../../components/SearchInput';
import type { PurchaseInvoiceRow } from '@pharmacy/shared';
import { fromPiastres, fromPiastresGrouped } from '@pharmacy/core';
import { ar } from '../../i18n/ar';
import { PurchaseForm } from './PurchaseForm';
import { EmptyState, TableSkeleton } from '../../components/EmptyState';
import { errorText } from '../../lib/errors';
import { useToast } from '../../components/Toast';
import { hasPurchasePrefill, PURCHASE_PREFILL_EVENT } from '../../lib/purchasePrefill';

/** `key` remounts the form, so a fresh prefill always lands in a new invoice. */
type Mode = { view: 'list' } | { view: 'form'; key: number };

let formSeq = 1;
const openForm = (): Mode => ({ view: 'form', key: formSeq++ });

const STATUS_LABEL: Record<string, string> = {
  draft: ar.purchases.statusDraft,
  held: ar.purchases.statusHeld,
  confirmed: ar.purchases.statusConfirmed,
  voided: ar.purchases.statusVoided,
};

const STATUS_BADGE: Record<string, string> = {
  draft: 'badge badge--muted',
  held: 'badge badge--warning',
  confirmed: 'badge badge--success',
  voided: 'badge badge--error',
};

export function PurchasesScreen() {
  // A supplier order handed over a prefill before this screen mounted: open it straight away.
  const [mode, setMode] = useState<Mode>(() => (hasPurchasePrefill() ? openForm() : { view: 'list' }));
  const [rows, setRows] = useState<PurchaseInvoiceRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [filter, setFilter] = useState('');
  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    if (!f) return rows;
    return rows.filter(
      (r) =>
        (r.supplierName ?? '').toLowerCase().includes(f) ||
        r.supplierInvoiceNo.toLowerCase().includes(f) ||
        String(r.serial) === f ||
        r.invoiceDate.includes(f)
    );
  }, [rows, filter]);
  const { showToast } = useToast();

  async function printInvoice(id: number) {
    try {
      await window.api!.print.document('purchase', id);
    } catch (err) {
      setError(errorText(err));
    }
  }

  /** A saved draft can be confirmed (stock enters) or voided (abandoned) from the list. */
  async function act(row: PurchaseInvoiceRow, action: 'confirm' | 'void') {
    if (!window.api || busyId) return;
    if (action === 'void' && !window.confirm(ar.purchases.voidConfirm)) return;
    setError(null);
    setBusyId(row.id);
    try {
      if (action === 'confirm') await window.api.purchases.confirm(row.id);
      else await window.api.purchases.voidInvoice(row.id);
      showToast(action === 'confirm' ? ar.purchases.confirmedToast : ar.purchases.voidedToast);
      await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusyId(null);
    }
  }

  async function load() {
    if (!window.api) {
      setError(ar.status.noBridge);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      setRows(await window.api.purchases.list({ limit: 200 }));
    } catch (err) {
      setError(`${ar.purchases.errors.loadFailed}: ${errorText(err)}`);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (mode.view === 'list') void load();
  }, [mode.view]);

  // …and when one arrives while this screen is already open (it stays
  // mounted as a hidden page in the workspace).
  useEffect(() => {
    const onPrefill = () => {
      if (hasPurchasePrefill()) setMode(openForm());
    };
    window.addEventListener(PURCHASE_PREFILL_EVENT, onPrefill);
    return () => window.removeEventListener(PURCHASE_PREFILL_EVENT, onPrefill);
  }, []);

  if (mode.view === 'form') {
    return (
      <PurchaseForm key={mode.key} onSaved={() => setMode({ view: 'list' })} onCancel={() => setMode({ view: 'list' })} />
    );
  }

  return (
    <div className="items">
      <div className="items__bar">
        <SearchInput
          className="field items__search"
          placeholder={ar.purchases.listFilter}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <button type="button" className="btn btn--primary" onClick={() => setMode(openForm())}>
          {ar.receive.newInvoice}
        </button>
      </div>

      {error && <div className="alert alert--error">{error}</div>}

      {loading ? (
        <TableSkeleton cols={6} />
      ) : rows.length === 0 ? (
        <EmptyState
          title={ar.purchases.empty}
          hint={ar.emptyHints.purchases}
          action={
            <button type="button" className="btn btn--primary btn--sm" onClick={() => setMode(openForm())}>
              {ar.receive.newInvoice}
            </button>
          }
        />
      ) : (
        <div className="table-wrap"><table className="datatable">
          <thead>
            <tr>
              <th>{ar.purchases.serial}</th>
              <th>{ar.purchases.supplier}</th>
              <th>{ar.purchases.invoiceDate}</th>
              <th>{ar.purchases.status}</th>
              <th className="num">{ar.purchases.total}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.id}>
                <td dir="ltr" className="strong">{r.serial}</td>
                <td>
                  <div className="itemlist__name">{r.supplierName ?? '—'}</div>
                  <div className="itemlist__meta">
                    <span>
                      {ar.purchases.supplierInvoiceNo}: <span dir="ltr">{r.supplierInvoiceNo}</span>
                    </span>
                    {r.lineCount != null && <span>{ar.purchases.linesCount.replace('{n}', String(r.lineCount))}</span>}
                  </div>
                </td>
                <td dir="ltr">{r.invoiceDate}</td>
                <td>
                  <span className={STATUS_BADGE[r.status] ?? 'badge badge--muted'}>
                    {STATUS_LABEL[r.status] ?? r.status}
                  </span>
                </td>
                <td dir="ltr" className="num strong">{fromPiastresGrouped(r.total)}</td>
                <td className="datatable__actions">
                  <button type="button" className="btn btn--sm" onClick={() => void printInvoice(r.id)}>
                    {ar.print.a4}
                  </button>
                  {r.status === 'draft' && (
                    <div className="btn-row" style={{ marginBlockStart: 0 }}>
                      <button
                        type="button"
                        className="btn btn--primary btn--sm"
                        disabled={busyId === r.id}
                        onClick={() => void act(r, 'confirm')}
                      >
                        {ar.receive.receive}
                      </button>
                      <button
                        type="button"
                        className="btn btn--danger btn--sm"
                        disabled={busyId === r.id}
                        onClick={() => void act(r, 'void')}
                      >
                        {ar.purchases.voidDraft}
                      </button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
    </div>
  );
}
