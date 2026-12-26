/**
 * One order: its items and the next step as big buttons — print, copy for
 * WhatsApp (either marks it sent), «البضاعة وصلت» (opens a prefilled
 * purchase invoice), edit while it is a draft, or cancel.
 *
 * The printable sheet is rendered alongside and only shows on paper
 * (window.print); everything else on the page is .no-print.
 */

import { useEffect, useRef, useState } from 'react';
import { todayLocal } from '@pharmacy/core';
import type { SupplierOrderDetail } from '@pharmacy/shared';
import { ar } from '../../i18n/ar';
import { useToast } from '../../components/Toast';
import { TableSkeleton } from '../../components/EmptyState';
import { useWorkspace } from '../../lib/workspace';
import { emitShortagesChanged } from '../../lib/itemEvents';
import { usePharmacyName } from '../../lib/pharmacyName';
import { setPurchasePrefill } from '../../lib/purchasePrefill';
import { describeQty } from '../../lib/units';
import { useBusy } from '../../lib/useBusy';
import { copyText, fill, orderErrorText, whatsappText } from './orderText';

const t = ar.orders;

interface Props {
  orderId: number;
  onBack: () => void;
  onEdit: (id: number) => void;
}

export function OrderView({ orderId, onBack, onEdit }: Props) {
  const { showToast } = useToast();
  const { openScreen } = useWorkspace();
  const { busy, run } = useBusy();
  const pharmacy = usePharmacyName() || t.defaultPharmacy;
  const [order, setOrder] = useState<SupplierOrderDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const firstAction = useRef<HTMLButtonElement>(null);

  async function load() {
    try {
      const o = await window.api!.supplierOrders.get(orderId);
      setOrder(o);
      if (!o) setError(t.errors['supplierOrder.notFound']);
    } catch (err) {
      setError(orderErrorText(err));
    }
  }

  useEffect(() => {
    void load().then(() => setTimeout(() => firstAction.current?.focus(), 0));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId]);

  async function markSent(o: SupplierOrderDetail) {
    if (o.status !== 'draft') return;
    await window.api!.supplierOrders.markSent(o.id);
    emitShortagesChanged();
    await load();
  }

  function print() {
    if (!order) return;
    void run(async () => {
      setError(null);
      window.print();
      try {
        await markSent(order);
      } catch (err) {
        setError(orderErrorText(err));
      }
    });
  }

  function copy() {
    if (!order) return;
    void run(async () => {
      setError(null);
      const ok = await copyText(whatsappText(order, pharmacy, todayLocal()));
      if (!ok) return setError(t.copyFailed);
      try {
        await markSent(order);
        showToast(t.copied);
      } catch (err) {
        setError(orderErrorText(err));
      }
    });
  }

  function arrived() {
    if (!order) return;
    setPurchasePrefill({
      supplierId: order.supplierId,
      orderId: order.id,
      lines: order.lines.map((l) => ({ itemId: l.itemId, unitId: l.unitId, qtyInUnit: l.qtyInUnit })),
    });
    openScreen('purchases.invoices');
    showToast(t.openingPurchase, 'info');
  }

  function cancel() {
    if (!order || !window.confirm(fill(t.confirmCancel, { serial: order.serial }))) return;
    void run(async () => {
      setError(null);
      try {
        await window.api!.supplierOrders.cancel(order.id);
        emitShortagesChanged();
        showToast(fill(t.cancelled, { serial: order.serial }));
        await load();
      } catch (err) {
        setError(orderErrorText(err));
      }
    });
  }

  if (!order) {
    return (
      <div className="stack">
        {error ? <div className="alert alert--error">{error}</div> : <TableSkeleton cols={4} />}
        <div className="btn-row">
          <button type="button" className="btn" onClick={onBack}>
            {t.back}
          </button>
        </div>
      </div>
    );
  }

  const open = order.status === 'draft' || order.status === 'sent';
  const stamp =
    order.status === 'received'
      ? `${t.receivedAt} ${order.receivedAt?.slice(0, 16) ?? ''}`
      : order.status === 'cancelled'
        ? `${t.cancelledAt} ${order.cancelledAt?.slice(0, 16) ?? ''}`
        : order.status === 'sent'
          ? `${t.sentAt} ${order.sentAt?.slice(0, 16) ?? ''}`
          : `${t.createdAt} ${order.createdAt.slice(0, 16)}`;

  return (
    <>
      <div className="stack orders-view no-print">
        <div className="orders-editor__head">
          <div>
            <h2 className="orders-title">
              {fill(t.orderNo, { serial: order.serial })} — {order.supplierName}
            </h2>
            <div className="orders-view__meta">
              <span className={`badge orders-status orders-status--${order.status}`}>{t.status[order.status]}</span>
              <span className="muted small" dir="ltr">
                {stamp}
              </span>
              {order.purchaseInvoiceSerial != null && (
                <span className="small">{fill(t.receivedInto, { serial: order.purchaseInvoiceSerial })}</span>
              )}
            </div>
          </div>
          <button type="button" className="btn" onClick={onBack}>
            {t.back}
          </button>
        </div>

        {open && (
          <div className="panel orders-actions">
            <button ref={firstAction} type="button" className="btn btn--primary orders-big" disabled={busy} onClick={print}>
              {t.print}
            </button>
            <button type="button" className="btn btn--primary orders-big" disabled={busy} onClick={copy}>
              {t.whatsapp}
            </button>
            <button type="button" className="btn btn--soft orders-big" disabled={busy} onClick={arrived} title={t.arrivedHint}>
              {t.arrived}
            </button>
            {order.status === 'draft' && (
              <button type="button" className="btn orders-big" disabled={busy} onClick={() => onEdit(order.id)}>
                {t.edit}
              </button>
            )}
            <button type="button" className="btn btn--danger orders-big" disabled={busy} onClick={cancel}>
              {t.cancelOrder}
            </button>
            <p className="muted small orders-actions__hint">{t.arrivedHint}</p>
          </div>
        )}

        {error && (
          <div className="alert alert--error" role="alert">
            {error}
          </div>
        )}

        <div className="table-wrap">
          <table className="datatable">
            <thead>
              <tr>
                <th>{t.cols.no}</th>
                <th>{t.cols.item}</th>
                <th>{t.cols.qty}</th>
                <th>{t.cols.stock}</th>
              </tr>
            </thead>
            <tbody>
              {order.lines.map((l, i) => (
                <tr key={l.id}>
                  <td>{i + 1}</td>
                  <td>
                    <div className="strong">{l.itemNameAr}</div>
                    {l.itemNameEn && (
                      <div className="muted small" dir="ltr">
                        {l.itemNameEn}
                      </div>
                    )}
                  </td>
                  <td className="strong">
                    {l.qtyInUnit} {l.unitNameAr}
                  </td>
                  <td className="muted">{describeQty(l.stockBase, l.units)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {order.notes && <div className="panel small">{fill(t.sheetNotes, { notes: order.notes })}</div>}
      </div>

      {/* Paper only. */}
      <div className="orders-sheet" aria-hidden="true">
        <header className="orders-sheet__head">
          <div className="orders-sheet__pharmacy">{pharmacy}</div>
          <div className="orders-sheet__title">
            {t.sheetTitle} — {order.supplierName}
          </div>
        </header>
        <div className="orders-sheet__meta">
          <span>{fill(t.sheetNo, { serial: order.serial })}</span>
          <span>{fill(t.sheetDate, { date: todayLocal() })}</span>
        </div>
        <table className="orders-sheet__table">
          <thead>
            <tr>
              <th>{t.cols.no}</th>
              <th>{t.cols.item}</th>
              <th>{t.cols.qty}</th>
              <th>{t.cols.unit}</th>
            </tr>
          </thead>
          <tbody>
            {order.lines.map((l, i) => (
              <tr key={l.id}>
                <td>{i + 1}</td>
                <td>
                  {l.itemNameAr}
                  {l.itemNameEn && <span className="orders-sheet__en"> — <bdi dir="ltr">{l.itemNameEn}</bdi></span>}
                </td>
                <td>{l.qtyInUnit}</td>
                <td>{l.unitNameAr}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {order.notes && <p>{fill(t.sheetNotes, { notes: order.notes })}</p>}
        <p className="orders-sheet__thanks">{t.sheetThanks}</p>
      </div>
    </>
  );
}
