/**
 * استلام البضاعة (فاتورة شراء) — blueprint §1.7.
 *
 * Built for someone who has never used a computer: the essentials are on
 * screen (supplier, cash/credit, invoice no, date; per line item, unit,
 * quantity, selling price, expiry) and everything else — bonus, discount,
 * tax, batch, header expenses / extra discount / notes — sits behind
 * «تفاصيل أكتر». A section that already holds a value is always shown open,
 * so nothing typed is ever hidden.
 *
 * One main action, «استلام البضاعة» (F10): save + confirm, after an in-app
 * confirm dialog. «حفظ وأكمل بعدين» (F8) keeps a draft.
 *
 * Landed cost per line is a live client-side preview only — the
 * authoritative figure is written by confirmPurchaseInvoice inside its
 * transaction, using the exact same packages/core/landedCost() function
 * against the persisted lines, not this preview.
 *
 * A supplier order can hand over a prefill (lib/purchasePrefill.ts): the
 * supplier and one line per ordered item, quantities filled.
 */

import { mixedQty } from '../../lib/units';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ItemDetail, ItemListRow, SupplierRow, WarehouseRow } from '@pharmacy/shared';
import { fromPiastres, landedCost, lineValue, parseExpiry, toAsciiDigits, toBaseUnits, todayLocal, type LandedCostLine, fromPiastresGrouped } from '@pharmacy/core';
import { ar } from '../../i18n/ar';
import { MoneyInput } from '../../components/MoneyInput';
import { ExpiryInput } from '../../components/ExpiryInput';
import { PortalAutocomplete } from '../../components/PortalAutocomplete';
import { QuickItemDialog } from '../../components/QuickItemDialog';
import { QuickSupplierDialog } from '../../components/QuickSupplierDialog';
import { ReceiveConfirmDialog } from '../../components/ReceiveConfirmDialog';
import { useToast } from '../../components/Toast';

import { useBarcodeScanner } from '../../hardware/scanner';
import { loadScannerConfig } from '../../hardware/config';
import { errorText } from '../../lib/errors';
import { usePageDirty, usePageShortcuts } from '../../lib/workspace';
import { formatShortcut } from '../../lib/shortcuts';
import { takePurchasePrefill } from '../../lib/purchasePrefill';
import { SearchInput } from '../../components/SearchInput';
import '../../styles/receive.css';

const r = ar.receive;

/** Page shortcuts. F12 = add line (kept). Not F9: it is the recommended
    scanner prefix (hardware/config.ts), so a scan would open the confirm. */
const KEY_RECEIVE = { code: 'F10' } as const;
const KEY_SAVE_LATER = { code: 'F8' } as const;
const KEY_ADD_LINE = { code: 'F12' } as const;

interface UnitOption {
  id: number;
  nameAr: string;
  factor: number;
  /** Selling price of this unit (piastres) — the purchase price is derived from it. */
  salePrice: number;
}

/** Purchase price from a unit's selling price and the pharmacist discount (settings). */
function priceFromSale(salePrice: number, discountPct: number): number | null {
  return salePrice > 0 ? Math.round((salePrice * (100 - discountPct)) / 100) : null;
}

interface DraftLine {
  key: number;
  item: ItemListRow | null;
  itemQuery: string;
  itemResults: ItemListRow[];
  unitOptions: UnitOption[];
  unitId: number | null;
  unitFactor: number;
  qtyInUnit: string;
  /** Free/bonus units — behind «تفاصيل أكتر». */
  bonusInUnit: string;
  batchNumber: string;
  expiryDate: string;
  /** Always derived: the selling price − خصم الصيدلي (settings). Never typed. */
  unitPurchasePrice: number | null;
  /** Selling price of the chosen unit (piastres) — what the pharmacist types. */
  salePrice: number | null;
  /** The selling price was typed here: on save it becomes the item's price everywhere. */
  salePriceEdited?: boolean;
  discountPct: string;
  taxPct: string;
  /** Current on-hand quantity (base units) for this item in the selected
      warehouse — null while loading/unknown. */
  qtyOnHand: number | null;
  /** «تفاصيل أكتر» opened by hand (it is also open whenever an extra holds a value). */
  showMore: boolean;
}

/** Base units, or null when the quantity would split a tablet (never throws — used while typing). */
function safeBase(qty: string, factor: number): number | null {
  const n = Number(qty);
  if (!Number.isFinite(n) || n <= 0) return null;
  try {
    return toBaseUnits(n, factor);
  } catch {
    return null;
  }
}

/** A line's value after its discount and tax (piastres), or null while incomplete. */
function lineNet(l: { item: unknown; qtyInUnit: string; unitPurchasePrice: number | null; discountPct: string; taxPct: string }): number | null {
  const qty = Number(l.qtyInUnit);
  if (!l.item || !(qty > 0) || l.unitPurchasePrice == null) return null;
  const before = lineValue(qty, l.unitPurchasePrice);
  const afterDiscount = before - Math.round((before * Number(l.discountPct || 0)) / 100);
  return afterDiscount + Math.round((afterDiscount * Number(l.taxPct || 0)) / 100);
}

/** The typed selling price differs from what the item has stored for that unit. */
function priceChanged(l: Pick<DraftLine, 'salePrice' | 'unitId' | 'unitOptions'>): boolean {
  const stored = l.unitOptions.find((u) => u.id === l.unitId)?.salePrice ?? 0;
  return l.salePrice != null && l.salePrice > 0 && l.salePrice !== stored;
}

/** Any of the hidden-by-default extras holds a value — then they are always shown. */
function hasExtras(l: DraftLine): boolean {
  const filled = (v: string) => v.trim() !== '' && Number(v) !== 0;
  return filled(l.bonusInUnit) || filled(l.discountPct) || filled(l.taxPct) || l.batchNumber.trim() !== '';
}

type LineField = 'item' | 'qty' | 'price' | 'expiry' | 'bonus';

let keySeq = 1;
const newLine = (): DraftLine => ({
  key: keySeq++,
  item: null,
  itemQuery: '',
  itemResults: [],
  unitOptions: [],
  unitId: null,
  unitFactor: 1,
  qtyInUnit: '',
  bonusInUnit: '',
  batchNumber: '',
  expiryDate: '',
  unitPurchasePrice: null,
  salePrice: null,
  discountPct: '',
  taxPct: '',
  qtyOnHand: null,
  showMore: false,
});

type Dialog = null | { kind: 'receive' } | { kind: 'discard' } | { kind: 'supplier'; name: string };

interface Props {
  onSaved: () => void;
  onCancel: () => void;
}

