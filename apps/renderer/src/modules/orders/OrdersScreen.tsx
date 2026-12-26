/**
 * طلبيات الموردين — what the pharmacy asks each supplier company to deliver.
 *
 * Three views on one page: the list of orders, one order (print / WhatsApp
 * / goods arrived), and the editor for a new or draft order. Everything is
 * reachable from the keyboard: F2 starts a new order, ↑/↓ + Enter opens one.
 */

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { SupplierOrderRow, SupplierOrderScope } from '@pharmacy/shared';
import { ar } from '../../i18n/ar';
import { EmptyState, TableSkeleton } from '../../components/EmptyState';
import { usePageShortcuts, useRefreshOnActivate } from '../../lib/workspace';
import { OrderEditor } from './OrderEditor';
import { OrderView } from './OrderView';
import { NEW_ORDER_EVENT, takeNewOrderRequest } from './newOrderIntent';
import { orderErrorText } from './orderText';
import '../../styles/orders.css';

const t = ar.orders;

type Mode = { kind: 'list' } | { kind: 'view'; id: number } | { kind: 'edit'; id: number | null };

export function OrdersScreen() {
  const [mode, setMode] = useState<Mode>({ kind: 'list' });
  const modeRef = useRef(mode);
  modeRef.current = mode;

  // «اعمل طلبية» from النواقص: on mount, or while this page is already open.
  useEffect(() => {
    const onRequest = () => {
      if (!takeNewOrderRequest()) return;
      if (modeRef.current.kind === 'edit') return; // never drop a half-built order
      setMode({ kind: 'edit', id: null });
    };
    onRequest();
    window.addEventListener(NEW_ORDER_EVENT, onRequest);
    return () => window.removeEventListener(NEW_ORDER_EVENT, onRequest);
  }, []);

  return (
    <div className="orders-screen">
      {mode.kind === 'edit' ? (
        <OrderEditor
          key={mode.id ?? 'new'}
          orderId={mode.id}
          onDone={(saved) => setMode(saved ? { kind: 'view', id: saved } : mode.id ? { kind: 'view', id: mode.id } : { kind: 'list' })}
        />
      ) : mode.kind === 'view' ? (
        <OrderView key={mode.id} orderId={mode.id} onBack={() => setMode({ kind: 'list' })} onEdit={(id) => setMode({ kind: 'edit', id })} />
      ) : (
        <OrdersList onNew={() => setMode({ kind: 'edit', id: null })} onOpen={(id) => setMode({ kind: 'view', id })} />
      )}
    </div>
  );
}

function stampOf(o: SupplierOrderRow): string {
  return (o.receivedAt ?? o.cancelledAt ?? o.sentAt ?? o.createdAt).slice(0, 16);
}

function OrdersList({ onNew, onOpen }: { onNew: () => void; onOpen: (id: number) => void }) {
  const [scope, setScope] = useState<SupplierOrderScope>('open');
  const [rows, setRows] = useState<SupplierOrderRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const newButton = useRef<HTMLButtonElement>(null);
  const rowRefs = useRef<(HTMLTableRowElement | null)[]>([]);

  async function load() {
    setError(null);
    try {
      setRows(await window.api!.supplierOrders.list(scope));
    } catch (err) {
      setError(orderErrorText(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setLoading(true);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope]);
  useRefreshOnActivate(() => void load());
  useEffect(() => newButton.current?.focus(), []);
  usePageShortcuts(() => [{ id: 'orders.new', code: 'F2', run: onNew }], [onNew]);

  function onRowKey(e: KeyboardEvent<HTMLTableRowElement>, i: number, id: number) {
    if (e.code === 'ArrowDown') {
      e.preventDefault();
      rowRefs.current[i + 1]?.focus();
    } else if (e.code === 'ArrowUp') {
      e.preventDefault();
      if (i === 0) newButton.current?.focus();
      else rowRefs.current[i - 1]?.focus();
    } else if (e.code === 'Enter' || e.code === 'NumpadEnter' || e.code === 'Space') {
      e.preventDefault();
      onOpen(id);
    }
  }

  return (
    <div className="stack orders-list">
      <div className="orders-list__top">
        <button
          ref={newButton}
          type="button"
          className="btn btn--primary orders-big orders-new"
          onClick={onNew}
          onKeyDown={(e) => {
            if (e.code === 'ArrowDown') {
              e.preventDefault();
              rowRefs.current[0]?.focus();
            }
          }}
        >
          + {t.newOrder} (F2)
        </button>
        <p className="muted orders-hint">{t.newOrderHint}</p>
      </div>

      <div className="segmented" role="tablist">
        {(['open', 'closed'] as const).map((s) => (
          <button
            key={s}
            type="button"
            role="tab"
            aria-selected={scope === s}
            className={scope === s ? 'segmented__btn segmented__btn--active' : 'segmented__btn'}
            onClick={() => setScope(s)}
          >
            {t.scopes[s]}
          </button>
        ))}
      </div>

      {error && <div className="alert alert--error">{error}</div>}

      {loading ? (
        <TableSkeleton cols={6} />
      ) : rows.length === 0 ? (
        <EmptyState title={scope === 'open' ? t.empty : t.emptyClosed} hint={scope === 'open' ? t.emptyHint : undefined} />
      ) : (
        <div className="table-wrap">
          <table className="datatable orders-table">
            <thead>
              <tr>
                <th>{t.cols.serial}</th>
                <th>{t.cols.supplier}</th>
                <th>{t.cols.date}</th>
                <th>{t.cols.items}</th>
                <th>{t.cols.status}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((o, i) => (
                <tr
                  key={o.id}
                  ref={(el) => {
                    rowRefs.current[i] = el;
                  }}
                  tabIndex={0}
                  className="orders-row"
                  onKeyDown={(e) => onRowKey(e, i, o.id)}
                  onClick={() => onOpen(o.id)}
                >
                  <td className="strong" dir="ltr">
                    {o.serial}
                  </td>
                  <td className="strong">{o.supplierName}</td>
                  <td className="muted small" dir="ltr">
                    {stampOf(o)}
                  </td>
                  <td>{o.lineCount}</td>
                  <td>
                    <span className={`badge orders-status orders-status--${o.status}`}>{t.status[o.status]}</span>
                  </td>
                  <td className="datatable__actions">
                    <button
                      type="button"
                      className="btn btn--sm"
                      tabIndex={-1}
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpen(o.id);
                      }}
                    >
                      {t.open}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
