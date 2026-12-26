/**
 * New / draft supplier order, in three plain steps:
 *   1. pick the supplier (type, ↑/↓, Enter — or one of the suggested chips);
 *   2. tick the items (↑/↓ between rows, Space ticks, Tab to the quantity);
 *      anything else is added by name or barcode;
 *   3. save (F12).
 */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { toAsciiDigits } from '@pharmacy/core';
import type { ItemListRow, SupplierOrderInput, SupplierOrderUnit, SupplierRow } from '@pharmacy/shared';
import { ar } from '../../i18n/ar';
import { useToast } from '../../components/Toast';
import { TableSkeleton } from '../../components/EmptyState';
import { usePageDirty, usePageShortcuts } from '../../lib/workspace';
import { emitShortagesChanged } from '../../lib/itemEvents';
import { describeQty, loadUnits } from '../../lib/units';
import { useBusy } from '../../lib/useBusy';
import { useBarcodeScanner } from '../../hardware/scanner';
import { loadScannerConfig } from '../../hardware/config';
import { KeyPicker } from './KeyPicker';
import { fill, orderErrorText } from './orderText';

const t = ar.orders;

type Reason = 'shortage' | 'lowStock' | 'manual' | 'order';

interface Line {
  itemId: number;
  itemCode: number;
  nameAr: string;
  nameEn: string | null;
  stockBase: number;
  units: SupplierOrderUnit[];
  unitId: number;
  qty: string;
  checked: boolean;
  shortageId: number | null;
  reason: Reason;
  suggestedSupplierId: number | null;
  suggestedSupplierName: string | null;
}

interface Props {
  /** Draft to edit; null = new order. */
  orderId: number | null;
  onDone: (savedId: number | null) => void;
}