export function PurchaseForm({ onSaved, onCancel }: Props) {
  const { showToast } = useToast();

  const [supplierQuery, setSupplierQuery] = useState('');
  const [supplierResults, setSupplierResults] = useState<SupplierRow[]>([]);
  /** The query the current results belong to — Enter must not pick a stale result. */
  const [supplierResultsFor, setSupplierResultsFor] = useState('');
  const [supplierIndex, setSupplierIndex] = useState(0);
  const [supplier, setSupplier] = useState<SupplierRow | null>(null);
  const [supplierBalance, setSupplierBalance] = useState<number | null>(null);
  const supplierInputRef = useRef<HTMLInputElement>(null);

  const [warehouses, setWarehouses] = useState<WarehouseRow[]>([]);
  const [warehouseId, setWarehouseId] = useState<number | null>(null);
  const warehouseIdRef = useRef(warehouseId);
  warehouseIdRef.current = warehouseId;

  const [supplierInvoiceNo, setSupplierInvoiceNo] = useState('');
  const [purchaseType, setPurchaseType] = useState<'cash' | 'credit'>('credit');
  const [invoiceDate, setInvoiceDate] = useState(() => todayLocal());
  const [expenses, setExpenses] = useState<number | null>(null);
  const [extraDiscountAmt, setExtraDiscountAmt] = useState<number | null>(null);
  const [notes, setNotes] = useState('');
  const [showInvoiceMore, setShowInvoiceMore] = useState(false);

  const [lines, setLines] = useState<DraftLine[]>([newLine()]);
  const [error, setError] = useState<string | null>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const [saving, setSaving] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);

  const savedInvoiceId = useRef<number | null>(null);
  /** Blocks a second submit in the same tick, before `saving` re-renders the buttons. */
  const submitLock = useRef(false);
  /** The supplier order this invoice receives (from a prefill). */
  const [orderId, setOrderId] = useState<number | null>(null);
  const [prefillLoading, setPrefillLoading] = useState(false);

  // One stable ref per line for PortalAutocomplete's anchor (see git history).
  const itemInputRefs = useRef(new Map<number, React.RefObject<HTMLInputElement>>());
  function getItemInputRef(key: number): React.RefObject<HTMLInputElement> {
    let ref = itemInputRefs.current.get(key);
    if (!ref) {
      ref = { current: null };
      itemInputRefs.current.set(key, ref);
    }
    return ref;
  }

  const linesRef = useRef(lines);
  linesRef.current = lines;

  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [error]);

  useEffect(() => {
    if (!window.api) return;
    void window.api.warehouses.list().then((list) => {
      setWarehouses(list);
      const def = list.find((w) => w.isDefault) ?? list[0];
      if (def) setWarehouseId(def.id);
    });
  }, []);

  // The "current stock" figure is scoped to the warehouse this invoice lands
  // into — switching it must refresh every picked line.
  useEffect(() => {
    if (warehouseId == null) return;
    for (const line of linesRef.current) {
      if (line.item) loadStockForLine(line.key, line.item.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [warehouseId]);

  useEffect(() => {
    // A picked supplier shows its name in the box; that is not a search.
    if (!window.api || supplier || !supplierQuery.trim()) {
      setSupplierResults([]);
      setSupplierResultsFor('');
      return;
    }
    const q = supplierQuery;
    const t = setTimeout(() => {
      void window.api!.suppliers.search(q, 10).then((res) => {
        setSupplierResults(res);
        setSupplierResultsFor(q.trim());
        setSupplierIndex(0);
      });
    }, 120);
    return () => clearTimeout(t);
  }, [supplierQuery, supplier]);

  useEffect(() => {
    if (!supplier || !window.api) {
      setSupplierBalance(null);
      return;
    }
    void window.api.suppliers.balance(supplier.id).then(setSupplierBalance);
  }, [supplier]);

  function updateLine(key: number, patch: Partial<DraftLine>) {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  // ---- Keyboard flow: item → Enter → quantity … → Enter → next line ------
  const searchSeq = useRef(new Map<number, number>());
  const pendingSearch = useRef(new Map<number, Promise<ItemListRow[]>>());
  const [quickAdd, setQuickAdd] = useState<{ key: number; name: string; barcode?: string } | null>(null);
  // خصم الصيدلي from settings: the purchase price defaults to selling price − this %.
  const [discountPct, setDiscountPct] = useState(20);
  const discountPctRef = useRef(discountPct);
  discountPctRef.current = discountPct;
  useEffect(() => {
    void window.api?.settings.get().then((s) => setDiscountPct(s.purchaseDiscountPct));
  }, []);
  const [suggestIndex, setSuggestIndex] = useState(0);
  const [focusReq, setFocusReq] = useState<{ key: number; field: LineField } | null>(null);
  const [lineHint, setLineHint] = useState<{ key: number; text: string } | null>(null);
  useEffect(() => {
    if (!focusReq) return;
    const el = document.querySelector<HTMLElement>(`[data-line="${focusReq.key}"] [data-field="${focusReq.field}"]`);
    if (el) {
      el.focus();
      if (el instanceof HTMLInputElement) el.select();
      el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      setFocusReq(null);
    }
  }, [focusReq, lines]);

  /** The first required field still missing on a line, or null when it is complete. */
  function missingField(l: DraftLine): { field: LineField; text: string } | null {
    if (!l.item) return { field: 'item', text: ar.purchases.lines.needItem };
    if (!(Number(l.qtyInUnit) > 0) || safeBase(l.qtyInUnit, l.unitFactor) === null) return { field: 'qty', text: ar.purchases.lines.needQty };
    if (l.unitPurchasePrice === null) return { field: 'price', text: ar.purchases.lines.needPrice };
    if (!l.item.noExpiry && (!l.expiryDate || l.expiryDate <= todayLocal())) return { field: 'expiry', text: ar.purchases.lines.needExpiry };
    return null;
  }

  /** Go to the next line — reusing an empty one, else adding it — and put the cursor in its item search. */
  function nextLine(fromKey: number) {
    const all = linesRef.current;
    const idx = all.findIndex((l) => l.key === fromKey);
    const empty = all.slice(idx + 1).find((l) => l.item === null) ?? all.find((l) => l.item === null && l.key !== fromKey);
    if (empty) return setFocusReq({ key: empty.key, field: 'item' });
    const fresh = newLine();
    setLines((prev) => [...prev, fresh]);
    setFocusReq({ key: fresh.key, field: 'item' });
  }

  /** After the header: the first picked line still missing something, else the first empty line. */
  function focusFirstIncomplete() {
    const all = linesRef.current;
    for (const l of all) {
      const m = l.item ? missingField(l) : null;
      if (m) return setFocusReq({ key: l.key, field: m.field });
    }
    const empty = all.find((l) => l.item === null);
    if (empty) return setFocusReq({ key: empty.key, field: 'item' });
    nextLine(all[all.length - 1]!.key);
  }

  /** Enter anywhere in a line: complete → next line; otherwise jump to what is missing. */
  function onLineKeyDown(e: React.KeyboardEvent<HTMLDivElement>, line: DraftLine) {
    if (e.code !== 'Enter' && e.code !== 'NumpadEnter') return;
    const target = e.target as HTMLElement;
    if (target.dataset.field === 'item') return; // handled by the search box itself
    if (target.tagName === 'BUTTON') return; // «تفاصيل أكتر» / remove: Enter clicks them
    e.preventDefault();
    // The latest values, not the render this handler was created in.
    let current = linesRef.current.find((l) => l.key === line.key) ?? line;
    if (target.dataset.field === 'expiry' && target instanceof HTMLInputElement) {
      const iso = parseExpiry(target.value) ?? '';
      if (iso !== current.expiryDate) {
        current = { ...current, expiryDate: iso };
        updateLine(line.key, { expiryDate: iso });
      }
    }
    const missing = missingField(current);
    if (missing) {
      setLineHint({ key: line.key, text: missing.text });
      setFocusReq({ key: line.key, field: missing.field });
      return;
    }
    setLineHint(null);
    nextLine(line.key);
  }

  function searchItemsForLine(key: number, query: string) {
    // Typing again after a selection clears it.
    updateLine(key, { itemQuery: query, item: null, itemResults: [], qtyOnHand: null });
    setSuggestIndex(0);
    const seq = (searchSeq.current.get(key) ?? 0) + 1;
    searchSeq.current.set(key, seq);
    pendingSearch.current.delete(key);
    if (!window.api || query.trim() === '') return;
    const p = window.api.items.search(query, 10).then((results) => {
      if (searchSeq.current.get(key) === seq) updateLine(key, { itemResults: results });
      return results;
    });
    pendingSearch.current.set(key, p);
  }

  function loadStockForLine(key: number, itemId: number) {
    const wh = warehouseIdRef.current;
    if (!window.api || wh == null) return;
    void window.api.stock.sellableBatches(itemId, wh).then((batches) => {
      const total = batches.reduce((sum, b) => sum + b.qtyOnHand, 0);
      updateLine(key, { qtyOnHand: total });
    });
  }

  /** ↑/↓ through the suggestions, Enter picks (the first one by default). */
  function onItemKeyDown(e: React.KeyboardEvent<HTMLInputElement>, line: DraftLine) {
    const n = line.itemResults.length;
    if (e.code === 'ArrowDown' && n) {
      e.preventDefault();
      setSuggestIndex((i) => (i + 1) % n);
    } else if (e.code === 'ArrowUp' && n) {
      e.preventDefault();
      setSuggestIndex((i) => (i - 1 + n) % n);
    } else if (e.code === 'Enter' || e.code === 'NumpadEnter') {
      e.preventDefault();
      const pick = line.itemResults[Math.min(suggestIndex, n - 1)];
      if (pick) selectItemForLine(line.key, pick);
      else if (line.item) setFocusReq({ key: line.key, field: 'qty' });
      else if (line.itemQuery.trim()) {
        // Enter before the results came back: wait for them and take the first.
        const pending = pendingSearch.current.get(line.key);
        const seq = searchSeq.current.get(line.key);
        const name = line.itemQuery;
        if (!pending) return setQuickAdd({ key: line.key, name });
        void pending.then((results) => {
          if (searchSeq.current.get(line.key) !== seq) return;
          if (results[0]) selectItemForLine(line.key, results[0]);
          else setQuickAdd({ key: line.key, name });
        });
      }
    }
  }

  /** Units, chosen unit, selling price and derived purchase price from the item's detail. */
  function applyItemDetail(key: number, detail: ItemDetail | null, wantUnitId: number | null = null) {
    const options = detail?.units.map((u) => ({ id: u.id, nameAr: u.nameAr, factor: u.factor, salePrice: u.salePrice })) ?? [];
    // unit_id is a real foreign key to item_units — always the id resolved for this item.
    const chosen =
      (wantUnitId != null ? detail?.units.find((u) => u.id === wantUnitId) : undefined) ??
      detail?.units.find((u) => u.isDefaultSale) ??
      detail?.units[0];
    if (!chosen) return updateLine(key, { unitOptions: options });
    const salePrice = chosen.salePrice > 0 ? chosen.salePrice : null;
    updateLine(key, {
      unitOptions: options,
      unitId: chosen.id,
      unitFactor: chosen.factor,
      salePrice,
      salePriceEdited: false,
      unitPurchasePrice: priceFromSale(salePrice ?? 0, discountPctRef.current),
    });
  }

  function selectItemForLine(key: number, item: ItemListRow) {
    // A search still in flight must not reopen the list over the picked item.
    searchSeq.current.set(key, (searchSeq.current.get(key) ?? 0) + 1);
    pendingSearch.current.delete(key);
    setSuggestIndex(0);
    setLineHint(null);
    setFocusReq({ key, field: 'qty' });
    updateLine(key, {
      item,
      itemQuery: item.nameAr,
      itemResults: [],
      unitOptions: [],
      unitId: null,
      unitFactor: 1,
      qtyOnHand: null,
    });
    loadStockForLine(key, item.id);
    if (!window.api) return;
    void window.api.items.get(item.id).then((detail) => applyItemDetail(key, detail));
  }

  // ---- Supplier: search, ↑/↓/Enter, quick add ----------------------------
  function selectSupplier(s: SupplierRow, moveOn = true) {
    setSupplier(s);
    setSupplierQuery(s.nameAr);
    setSupplierResults([]);
    setSupplierResultsFor('');
    setSupplierIndex(0);
    if (moveOn) focusFirstIncomplete();
  }

  const supplierQ = supplierQuery.trim();
  /** The "add as new supplier" entry sits after the results while the name is unknown. */
  const showAddSupplier = !supplier && supplierQ !== '' && supplierResultsFor === supplierQ;
  const supplierOptionCount = supplierResults.length + (showAddSupplier ? 1 : 0);

  function onSupplierKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    const total = supplierOptionCount;
    if (e.code === 'ArrowDown' && total) {
      e.preventDefault();
      setSupplierIndex((i) => (i + 1) % total);
    } else if (e.code === 'ArrowUp' && total) {
      e.preventDefault();
      setSupplierIndex((i) => (i - 1 + total) % total);
    } else if (e.code === 'Enter' || e.code === 'NumpadEnter') {
      e.preventDefault();
      if (supplier) return focusFirstIncomplete();
      if (!supplierQ) return;
      if (supplierResultsFor === supplierQ) {
        const pick = supplierResults[supplierIndex];
        if (pick) return selectSupplier(pick);
        return setDialog({ kind: 'supplier', name: supplierQ });
      }
      // Enter before the results for this text came back: search now.
      if (!window.api) return;
      const q = supplierQ;
      void window.api.suppliers.search(q, 10).then((res) => {
        if (res[0]) selectSupplier(res[0]);
        else setDialog({ kind: 'supplier', name: q });
      });
    }
  }

  /** Enter in a header box (invoice no, date): on to the lines. */
  function onHeaderEnter(e: React.KeyboardEvent<HTMLElement>) {
    if (e.code !== 'Enter' && e.code !== 'NumpadEnter') return;
    e.preventDefault();
    if (!supplier) return supplierInputRef.current?.focus();
    focusFirstIncomplete();
  }

  // ---- Prefill from a supplier order --------------------------------------
  const [focusAfterPrefill, setFocusAfterPrefill] = useState(false);
  useEffect(() => {
    if (!focusAfterPrefill) return;
    setFocusAfterPrefill(false);
    focusFirstIncomplete();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusAfterPrefill]);

  useEffect(() => {
    // Taken in an effect (not render) so StrictMode's double render cannot
    // swallow it; the async work below is deliberately not cancelled on
    // cleanup — the second StrictMode run gets null and does nothing.
    const prefill = takePurchasePrefill();
    if (!prefill || !window.api) return;
    const api = window.api;
    setOrderId(prefill.orderId);
    if (prefill.lines.length === 0 && prefill.supplierId == null) return;
    setPrefillLoading(true);
    const fresh = prefill.lines.map((p) => ({ line: newLine(), p }));
    if (fresh.length > 0) setLines(fresh.map((f) => f.line));
    void (async () => {
      try {
        const [sup, details, settings] = await Promise.all([
          prefill.supplierId != null ? api.suppliers.get(prefill.supplierId) : Promise.resolve(null),
          Promise.all(fresh.map((f) => api.items.get(f.p.itemId))),
          api.settings.get(),
        ]);
        // The derived purchase prices below need خصم الصيدلي already loaded.
        setDiscountPct(settings.purchaseDiscountPct);
        discountPctRef.current = settings.purchaseDiscountPct;
        if (sup) selectSupplier(sup, false);
        fresh.forEach(({ line, p }, i) => {
          const detail = details[i] ?? null;
          if (!detail) return;
          updateLine(line.key, {
            item: detail,
            itemQuery: detail.nameAr,
            qtyInUnit: p.qtyInUnit != null && p.qtyInUnit > 0 ? String(p.qtyInUnit) : '',
          });
          applyItemDetail(line.key, detail, p.unitId);
          loadStockForLine(line.key, detail.id);
        });
        // Land on what is missing once the filled lines are on screen.
        if (sup) setFocusAfterPrefill(true);
        else supplierInputRef.current?.focus();
      } catch (err) {
        showToast(r.toasts.orderLoadFailed.replace('{error}', errorText(err)), 'error');
      } finally {
        setPrefillLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Barcode scan resolves straight to the item (reads event.code, rule 4).
  useBarcodeScanner(
    async (event) => {
      if (!window.api) return;
      const item = await window.api.items.findByBarcode(event.code);
      const current = linesRef.current;
      if (!item) {
        const target = current.find((l) => l.item === null) ?? current[current.length - 1]!;
        setQuickAdd({ key: target.key, name: '', barcode: event.code });
        return;
      }
      const emptyLine = current.find((l) => l.item === null);
      if (emptyLine) {
        selectItemForLine(emptyLine.key, item);
      } else {
        const line = newLine();
        setLines((prev) => [...prev, line]);
        selectItemForLine(line.key, item);
      }
    },
    {
      config: loadScannerConfig(),
      shouldIgnore: () => {
        const el = document.activeElement as HTMLElement | null;
        return el?.tagName === 'SELECT';
      },
    }
  );

  // Live preview only. Confirmed values are recomputed server-side.
  const preview = useMemo(() => {
    const inputs: LandedCostLine[] = [];
    // landedCost() throws for qty + bonus <= 0 or a split tablet — such lines
    // are left out of the preview (and rejected on save).
    const valid = lines.filter(
      (l) => l.item && safeBase(l.qtyInUnit, l.unitFactor) !== null && l.unitPurchasePrice != null
    );

    for (const l of valid) {
      const qtyBase = safeBase(l.qtyInUnit, l.unitFactor)!;
      const bonusBase = l.bonusInUnit ? safeBase(l.bonusInUnit, l.unitFactor) ?? 0 : 0;
      const beforeDiscount = lineValue(Number(l.qtyInUnit), l.unitPurchasePrice ?? 0);
      const discountAmt = Math.round((beforeDiscount * Number(l.discountPct || 0)) / 100);
      const afterDiscount = beforeDiscount - discountAmt;
      const taxAmt = Math.round((afterDiscount * Number(l.taxPct || 0)) / 100);
      const afterTax = afterDiscount + taxAmt;
      inputs.push({ lineNo: l.key, lineTotal: afterTax, qtyBase, bonusBase });
    }

    if (inputs.length === 0) return { subtotal: 0, total: 0, costs: new Map<number, number>(), packCosts: new Map<number, number>() };

    const costs = landedCost(inputs, expenses ?? 0, extraDiscountAmt ?? 0);
    const subtotal = valid.reduce((s, l) => s + lineValue(Number(l.qtyInUnit), l.unitPurchasePrice ?? 0), 0);
    const total = inputs.reduce((s, i) => s + i.lineTotal, 0) + (expenses ?? 0) - (extraDiscountAmt ?? 0);

    return {
      subtotal,
      total,
      costs: new Map(costs.map((c) => [c.lineNo, c.landedUnitCost])),
      // Cost of ONE purchased unit (e.g. one box), bonus included.
      packCosts: new Map(
        costs.map((c) => {
          const l = valid.find((x) => x.key === c.lineNo)!;
          const input = inputs.find((x) => x.lineNo === c.lineNo)!;
          const units = Number(l.qtyInUnit) + (Number(l.bonusInUnit) || 0);
          return [c.lineNo, Math.round((input.lineTotal + c.allocatedExpense - c.allocatedDiscount) / units)];
        })
      ),
    };
  }, [lines, expenses, extraDiscountAmt]);

  const pickedCount = lines.filter((l) => l.item).length;
  const afterLines = lines.reduce((sum, l) => sum + (lineNet(l) ?? 0), 0);
  const invoiceExtrasFilled = (expenses ?? 0) > 0 || (extraDiscountAmt ?? 0) > 0 || notes.trim() !== '';
  const invoiceMoreOpen = showInvoiceMore || invoiceExtrasFilled;
  const hasWork = Boolean(supplier) || pickedCount > 0;
  usePageDirty(hasWork && savedInvoiceId.current == null);

  /** Everything the server would reject, checked up front; null when the invoice can be saved. */
  function validate(): string | null {
    if (!supplier) return ar.purchases.errors.noSupplier;
    if (!warehouseId) return ar.purchases.errors.noWarehouse;
    const validLines = lines.filter((l) => l.item);
    if (validLines.length === 0) return ar.purchases.errors.noLines;
    if (validLines.some((l) => !(Number(l.qtyInUnit) > 0))) return ar.purchases.errors.qtyRequired;
    if (invoiceDate > todayLocal()) return ar.purchases.errors.futureDate;
    // A line with no price would be saved at cost 0 — pure margin forever after.
    const unpriced = validLines.find((l) => l.unitPurchasePrice === null);
    if (unpriced) return ar.purchases.errors.priceRequired.replace('{item}', unpriced.item!.nameAr);
    const pctBad = (v: string) => v.trim() !== '' && !(Number(v) >= 0 && Number(v) <= 100);
    if (validLines.some((l) => pctBad(l.discountPct) || pctBad(l.taxPct))) return ar.errors['purchase.discountInvalid'];
    const badBonus = validLines.find((l) => l.bonusInUnit.trim() !== '' && Number(l.bonusInUnit) !== 0 && safeBase(l.bonusInUnit, l.unitFactor) === null);
    if (badBonus) return ar.purchases.errors.bonusInvalid.replace('{item}', badBonus.item!.nameAr);
    const fractional = validLines.find((l) => safeBase(l.qtyInUnit, l.unitFactor) === null);
    if (fractional) {
      const unit = fractional.unitOptions.find((u) => u.id === fractional.unitId);
      return ar.errors['purchase.qtyNotWhole']
        .replace('{qty}', fractional.qtyInUnit)
        .replace('{unit}', unit?.nameAr ?? '')
        .replace('{item}', fractional.item!.nameAr);
    }
    // unitId only resolves once items.get() returns.
    if (validLines.some((l) => l.unitId == null)) return ar.purchases.errors.itemRequired;
    // Expiry drives FEFO allocation and the expiry report.
    if (validLines.some((l) => !l.item!.noExpiry && !l.expiryDate)) return ar.purchases.errors.expiryRequired;
    const expired = validLines.find((l) => !l.item!.noExpiry && l.expiryDate <= todayLocal());
    if (expired) return ar.errors['purchase.expiryPast'].replace('{item}', expired.item!.nameAr).replace('{date}', expired.expiryDate);
    if (!window.api) return ar.status.noBridge;
    return null;
  }

  /** «استلام البضاعة»: check first, then ask in the confirm dialog. */
  function requestReceive() {
    if (saving) return;
    const problem = validate();
    setError(problem);
    if (problem) return;
    setDialog({ kind: 'receive' });
  }

  /** «حفظ وأكمل بعدين»: a draft, no stock moves. */
  function saveLater() {
    if (saving) return;
    const problem = validate();
    setError(problem);
    if (problem) return;
    void submit(false);
  }

  async function submit(confirmAfterSave: boolean) {
    if (submitLock.current || !window.api || !supplier || !warehouseId) return;
    submitLock.current = true;
    setError(null);
    setSaving(true);
    const api = window.api;
    try {
      // A draft already saved by an earlier attempt (e.g. confirm failed) is
      // confirmed, not created a second time.
      let id = savedInvoiceId.current;
      if (id == null) {
        const validLines = lines.filter((l) => l.item);
        id = await api.purchases.create({
          supplierInvoiceNo: supplierInvoiceNo.trim() || `AUTO-${Date.now()}`,
          supplierId: supplier.id,
          warehouseId,
          purchaseType,
          invoiceDate,
          expenses: expenses ?? 0,
          extraDiscountAmt: extraDiscountAmt ?? 0,
          notes: notes.trim() || null,
          supplierOrderId: orderId,
          lines: validLines.map((l, i) => ({
            lineNo: i + 1,
            itemId: l.item!.id,
            unitId: l.unitId!,
            qtyInUnit: Number(l.qtyInUnit),
            bonusInUnit: l.bonusInUnit ? Number(l.bonusInUnit) : 0,
            batchNumber: l.batchNumber.trim() || null,
            expiryDate: l.item!.noExpiry ? null : l.expiryDate || null,
            unitPurchasePrice: l.unitPurchasePrice ?? 0,
            ...(l.salePriceEdited && priceChanged(l) ? { salePrice: l.salePrice! } : {}),
            discountPct: Number(l.discountPct || 0),
            taxPct: Number(l.taxPct || 0),
          })),
        });
        savedInvoiceId.current = id;
      }

      if (confirmAfterSave) {
        await api.purchases.confirm(id);
        showToast(r.toasts.received);
        // A linked supplier order is marked received by the confirm itself.
      } else {
        showToast(r.toasts.draftSaved);
      }
      setDialog(null);
      onSaved();
    } catch (err) {
      setDialog(null);
      setError(errorText(err));
    } finally {
      submitLock.current = false;
      setSaving(false);
    }
  }

  /** «+ إضافة صنف» / F12: a new line with the cursor already in its item search. */
  function addLine() {
    const fresh = newLine();
    setLines((prev) => [...prev, fresh]);
    setFocusReq({ key: fresh.key, field: 'item' });
  }

  /** Leave the form — asking first when something would be lost. */
  function requestCancel() {
    if (saving) return;
    if (hasWork && savedInvoiceId.current == null) setDialog({ kind: 'discard' });
    else onCancel();
  }

  /** Esc closes an open list first; only then does it mean "leave". */
  function onEscape() {
    if (linesRef.current.some((l) => l.itemResults.length > 0)) {
      setLines((prev) => prev.map((l) => (l.itemResults.length ? { ...l, itemResults: [] } : l)));
      return;
    }
    if (supplierResults.length > 0 || showAddSupplier) {
      setSupplierResults([]);
      setSupplierResultsFor('');
      return;
    }
    requestCancel();
  }

  const actions = useRef({ requestReceive, saveLater, addLine, onEscape });
  actions.current = { requestReceive, saveLater, addLine, onEscape };

  // While a dialog is open it owns the keyboard (its own Enter / Esc).
  const dialogOpen = dialog !== null || quickAdd !== null;
  usePageShortcuts(
    () =>
      dialogOpen
        ? []
        : [
            { id: 'cancel', code: 'Escape', run: () => actions.current.onEscape() },
            { id: 'addRow', ...KEY_ADD_LINE, run: () => actions.current.addLine() },
            { id: 'receive', ...KEY_RECEIVE, run: () => actions.current.requestReceive() },
            { id: 'saveLater', ...KEY_SAVE_LATER, run: () => actions.current.saveLater() },
          ],
    [dialogOpen]
  );

  const supplierCreated = (s: SupplierRow) => {
    setDialog(null);
    selectSupplier(s);
  };

  return (
    <div className="item-form">
      {error && (
        <div ref={errorRef} className="alert alert--error">
          {error}
        </div>
      )}
      {orderId != null && <div className="alert alert--info rcv-banner">{prefillLoading ? r.loadingOrder : r.fromOrder}</div>}

      <div className="panel">
        <div className="grid2">
          <label className="formfield field-wrap">
            <span className="formfield__label">
              {ar.purchases.supplier}
              <span className="req"> *</span>
            </span>
            <SearchInput
              ref={supplierInputRef}
              className="field"
              autoFocus
              value={supplierQuery}
              placeholder={r.supplierPlaceholder}
              onChange={(e) => {
                setSupplierQuery(e.target.value);
                setSupplier(null);
              }}
              onKeyDown={onSupplierKeyDown}
            />
            {(supplierResults.length > 0 || showAddSupplier) && (
              <ul className="autocomplete">
                {supplierResults.map((s, i) => (
                  <li key={s.id}>
                    <button
                      type="button"
                      className={i === supplierIndex ? 'autocomplete__active' : undefined}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => selectSupplier(s)}
                    >
                      <span>{s.nameAr}</span> <span dir="ltr">#{s.code}</span>
                    </button>
                  </li>
                ))}
                {showAddSupplier && (
                  <li>
                    <button
                      type="button"
                      className={
                        supplierIndex === supplierResults.length ? 'autocomplete__new autocomplete__active' : 'autocomplete__new'
                      }
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => setDialog({ kind: 'supplier', name: supplierQ })}
                    >
                      + {r.addSupplierNamed.replace('{name}', supplierQ)}
                    </button>
                  </li>
                )}
              </ul>
            )}
            {showAddSupplier && supplierResults.length === 0 && <span className="rcv-supplier-empty">{r.supplierNotFound}</span>}
            {supplier && (
              <span className="hint">
                {ar.purchases.supplierBalance}:{' '}
                <b dir="ltr">{supplierBalance === null ? '—' : fromPiastres(supplierBalance)}</b>
              </span>
            )}
          </label>

          <div className="formfield">
            <span className="formfield__label">{r.payment}</span>
            <div className="segmented rcv-payment" role="radiogroup" aria-label={r.payment}>
              {(['credit', 'cash'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  role="radio"
                  aria-checked={purchaseType === t}
                  className={purchaseType === t ? 'segmented__btn segmented__btn--active' : 'segmented__btn'}
                  onClick={() => setPurchaseType(t)}
                >
                  {t === 'cash' ? ar.purchases.cash : ar.purchases.credit}
                </button>
              ))}
            </div>
            <span className="hint">{purchaseType === 'cash' ? r.cashHint : r.creditHint}</span>
          </div>

          <label className="formfield">
            <span className="formfield__label">{ar.purchases.supplierInvoiceNo}</span>
            <input
              className="field"
              dir="ltr"
              value={supplierInvoiceNo}
              onChange={(e) => setSupplierInvoiceNo(e.target.value)}
              onKeyDown={onHeaderEnter}
            />
          </label>

          <label className="formfield">
            <span className="formfield__label">{ar.purchases.invoiceDate}</span>
            <input
              className="field"
              type="date"
              dir="ltr"
              value={invoiceDate}
              onChange={(e) => setInvoiceDate(e.target.value)}
              onKeyDown={onHeaderEnter}
            />
          </label>

          {/* One warehouse (the usual case) needs no question. */}
          {warehouses.length > 1 && (
            <label className="formfield">
              <span className="formfield__label">
                {ar.purchases.warehouse}
                <span className="req"> *</span>
              </span>
              <select className="field" value={warehouseId ?? ''} onChange={(e) => setWarehouseId(Number(e.target.value))}>
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.nameAr}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        <section className="plines" aria-label={ar.items.tabs.pricing}>
          <div className="plines__head">
            <h2 className="section-heading section-heading--inline">{ar.items.tabs.pricing}</h2>
            <span className="muted small">{ar.purchases.lines.count.replace('{n}', String(pickedCount))}</span>
          </div>

          {lines.map((line, index) => {
            const net = lineNet(line);
            const cost = preview.costs.get(line.key);
            const packCost = preview.packCosts.get(line.key);
            const unitName = line.unitOptions.find((u) => u.id === line.unitId)?.nameAr ?? '';
            const baseName = line.unitOptions.find((u) => u.factor === 1)?.nameAr ?? '';
            const extrasFilled = hasExtras(line);
            const moreOpen = line.showMore || extrasFilled;
            // The landed unit cost only says something new when bonus,
            // discounts, tax or expenses moved it off the purchase price.
            const showCost = packCost !== undefined && packCost !== line.unitPurchasePrice;
            return (
              <div
                key={line.key}
                data-line={line.key}
                className={line.item ? 'pline' : 'pline pline--empty'}
                onKeyDown={(e) => onLineKeyDown(e, line)}
              >
                <div className="pline__top">
                  <span className="pline__no">{index + 1}</span>
                  <div className="pline__item">
                    <input
                      ref={getItemInputRef(line.key)}
                      className="field"
                      placeholder={ar.purchases.lines.itemPlaceholder}
                      aria-label={ar.purchases.grid.item}
                      data-field="item"
                      value={line.itemQuery}
                      onChange={(e) => searchItemsForLine(line.key, e.target.value)}
                      onKeyDown={(e) => onItemKeyDown(e, line)}
                    />
                    <PortalAutocomplete
                      anchorRef={getItemInputRef(line.key)}
                      items={line.itemResults}
                      activeIndex={Math.min(suggestIndex, line.itemResults.length - 1)}
                      footer={
                        line.itemQuery.trim() && !line.item
                          ? { label: ar.quickItem.openNamed.replace('{name}', line.itemQuery.trim()), onClick: () => setQuickAdd({ key: line.key, name: line.itemQuery }) }
                          : null
                      }
                      getKey={(it) => it.id}
                      onSelect={(it) => selectItemForLine(line.key, it)}
                    >
                      {(it) => <span>{it.nameAr}</span>}
                    </PortalAutocomplete>
                  </div>
                  {line.item && (
                    <span className="pline__stock" title={ar.purchases.grid.currentStock}>
                      {ar.purchases.grid.currentStock}:{' '}
                      <b>{line.qtyOnHand === null ? '…' : line.qtyOnHand > 0 ? mixedQty(line.qtyOnHand, line.unitOptions) : ar.items.list.out}</b>
                    </span>
                  )}
                  <button
                    type="button"
                    className="pline__remove"
                    onClick={() => setLines((prev) => prev.filter((l) => l.key !== line.key))}
                    disabled={lines.length === 1}
                    title={ar.purchases.grid.remove}
                    aria-label={ar.purchases.grid.remove}
                  >
                    ×
                  </button>
                </div>

                <div className="pline__fields">
                  <label className="formfield">
                    <span className="formfield__label">{ar.purchases.grid.unit}</span>
                    <select
                      className="field"
                      value={line.unitId ?? ''}
                      disabled={line.unitOptions.length === 0}
                      onChange={(e) => {
                        const chosen = line.unitOptions.find((u) => u.id === Number(e.target.value));
                        if (!chosen) return;
                        // The price follows the unit (box 80 → strip 40); a typed
                        // price is carried over in proportion.
                        const sale =
                          line.salePriceEdited && line.salePrice != null
                            ? Math.round((line.salePrice * chosen.factor) / line.unitFactor)
                            : chosen.salePrice > 0
                              ? chosen.salePrice
                              : null;
                        updateLine(line.key, {
                          unitId: chosen.id,
                          unitFactor: chosen.factor,
                          salePrice: sale,
                          unitPurchasePrice: priceFromSale(sale ?? 0, discountPctRef.current),
                        });
                      }}
                    >
                      {line.unitOptions.length === 0 && <option value="">—</option>}
                      {line.unitOptions.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.factor > 1 ? `${u.nameAr} (${u.factor})` : u.nameAr}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="formfield">
                    <span className="formfield__label">
                      {ar.purchases.grid.qty}
                      <span className="req"> *</span>
                    </span>
                    <input
                      className="field"
                      dir="ltr"
                      inputMode="decimal"
                      data-field="qty"
                      value={line.qtyInUnit}
                      onChange={(e) => updateLine(line.key, { qtyInUnit: toAsciiDigits(e.target.value) })}
                    />
                  </label>
                  <label className="formfield">
                    <span className="formfield__label">
                      {ar.purchases.grid.price}
                      <span className="req"> *</span>
                    </span>
                    <MoneyInput
                      field="price"
                      value={line.salePrice}
                      onChange={(v) =>
                        updateLine(line.key, {
                          salePrice: v,
                          salePriceEdited: true,
                          unitPurchasePrice: priceFromSale(v ?? 0, discountPctRef.current),
                        })
                      }
                    />
                    {line.unitPurchasePrice != null && (
                      <span className="hint">
                        {ar.purchases.lines.purchasePrice
                          .replace('{price}', fromPiastres(line.unitPurchasePrice))
                          .replace('{pct}', String(discountPct))}
                      </span>
                    )}
                    {line.salePriceEdited && priceChanged(line) && (
                      <span className="hint">{ar.purchases.lines.priceWillUpdate}</span>
                    )}
                  </label>
                  <label className="formfield">
                    <span className="formfield__label">
                      {ar.purchases.grid.expiryDate}
                      {!line.item?.noExpiry && <span className="req"> *</span>}
                    </span>
                    <ExpiryInput
                      field="expiry"
                      disabled={Boolean(line.item?.noExpiry)}
                      value={line.item?.noExpiry ? '' : line.expiryDate}
                      onChange={(iso) => updateLine(line.key, { expiryDate: iso })}
                    />
                  </label>
                  {!extrasFilled && (
                    <button
                      type="button"
                      className="rcv-more rcv-more--line"
                      aria-expanded={moreOpen}
                      onClick={() => {
                        updateLine(line.key, { showMore: !moreOpen });
                        if (!moreOpen) setFocusReq({ key: line.key, field: 'bonus' });
                      }}
                    >
                      {moreOpen ? `▴ ${r.lessDetails}` : `▾ ${r.moreDetails}`}
                    </button>
                  )}
                </div>

                {moreOpen && (
                  <div className="pline__fields rcv-extra">
                    <label className="formfield">
                      <span className="formfield__label">{ar.purchases.grid.bonus}</span>
                      <input
                        className="field"
                        dir="ltr"
                        inputMode="decimal"
                        placeholder="0"
                        data-field="bonus"
                        value={line.bonusInUnit}
                        onChange={(e) => updateLine(line.key, { bonusInUnit: toAsciiDigits(e.target.value) })}
                      />
                    </label>
                    <label className="formfield">
                      <span className="formfield__label">{ar.purchases.grid.discount}</span>
                      <input
                        className="field"
                        dir="ltr"
                        inputMode="decimal"
                        placeholder="0"
                        value={line.discountPct}
                        onChange={(e) => updateLine(line.key, { discountPct: toAsciiDigits(e.target.value) })}
                      />
                    </label>
                    <label className="formfield">
                      <span className="formfield__label">{ar.purchases.grid.tax}</span>
                      <input
                        className="field"
                        dir="ltr"
                        inputMode="decimal"
                        placeholder="0"
                        value={line.taxPct}
                        onChange={(e) => updateLine(line.key, { taxPct: toAsciiDigits(e.target.value) })}
                      />
                    </label>
                    <label className="formfield">
                      <span className="formfield__label">{ar.purchases.grid.batchNumber}</span>
                      <input
                        className="field"
                        dir="ltr"
                        value={line.batchNumber}
                        onChange={(e) => updateLine(line.key, { batchNumber: e.target.value })}
                      />
                    </label>
                  </div>
                )}

                {lineHint?.key === line.key && <div className="pline__hint">{lineHint.text}</div>}
                {line.item && (
                  <div className="pline__foot">
                    <span>
                      {showCost && (
                        <>
                          {ar.purchases.lines.unitCost.replace('{unit}', unitName)}:{' '}
                          <b dir="ltr">{fromPiastres(packCost!)}</b>
                          {line.unitFactor > 1 && cost !== undefined && (
                            <span className="muted">
                              {' '}
                              · {ar.purchases.lines.baseCost.replace('{base}', baseName)}: <span dir="ltr">{fromPiastresGrouped(cost)}</span>
                            </span>
                          )}
                        </>
                      )}
                    </span>
                    <span className="pline__total">
                      {ar.purchases.lines.lineTotal}: <b dir="ltr">{net !== null ? fromPiastres(net) : '—'}</b>
                    </span>
                  </div>
                )}
              </div>
            );
          })}

          <div className="plines__actions">
            <button type="button" className="btn plines__add" onClick={() => actions.current.addLine()}>
              + {ar.purchases.lines.add}
            </button>
            <span className="muted small">{r.enterTip}</span>
          </div>
        </section>

        {!invoiceExtrasFilled && (
          <button
            type="button"
            className="rcv-more"
            aria-expanded={invoiceMoreOpen}
            onClick={() => setShowInvoiceMore((v) => !v)}
          >
            {invoiceMoreOpen ? `▴ ${r.lessDetails}` : `▾ ${r.moreDetails}`}
            <span className="rcv-more__hint">({r.invoiceMoreHint})</span>
          </button>
        )}
        {invoiceMoreOpen && (
          <div className="grid2">
            <label className="formfield">
              <span className="formfield__label">{ar.purchases.expenses}</span>
              <MoneyInput value={expenses} onChange={setExpenses} />
            </label>
            <label className="formfield">
              <span className="formfield__label">{ar.purchases.extraDiscountAmt}</span>
              <MoneyInput value={extraDiscountAmt} onChange={setExtraDiscountAmt} />
            </label>
            <label className="formfield span2">
              <span className="formfield__label">{ar.purchases.notes}</span>
              <input className="field" value={notes} onChange={(e) => setNotes(e.target.value)} />
            </label>
          </div>
        )}

        {/* The breakdown only when something sits between the lines and the total. */}
        {(preview.subtotal !== afterLines || invoiceExtrasFilled) && (
          <div className="psummary">
            <div>
              <span>{ar.purchases.lines.gross}</span>
              <b dir="ltr">{fromPiastresGrouped(preview.subtotal)}</b>
            </div>
            <div>
              <span>{ar.purchases.lines.afterLines}</span>
              <b dir="ltr">{fromPiastresGrouped(afterLines)}</b>
            </div>
            {(expenses ?? 0) > 0 && (
              <div>
                <span>{ar.purchases.expenses}</span>
                <b dir="ltr">+{fromPiastres(expenses ?? 0)}</b>
              </div>
            )}
            {(extraDiscountAmt ?? 0) > 0 && (
              <div>
                <span>{ar.purchases.extraDiscountAmt}</span>
                <b dir="ltr">−{fromPiastres(extraDiscountAmt ?? 0)}</b>
              </div>
            )}
            <div className="psummary__total">
              <span>{ar.purchases.total}</span>
              <b dir="ltr">{fromPiastresGrouped(preview.total)}</b>
            </div>
          </div>
        )}
      </div>

      {/* Always in view: what the invoice comes to, and the one thing to do with it. */}
      <div className="form-savebar">
        <div className="form-savebar__sum">
          <span className="form-savebar__label">{ar.purchases.total}</span>
          <b dir="ltr">
            {fromPiastresGrouped(preview.total)} <small>{ar.common.currency}</small>
          </b>
          <span className="form-savebar__hint">{r.savebarHint}</span>
        </div>
        <div className="form-savebar__actions rcv-savebar__actions">
          <button type="button" className="btn btn--sm" onClick={requestCancel} disabled={saving}>
            <span>{r.cancel}</span>
            <span className="btn__badge btn__badge--muted" dir="ltr">
              Esc
            </span>
          </button>
          <button type="button" className="btn btn--sm" onClick={saveLater} disabled={saving}>
            <span>{r.saveLater}</span>
            <span className="btn__badge btn__badge--muted" dir="ltr">
              {formatShortcut(KEY_SAVE_LATER)}
            </span>
          </button>
          <button type="button" className="btn btn--primary rcv-receive" onClick={requestReceive} disabled={saving || prefillLoading}>
            <span>{r.receive}</span>
            <span className="btn__badge" dir="ltr">
              {formatShortcut(KEY_RECEIVE)}
            </span>
          </button>
        </div>
      </div>

      {dialog?.kind === 'receive' && (
        <ReceiveConfirmDialog
          title={r.confirm.title}
          confirmLabel={r.confirm.yes}
          cancelLabel={r.confirm.back}
          busy={saving}
          onConfirm={() => void submit(true)}
          onCancel={() => setDialog(null)}
        >
          <dl className="rcv-summary">
            <div>
              <dt>{r.confirm.supplier}</dt>
              <dd>{supplier?.nameAr ?? '—'}</dd>
            </div>
            <div>
              <dt>{r.confirm.items}</dt>
              <dd>{pickedCount}</dd>
            </div>
            <div>
              <dt>{r.confirm.payment}</dt>
              <dd>{purchaseType === 'cash' ? ar.purchases.cash : ar.purchases.credit}</dd>
            </div>
            <div className="rcv-summary__total">
              <dt>{r.confirm.total}</dt>
              <dd dir="ltr">
                {fromPiastresGrouped(preview.total)} <small>{ar.common.currency}</small>
              </dd>
            </div>
          </dl>
          <p className="rcv-dialog__body">{r.confirm.body}</p>
        </ReceiveConfirmDialog>
      )}

      {dialog?.kind === 'discard' && (
        <ReceiveConfirmDialog
          title={r.discard.title}
          confirmLabel={r.discard.yes}
          cancelLabel={r.discard.back}
          danger
          onConfirm={() => {
            setDialog(null);
            onCancel();
          }}
          onCancel={() => setDialog(null)}
        >
          <p className="rcv-dialog__body">{r.discard.body}</p>
        </ReceiveConfirmDialog>
      )}

      {dialog?.kind === 'supplier' && (
        <QuickSupplierDialog
          initialName={dialog.name}
          onCreated={supplierCreated}
          onClose={() => {
            setDialog(null);
            supplierInputRef.current?.focus();
          }}
        />
      )}

      {quickAdd && (
        <QuickItemDialog
          initialName={quickAdd.name}
          initialBarcode={quickAdd.barcode}
          onClose={() => {
            const key = quickAdd.key;
            setQuickAdd(null);
            setFocusReq({ key, field: 'item' });
          }}
          onCreated={(item) => {
            const key = quickAdd.key;
            setQuickAdd(null);
            selectItemForLine(key, item);
          }}
        />
      )}
    </div>
  );
}