export function OrderEditor({ orderId, onDone }: Props) {
  const { showToast } = useToast();
  const { busy, run } = useBusy();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [supplier, setSupplier] = useState<{ id: number; nameAr: string } | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [notes, setNotes] = useState('');
  const [filter, setFilter] = useState<'supplier' | 'all'>('supplier');
  const [dirty, setDirty] = useState(false);
  usePageDirty(dirty);

  const supplierInput = useRef<HTMLInputElement>(null);
  const itemInput = useRef<HTMLInputElement>(null);
  const rowRefs = useRef(new Map<number, HTMLTableRowElement>());
  const qtyRefs = useRef(new Map<number, HTMLInputElement>());
  const focusAfter = useRef<{ itemId: number; target: 'row' | 'qty' } | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const [suggestions, order] = await Promise.all([
          window.api!.supplierOrders.suggestions(),
          orderId ? window.api!.supplierOrders.get(orderId) : Promise.resolve(null),
        ]);
        if (!alive) return;
        const next: Line[] = [];
        if (order) {
          setSupplier({ id: order.supplierId, nameAr: order.supplierName });
          setNotes(order.notes ?? '');
          for (const l of order.lines) {
            next.push({
              itemId: l.itemId,
              itemCode: l.itemCode,
              nameAr: l.itemNameAr,
              nameEn: l.itemNameEn,
              stockBase: l.stockBase,
              units: l.units,
              unitId: l.unitId,
              qty: String(l.qtyInUnit),
              checked: true,
              shortageId: l.shortageId,
              reason: 'order',
              suggestedSupplierId: null,
              suggestedSupplierName: null,
            });
          }
        }
        for (const s of suggestions) {
          if (next.some((l) => l.itemId === s.itemId)) continue;
          next.push({
            itemId: s.itemId,
            itemCode: s.itemCode,
            nameAr: s.itemNameAr,
            nameEn: s.itemNameEn,
            stockBase: s.stockBase,
            units: s.units,
            unitId: s.unitId,
            qty: String(s.qtyInUnit),
            checked: false,
            shortageId: s.shortageId,
            reason: s.reason,
            suggestedSupplierId: s.suggestedSupplierId,
            suggestedSupplierName: s.suggestedSupplierName,
          });
        }
        setLines(next);
      } catch (err) {
        if (alive) setError(orderErrorText(err));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [orderId]);

  // Move focus once the row it targets has rendered.
  useEffect(() => {
    const f = focusAfter.current;
    if (!f) return;
    const el = f.target === 'qty' ? qtyRefs.current.get(f.itemId) : rowRefs.current.get(f.itemId);
    if (el) {
      focusAfter.current = null;
      el.focus();
      if (el instanceof HTMLInputElement) el.select();
    }
  });

  /** Suppliers that have suggestions, most items first — one-key shortcuts for step 1. */
  const supplierChips = useMemo(() => {
    const map = new Map<number, { id: number; nameAr: string; count: number }>();
    for (const l of lines) {
      if (l.reason === 'order' || l.reason === 'manual' || l.suggestedSupplierId == null) continue;
      const c = map.get(l.suggestedSupplierId) ?? { id: l.suggestedSupplierId, nameAr: l.suggestedSupplierName ?? '', count: 0 };
      c.count++;
      map.set(c.id, c);
    }
    return [...map.values()].sort((a, b) => b.count - a.count).slice(0, 8);
  }, [lines]);

  const forSupplier = (l: Line) => supplier != null && l.suggestedSupplierId === supplier.id;
  const suggestionCount = lines.filter((l) => l.reason === 'shortage' || l.reason === 'lowStock').length;
  const supplierCount = lines.filter((l) => (l.reason === 'shortage' || l.reason === 'lowStock') && forSupplier(l)).length;

  const visible = useMemo(
    () => lines.filter((l) => filter === 'all' || l.checked || l.reason === 'manual' || l.reason === 'order' || forSupplier(l)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lines, filter, supplier]
  );
  const checkedCount = lines.filter((l) => l.checked).length;

  function chooseSupplier(s: { id: number; nameAr: string }) {
    setSupplier(s);
    setDirty(true);
    const has = lines.some((l) => l.suggestedSupplierId === s.id && !l.checked);
    setFilter(has ? 'supplier' : 'all');
    const first = lines.find((l) => l.checked || l.reason === 'order' || l.reason === 'manual' || (has ? l.suggestedSupplierId === s.id : true));
    if (first) focusAfter.current = { itemId: first.itemId, target: 'row' };
    else setTimeout(() => itemInput.current?.focus(), 0);
  }

  function patch(itemId: number, change: Partial<Line>) {
    setDirty(true);
    setLines((ls) => ls.map((l) => (l.itemId === itemId ? { ...l, ...change } : l)));
  }

  async function addItem(item: Pick<ItemListRow, 'id' | 'code' | 'nameAr' | 'nameEn' | 'stockBase'>) {
    setError(null);
    const existing = lines.find((l) => l.itemId === item.id);
    if (existing) {
      patch(item.id, { checked: true });
      focusAfter.current = { itemId: item.id, target: 'qty' };
      return;
    }
    const units = await loadUnits(item.id);
    const box = units[0];
    if (!box) return setError(fill(t.errors['supplierOrder.unitInvalid'], { item: item.nameAr }));
    setDirty(true);
    setLines((ls) => [
      {
        itemId: item.id,
        itemCode: item.code,
        nameAr: item.nameAr,
        nameEn: item.nameEn,
        stockBase: item.stockBase ?? 0,
        units: units.map((u) => ({ id: u.id, nameAr: u.nameAr, factor: u.factor })),
        unitId: box.id,
        qty: '1',
        checked: true,
        shortageId: null,
        reason: 'manual',
        suggestedSupplierId: null,
        suggestedSupplierName: null,
      },
      ...ls.filter((l) => l.itemId !== item.id),
    ]);
    focusAfter.current = { itemId: item.id, target: 'qty' };
  }

  async function addByBarcode(code: string) {
    const item = await window.api!.items.findByBarcode(code);
    if (item) await addItem(item);
    else setError(ar.sales.errors.barcodeNotFound.replace('{code}', code));
  }

  useBarcodeScanner((event) => void addByBarcode(event.code), { config: loadScannerConfig(), enabled: supplier != null });

  function moveFocus(from: number, delta: number, target: 'row' | 'qty') {
    const idx = visible.findIndex((l) => l.itemId === from);
    const next = visible[idx + delta];
    if (!next) {
      if (delta < 0 && target === 'row') itemInput.current?.focus();
      return;
    }
    const el = target === 'qty' ? qtyRefs.current.get(next.itemId) : rowRefs.current.get(next.itemId);
    el?.focus();
    if (el instanceof HTMLInputElement) el.select();
  }

  function onRowKey(e: KeyboardEvent<HTMLTableRowElement>, l: Line) {
    if (e.target !== e.currentTarget) return; // keys inside the qty box / unit list
    if (e.code === 'ArrowDown') {
      e.preventDefault();
      moveFocus(l.itemId, 1, 'row');
    } else if (e.code === 'ArrowUp') {
      e.preventDefault();
      moveFocus(l.itemId, -1, 'row');
    } else if (e.code === 'Space') {
      e.preventDefault();
      patch(l.itemId, { checked: !l.checked });
    } else if (e.code === 'Enter' || e.code === 'NumpadEnter') {
      e.preventDefault();
      if (!l.checked) patch(l.itemId, { checked: true });
      const el = qtyRefs.current.get(l.itemId);
      el?.focus();
      el?.select();
    }
  }

  function onQtyKey(e: KeyboardEvent<HTMLInputElement>, l: Line) {
    if (e.code === 'ArrowDown') {
      e.preventDefault();
      moveFocus(l.itemId, 1, 'qty');
    } else if (e.code === 'ArrowUp') {
      e.preventDefault();
      moveFocus(l.itemId, -1, 'qty');
    } else if (e.code === 'Enter' || e.code === 'NumpadEnter') {
      e.preventDefault();
      const idx = visible.findIndex((v) => v.itemId === l.itemId);
      const next = visible[idx + 1];
      if (next) rowRefs.current.get(next.itemId)?.focus();
      else rowRefs.current.get(l.itemId)?.focus();
    } else if (e.code === 'Escape') {
      e.preventDefault();
      rowRefs.current.get(l.itemId)?.focus();
    }
  }

  function pickAllShown() {
    setDirty(true);
    const ids = new Set(visible.map((l) => l.itemId));
    setLines((ls) => ls.map((l) => (ids.has(l.itemId) ? { ...l, checked: true } : l)));
  }

  function save() {
    void run(async () => {
      setError(null);
      if (!supplier) {
        setError(t.errors.noSupplier);
        supplierInput.current?.focus();
        return;
      }
      const chosen = lines.filter((l) => l.checked);
      if (chosen.length === 0) return setError(t.errors.noLines);
      const out: SupplierOrderInput['lines'] = [];
      for (const l of chosen) {
        const qty = Number(toAsciiDigits(l.qty.trim()));
        if (!Number.isInteger(qty) || qty <= 0) {
          setError(fill(t.errors.badQty, { item: l.nameAr }));
          if (!visible.includes(l)) setFilter('all');
          focusAfter.current = { itemId: l.itemId, target: 'qty' };
          setLines((ls) => [...ls]);
          return;
        }
        out.push({ itemId: l.itemId, unitId: l.unitId, qtyInUnit: qty, shortageId: l.shortageId });
      }
      const input: SupplierOrderInput = { supplierId: supplier.id, notes: notes.trim() || null, lines: out };
      try {
        let id = orderId;
        if (id) await window.api!.supplierOrders.update(id, input);
        else id = await window.api!.supplierOrders.create(input);
        const saved = await window.api!.supplierOrders.get(id);
        emitShortagesChanged();
        setDirty(false);
        showToast(fill(t.saved, { serial: saved?.serial ?? id }));
        onDone(id);
      } catch (err) {
        setError(orderErrorText(err));
      }
    });
  }

  function leave() {
    if (dirty && !window.confirm(t.confirmDiscard)) return;
    setDirty(false);
    onDone(null);
  }

  usePageShortcuts(() => [{ id: 'orders.save', code: 'F12', run: save }], [lines, supplier, notes, orderId]);

  const searchSuppliers = (q: string): Promise<SupplierRow[]> =>
    q.trim() ? window.api!.suppliers.search(q, 10) : window.api!.suppliers.list(10);
  const searchItems = (q: string): Promise<ItemListRow[]> => (q.trim() ? window.api!.items.search(q, 10) : Promise.resolve([]));

  if (loading) return <TableSkeleton cols={5} />;

  return (
    <div className="stack orders-editor">
      <div className="orders-editor__head">
        <h2 className="orders-title">{orderId ? t.edit : t.newOrder}</h2>
        <button type="button" className="btn" onClick={leave}>
          {t.cancelEdit}
        </button>
      </div>
      <p className="muted orders-hint">{t.newOrderHint}</p>

      {/* Step 1 — supplier */}
      <section className="panel orders-step">
        <h3 className="orders-step__title">{t.step1}</h3>
        {supplier ? (
          <div className="orders-supplier">
            <span className="orders-supplier__name">{supplier.nameAr}</span>
            <button type="button" className="btn btn--sm" onClick={() => setSupplier(null)}>
              {t.changeSupplier}
            </button>
          </div>
        ) : (
          <>
            <KeyPicker<SupplierRow>
              ref={supplierInput}
              label={t.cols.supplier}
              placeholder={t.supplierPlaceholder}
              search={searchSuppliers}
              keyOf={(s) => s.id}
              render={(s) => (
                <>
                  <span>{s.nameAr}</span> {s.phone1 && <span className="muted small" dir="ltr">{s.phone1}</span>}
                </>
              )}
              onPick={(s) => chooseSupplier({ id: s.id, nameAr: s.nameAr })}
              autoFocus
              showOnFocus
            />
            {supplierChips.length > 0 && (
              <div className="orders-chips">
                <span className="muted small">{t.supplierQuick}</span>
                {supplierChips.map((c) => (
                  <button key={c.id} type="button" className="btn btn--soft orders-chip" onClick={() => chooseSupplier(c)}>
                    {fill(t.supplierQuickCount, { name: c.nameAr, count: c.count })}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </section>

      {/* Step 2 — items */}
      {supplier && (
        <section className="panel orders-step">
          <h3 className="orders-step__title">{t.step2}</h3>
          <KeyPicker<ItemListRow>
            ref={itemInput}
            label={t.addItem}
            placeholder={t.addItemPlaceholder}
            search={searchItems}
            keyOf={(r) => r.id}
            render={(r) => (
              <>
                <span>{r.nameAr}</span> <span className="muted small" dir="ltr">#{r.code}</span>
              </>
            )}
            onPick={(r) => void addItem(r)}
            onEnterUnmatched={(text) => void addByBarcode(toAsciiDigits(text))}
          />

          <div className="orders-filter">
            <div className="segmented" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={filter === 'supplier'}
                className={filter === 'supplier' ? 'segmented__btn segmented__btn--active' : 'segmented__btn'}
                onClick={() => setFilter('supplier')}
              >
                {fill(t.filterSupplier, { name: supplier.nameAr, count: supplierCount })}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={filter === 'all'}
                className={filter === 'all' ? 'segmented__btn segmented__btn--active' : 'segmented__btn'}
                onClick={() => setFilter('all')}
              >
                {fill(t.filterAll, { count: suggestionCount })}
              </button>
            </div>
            <button type="button" className="btn btn--sm" disabled={visible.length === 0} onClick={pickAllShown}>
              {t.pickAllShown}
            </button>
            <span className="muted small orders-keys">{t.keysHint}</span>
          </div>

          {visible.length === 0 ? (
            <div className="orders-empty muted">{suggestionCount === 0 ? t.noSuggestions : t.noSuggestionsForSupplier}</div>
          ) : (
            <div className="table-wrap">
              <table className="datatable orders-lines">
                <thead>
                  <tr>
                    <th className="orders-lines__pick">{t.cols.pick}</th>
                    <th>{t.cols.item}</th>
                    <th>{t.cols.stock}</th>
                    <th>{t.cols.why}</th>
                    <th>{t.cols.lastSupplier}</th>
                    <th>{t.cols.qty}</th>
                    <th>{t.cols.unit}</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((l) => (
                    <tr
                      key={l.itemId}
                      ref={(el) => {
                        if (el) rowRefs.current.set(l.itemId, el);
                        else rowRefs.current.delete(l.itemId);
                      }}
                      tabIndex={0}
                      className={l.checked ? 'orders-line orders-line--on' : 'orders-line'}
                      onKeyDown={(e) => onRowKey(e, l)}
                      onClick={(e) => {
                        if ((e.target as HTMLElement).closest('input, select, button')) return;
                        patch(l.itemId, { checked: !l.checked });
                      }}
                    >
                      <td className="orders-lines__pick">
                        <input
                          type="checkbox"
                          tabIndex={-1}
                          className="orders-check"
                          checked={l.checked}
                          aria-label={l.nameAr}
                          onChange={() => patch(l.itemId, { checked: !l.checked })}
                        />
                      </td>
                      <td>
                        <div className="strong">{l.nameAr}</div>
                        {l.nameEn && (
                          <div className="muted small" dir="ltr">
                            {l.nameEn}
                          </div>
                        )}
                      </td>
                      <td>
                        <span className={l.stockBase > 0 ? '' : 'muted'}>{describeQty(l.stockBase, l.units)}</span>
                      </td>
                      <td>
                        <span className={`badge orders-reason orders-reason--${l.reason}`}>{t.reason[l.reason]}</span>
                      </td>
                      <td className="small">{l.suggestedSupplierName ?? t.neverBought}</td>
                      <td>
                        <input
                          ref={(el) => {
                            if (el) qtyRefs.current.set(l.itemId, el);
                            else qtyRefs.current.delete(l.itemId);
                          }}
                          className="field orders-qty"
                          inputMode="numeric"
                          dir="ltr"
                          value={l.qty}
                          aria-label={`${t.cols.qty} — ${l.nameAr}`}
                          onChange={(e) => patch(l.itemId, { qty: e.target.value, checked: e.target.value.trim() !== '' || l.checked })}
                          onKeyDown={(e) => onQtyKey(e, l)}
                        />
                      </td>
                      <td>
                        <select
                          className="field orders-unit"
                          value={l.unitId}
                          aria-label={`${t.cols.unit} — ${l.nameAr}`}
                          onChange={(e) => patch(l.itemId, { unitId: Number(e.target.value), checked: true })}
                        >
                          {l.units.map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.nameAr}
                            </option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <label className="formfield">
            <span className="formfield__label">{t.notes}</span>
            <input className="field" value={notes} maxLength={500} onChange={(e) => (setNotes(e.target.value), setDirty(true))} />
          </label>
        </section>
      )}

      {error && (
        <div className="alert alert--error" role="alert">
          {error}
        </div>
      )}

      {/* Step 3 — save */}
      {supplier && (
        <div className="panel orders-savebar">
          <span className="orders-savebar__count">{fill(t.selectedCount, { count: checkedCount })}</span>
          <button type="button" className="btn btn--primary orders-big" disabled={busy} onClick={save}>
            {busy ? t.saving : t.save}
          </button>
        </div>
      )}
    </div>
  );
}
