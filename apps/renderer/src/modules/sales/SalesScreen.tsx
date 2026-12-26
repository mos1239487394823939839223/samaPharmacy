/**
 * فواتير المبيعات — the till.
 *
 * Scan or search → the item lands in the cart in its default sale unit
 * (usually the box); the pharmacist can switch any line to strip or tablet.
 * Prices come from the item's units; the server re-reads them on checkout
 * (the renderer is never trusted for a price). Checkout is ONE call
 * (sales.checkout) — create and confirm in a single transaction — so a failed
 * sale leaves nothing behind.
 *
 * Keyboard only (rule 12): F2 search, F3 alternatives, F4 cash/credit,
 * F6 per-line discount, F8 hold, F12 pay, Ctrl+P reprint, Esc clears the
 * search. Each key is shown as a badge on its control. Shortcuts read
 * event.code (rule 4).
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { mixedQty } from '../../lib/units';
import type {
  AlternativeRow,
  CustomerRow,
  HeldInvoiceRow,
  InsuranceCompanyRow,
  ItemListRow,
  PharmacySettings,
  PrescriptionInput,
} from '@pharmacy/shared';
import { addDays, fromPiastres, lineValue, toAsciiDigits, toBaseUnits, toPiastres, todayLocal, fromPiastresGrouped } from '@pharmacy/core';
import { ar } from '../../i18n/ar';
import { Stat } from '../../components/Stat';
import { useToast } from '../../components/Toast';
import { useBarcodeScanner } from '../../hardware/scanner';
import { loadScannerConfig } from '../../hardware/config';
import { EmptyState } from '../../components/EmptyState';
import { MoneyInput } from '../../components/MoneyInput';

import { errorCode, errorText } from '../../lib/errors';
import { PrescriptionDialog } from '../../components/PrescriptionDialog';
import { usePageDirty, usePageShortcuts, useRefreshOnActivate, useWorkspace } from '../../lib/workspace';
import { useItemUpdated } from '../../lib/itemEvents';
import { ShortageButton, useShortageItems } from '../../components/ShortageDialog';
import { QuickItemDialog } from '../../components/QuickItemDialog';
import { SearchInput } from '../../components/SearchInput';
import '../../styles/sales.css';

interface UnitOption {
  id: number;
  nameAr: string;
  factor: number;
  salePrice: number;
}

interface CartLine {
  key: number;
  item: ItemListRow;
  units: UnitOption[];
  unitId: number;
  /** Raw text while typing — parsed only for math and submit. */
  qty: string;
  /** Flat line discount in EGP as typed. */
  discountEgp: string;
  /** Sellable base units in this warehouse, for the "available" column. */
  availableBase: number;
  /** Earliest sellable expiry, for the near-expiry warning (BR-2). */
  nearestExpiry: string | null;
  requiresPrescription: boolean;
}

function parseQty(text: string): number {
  const n = Number(toAsciiDigits(text));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Piastres from a possibly partial EGP string, never throwing (re-renders on every keystroke). */
function parseDiscountPiastres(text: string): number {
  const trimmed = toAsciiDigits(text).trim();
  if (trimmed === '') return 0;
  try {
    return Math.max(toPiastres(trimmed), 0);
  } catch {
    return 0;
  }
}

function unitOf(line: CartLine): UnitOption {
  return line.units.find((u) => u.id === line.unitId) ?? line.units[0]!;
}

/** Line values exactly as the server will compute them (integer piastres). */
function lineMoney(line: CartLine) {
  const unit = unitOf(line);
  const before = lineValue(parseQty(line.qty), unit.salePrice);
  const discount = Math.min(parseDiscountPiastres(line.discountEgp), before);
  return { unit, before, discount, after: before - discount };
}

/** Whole base units, or null when the quantity would split a tablet. */
function lineBase(line: CartLine): number | null {
  try {
    return toBaseUnits(parseQty(line.qty), unitOf(line).factor);
  } catch {
    return null;
  }
}

let keySeq = 1;

/** The key that does this, shown on the control itself (F-keys are read from event.code). */
function KeyBadge({ k }: { k: string }) {
  return (
    <kbd className="sales__key" dir="ltr">
      {k}
    </kbd>
  );
}

export function SalesScreen() {
  const [warehouseId, setWarehouseId] = useState<number | null>(null);
  const [warehouseName, setWarehouseName] = useState('');
  const [settings, setSettings] = useState<PharmacySettings | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<ItemListRow[]>([]);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [invoiceType, setInvoiceType] = useState<'cash' | 'credit'>('cash');
  const [tendered, setTendered] = useState<number | null>(null);
  /** Insured sale (spec M6): a cash invoice where the company pays its share. */
  const [companies, setCompanies] = useState<InsuranceCompanyRow[]>([]);
  const [insurance, setInsurance] = useState<{ companyId: number; memberNo: string; approvalNo: string } | null>(null);
  const [excludedIds, setExcludedIds] = useState<Set<number>>(new Set());
  const [customer, setCustomer] = useState<CustomerRow | null>(null);
  const [customerQuery, setCustomerQuery] = useState('');
  const [customerResults, setCustomerResults] = useState<CustomerRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const { showToast } = useToast();
  const [saving, setSaving] = useState(false);
  /** The last invoice paid on this page — «طباعة آخر فاتورة» / Ctrl+P. */
  const [lastInvoiceId, setLastInvoiceId] = useState<number | null>(null);
  /** BR-7: prescription for the scheduled items in this cart. */
  const [prescription, setPrescription] = useState<PrescriptionInput | null>(null);
  const [askPrescription, setAskPrescription] = useState(false);
  const [alternatives, setAlternatives] = useState<{ item: ItemListRow; rows: AlternativeRow[] } | null>(null);
  const [heldList, setHeldList] = useState<HeldInvoiceRow[] | null>(null);
  /** Set when the prescription dialog was opened by a checkout — the sale continues once it is filled. */
  const continueAfterRx = useRef(false);

  /** The query `results` belong to — Enter trusts results only for the text on screen. */
  const [resultsFor, setResultsFor] = useState('');
  /** Per-line discount column: hidden by default (F6), shown anyway when a line has one. */
  const [showDiscount, setShowDiscount] = useState(false);
  /** Big «تم البيع» confirmation, cleared after a few seconds. */
  const [done, setDone] = useState<{ serial: number; change: number | null; customer: string | null } | null>(null);

  const searchRef = useRef<HTMLInputElement>(null);
  const queryRef = useRef(query);
  queryRef.current = query;
  const searchSeq = useRef(0);
  /** An Enter-pick is resolving — a second Enter must not add the item twice. */
  const picking = useRef(false);
  const debounce = useRef<ReturnType<typeof setTimeout>>();
  const customerDebounce = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => {
    if (!window.api) return;
    void window.api.warehouses.list().then((list) => {
      const def = list.find((w) => w.isDefault) ?? list[0];
      if (def) {
        setWarehouseId(def.id);
        setWarehouseName(def.nameAr);
      }
    });
    void window.api.settings.get().then(setSettings);
    void window.api.insurance.companies().then(setCompanies).catch(() => undefined);
  }, []);

  useEffect(() => searchRef.current?.focus(), []);

  /** Build a cart line for an item: its sellable units, stock and nearest expiry in this warehouse. */
  async function buildLine(
    item: ItemListRow,
    preset?: { unitId: number; qtyInUnit: number; discountAmt: number }
  ): Promise<CartLine | null> {
    if (!window.api || warehouseId == null) return null;
    const [detail, batches] = await Promise.all([
      window.api.items.get(item.id),
      window.api.stock.sellableBatches(item.id, warehouseId),
    ]);
    // Only units still for sale — a retired unit stays in history, not on the till.
    const units: UnitOption[] = (detail?.units ?? [])
      .filter((u) => u.allowSale)
      .map((u) => ({ id: u.id, nameAr: u.nameAr, factor: u.factor, salePrice: u.salePrice }))
      .sort((a, b) => b.factor - a.factor);
    const defaultUnit =
      units.find((u) => u.id === preset?.unitId) ?? detail?.units.find((u) => u.isDefaultSale && u.allowSale) ?? units[0];
    if (!defaultUnit) {
      setError(ar.sales.errors.noSellableUnit.replace('{item}', item.nameAr));
      return null;
    }
    return {
      key: keySeq++,
      item: detail ?? item,
      units,
      unitId: defaultUnit.id,
      qty: String(preset?.qtyInUnit ?? 1),
      discountEgp: preset?.discountAmt ? fromPiastres(preset.discountAmt) : '',
      availableBase: batches.reduce((s, b) => s + b.qtyOnHand, 0),
      nearestExpiry: batches.map((b) => b.expiryDate).filter((d): d is string => Boolean(d)).sort()[0] ?? null,
      requiresPrescription: Boolean(detail?.requiresPrescription),
    };
  }

  const { openItem, openScreen } = useWorkspace();

  // Guide the cashier: no open shift (cash would not reach the drawer), or
  // an empty shelf (nothing to sell yet). Re-checked whenever the page shows.
  const [nudge, setNudge] = useState<{ noShift: boolean; noStock: boolean }>({ noShift: false, noStock: false });
  function checkReadiness() {
    if (!window.api || warehouseId == null) return;
    void Promise.all([window.api.shifts.getOpen(warehouseId), window.api.valuation.get(warehouseId)])
      .then(([shift, value]) => setNudge({ noShift: !shift, noStock: value.totals.items === 0 }))
      .catch(() => undefined);
  }
  useEffect(checkReadiness, [warehouseId]);
  useRefreshOnActivate(checkReadiness);
  const shortageItems = useShortageItems();

  // An item edited on its own page (from this invoice or anywhere else):
  // rebuild its lines with the saved name, units and prices, keeping what
  // the cashier already chose (unit, quantity, discount).
  useItemUpdated((itemId) => {
    const affected = cart.filter((l) => l.item.id === itemId);
    if (affected.length === 0) return;
    void Promise.all(
      affected.map(async (l) => {
        const fresh = await buildLine(l.item, { unitId: l.unitId, qtyInUnit: parseQty(l.qty) || 1, discountAmt: lineMoney(l).discount });
        return fresh ? { ...fresh, key: l.key, qty: l.qty, discountEgp: l.discountEgp } : l;
      })
    ).then((updated) => {
      const byKey = new Map(updated.map((l) => [l.key, l]));
      setCart((prev) => prev.map((l) => byKey.get(l.key) ?? l));
    });
  });

  /**
   * Add an item. Picked by hand (Enter / click) the cursor goes to its
   * quantity, and Enter there comes back to the search for the next item;
   * a scan keeps the cursor in the search so box after box can be scanned.
   */
  async function addItemToCart(item: ItemListRow, opts: { focusQty?: boolean } = {}) {
    setError(null);
    const typed = queryRef.current;
    const line = await buildLine(item);
    if (!line) return;
    setDone(null); // the next customer has started
    let targetKey = line.key;
    setCart((prev) => {
      const existing = prev.find((l) => l.item.id === item.id && l.unitId === line.unitId);
      if (existing) {
        targetKey = existing.key;
        return prev.map((l) => (l === existing ? { ...l, qty: String(parseQty(l.qty) + 1) } : l));
      }
      return [...prev, line];
    });
    // Clear the search only if nothing new was typed while the line loaded —
    // the next item's name must not be wiped. A search still in flight for the
    // picked text must not reopen the list.
    const untouched = queryRef.current === typed;
    if (untouched) {
      searchSeq.current++;
      if (debounce.current) clearTimeout(debounce.current);
      setQuery('');
      setResults([]);
      setResultsFor('');
      setActiveResult(0);
    }
    setAlternatives(null);
    if (opts.focusQty && untouched) setFocusQtyKey(targetKey);
    else searchRef.current?.focus();
  }

  // Focus the quantity of the line just added (after it is on screen).
  const [focusQtyKey, setFocusQtyKey] = useState<number | null>(null);
  const [activeResult, setActiveResult] = useState(0);
  const [quickAdd, setQuickAdd] = useState<{ name: string; barcode?: string } | null>(null);
  useEffect(() => setActiveResult(0), [query]);
  useEffect(() => {
    if (focusQtyKey == null) return;
    const el = document.querySelector<HTMLInputElement>(`[data-qty="${focusQtyKey}"]`);
    if (el) {
      el.focus();
      el.select();
      setFocusQtyKey(null);
    }
  }, [focusQtyKey, cart]);
  const [focusDiscountKey, setFocusDiscountKey] = useState<number | null>(null);
  useEffect(() => {
    if (focusDiscountKey == null) return;
    const el = document.querySelector<HTMLInputElement>(`[data-discount="${focusDiscountKey}"]`);
    if (el) {
      el.focus();
      el.select();
      setFocusDiscountKey(null);
    }
  }, [focusDiscountKey, cart, showDiscount]);
  // A line that already carries a discount (typed, or from a resumed held
  // invoice) keeps the column on screen — a hidden discount would surprise.
  const discountVisible = showDiscount || cart.some((l) => l.discountEgp.trim() !== '');

  /** Enter in a line's quantity or discount: back to the search for the next item. */
  function lineEnter(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.code !== 'Enter' && e.code !== 'NumpadEnter') return;
    e.preventDefault();
    searchRef.current?.focus();
  }

  // A scan resolves the barcode and adds a line (hardware doc §1.4).
  useBarcodeScanner(
    async (event) => {
      if (!window.api) return;
      const item = await window.api.items.findByBarcode(event.code);
      if (item) await addItemToCart(item);
      // An unknown box: add it as a new item right here, barcode filled in.
      else setQuickAdd({ name: '', barcode: event.code });
    },
    {
      config: loadScannerConfig(),
      shouldIgnore: () => (document.activeElement as HTMLElement | null)?.tagName === 'SELECT',
    }
  );

  /**
   * Run the item search now. Only the newest search may land: an older,
   * slower response must never replace newer results or reopen the list
   * after a pick (every keystroke and every pick bumps `searchSeq`).
   */
  function runSearch(q: string): Promise<{ rows: ItemListRow[]; current: boolean }> {
    const seq = ++searchSeq.current;
    return window.api!.items.search(q, 10).then((rows) => {
      // A typed name: what is on the shelf first (Enter picks the top row).
      // A typed code/barcode keeps the exact match on top.
      const ordered = /^\d+$/.test(toAsciiDigits(q.trim()))
        ? rows
        : [...rows.filter((r) => (r.stockBase ?? 1) > 0), ...rows.filter((r) => (r.stockBase ?? 1) <= 0)];
      const current = searchSeq.current === seq;
      if (current) {
        setResults(ordered);
        setResultsFor(q);
      }
      return { rows: ordered, current };
    });
  }

  useEffect(() => {
    if (debounce.current) clearTimeout(debounce.current);
    searchSeq.current++; // whatever is in flight is for older text now
    if (!window.api || !query.trim()) {
      setResults([]);
      setResultsFor('');
      return;
    }
    debounce.current = setTimeout(() => void runSearch(query).catch(() => undefined), 120);
    return () => {
      if (debounce.current) clearTimeout(debounce.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  /**
   * Enter in the search box. Results already on screen for this exact text:
   * take the highlighted one. Otherwise (Enter came before the debounce or
   * the reply) search right now and take the first hit — «صنف جديد» opens
   * only when the search truly finds nothing.
   */
  async function searchEnter() {
    if (picking.current) return;
    const q = query;
    if (!q.trim()) return;
    if (resultsFor === q && results.length > 0) {
      const pick = results[Math.min(activeResult, results.length - 1)]!;
      picking.current = true;
      try {
        await addItemToCart(pick, { focusQty: true });
      } finally {
        picking.current = false;
      }
      return;
    }
    if (resultsFor === q) {
      setQuickAdd({ name: q });
      return;
    }
    if (debounce.current) clearTimeout(debounce.current);
    if (!window.api) return;
    picking.current = true;
    try {
      const { rows, current } = await runSearch(q);
      // The text changed (or something was picked) while we waited: that
      // newer input wins, this Enter is void.
      if (!current || queryRef.current !== q) return;
      if (rows[0]) await addItemToCart(rows[0], { focusQty: true });
      else setQuickAdd({ name: q });
    } catch (err) {
      setError(errorText(err));
    } finally {
      picking.current = false;
    }
  }

  useEffect(() => {
    if (!window.api || !customerQuery.trim()) {
      setCustomerResults([]);
      return;
    }
    if (customerDebounce.current) clearTimeout(customerDebounce.current);
    customerDebounce.current = setTimeout(() => {
      void window.api!.customers.search(customerQuery, 10).then(setCustomerResults);
    }, 120);
    return () => {
      if (customerDebounce.current) clearTimeout(customerDebounce.current);
    };
  }, [customerQuery]);

  function selectInvoiceType(next: 'cash' | 'credit' | 'insurance') {
    if (next === 'insurance') {
      setInvoiceType('cash');
      setCustomer(null);
      if (!insurance && companies[0]) void chooseCompany(companies[0].id);
      return;
    }
    setInsurance(null);
    setInvoiceType(next);
    if (next === 'cash') {
      setCustomer(null);
      setCustomerQuery('');
      setCustomerResults([]);
    } else {
      setTendered(null);
    }
  }

  async function chooseCompany(companyId: number) {
    setInsurance((prev) => ({ companyId, memberNo: prev?.memberNo ?? '', approvalNo: prev?.approvalNo ?? '' }));
    const excluded = await window.api!.insurance.exclusions(companyId).catch(() => []);
    setExcludedIds(new Set(excluded.map((e) => e.itemId)));
  }

  function selectCustomer(c: CustomerRow) {
    setCustomer(c);
    setCustomerQuery('');
    setCustomerResults([]);
  }

  function updateLine(key: number, patch: Partial<CartLine>) {
    setCart((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  function removeLine(key: number) {
    setCart((prev) => prev.filter((l) => l.key !== key));
  }

  const totals = useMemo(
    () =>
      cart.reduce(
        (acc, l) => {
          const m = lineMoney(l);
          acc.subtotal += m.before;
          acc.total += m.after;
          return acc;
        },
        { subtotal: 0, total: 0 }
      ),
    [cart]
  );

  // Same split the server applies: coverage % of the lines the company
  // covers, capped per invoice, never above the total.
  const company = insurance ? companies.find((c) => c.id === insurance.companyId) ?? null : null;
  const insuranceShare = (() => {
    if (!company) return 0;
    const covered = cart.filter((l) => !excludedIds.has(l.item.id)).reduce((s, l) => s + lineMoney(l).after, 0);
    let share = Math.round((covered * company.coveragePct) / 100);
    if (company.maxPerInvoice != null) share = Math.min(share, company.maxPerInvoice);
    return Math.max(0, Math.min(share, totals.total));
  })();
  const patientPays = totals.total - insuranceShare;
  const change = tendered !== null ? tendered - patientPays : 0;
  const nearExpiryLimit = settings ? addDays(todayLocal(), settings.expiryBucketDays.d30) : null;

  // A ref, not the `saving` state: F12 held down repeats faster than React
  // re-renders, and the state check let the same cart be charged twice.
  const submitLock = useRef(false);

  async function checkout() {
    if (saving || submitLock.current) return;
    setError(null);
    if (!warehouseId) return setError(ar.sales.errors.noWarehouse);
    if (cart.length === 0) return setError(ar.sales.errors.noLines);
    if (cart.some((l) => parseQty(l.qty) <= 0)) return setError(ar.sales.errors.invalidQty);
    const fractional = cart.find((l) => lineBase(l) === null);
    if (fractional) {
      return setError(
        ar.errors['sale.qtyNotWhole'].replace('{qty}', fractional.qty).replace('{unit}', unitOf(fractional).nameAr)
      );
    }
    const badDiscount = cart.find((l) => {
      const text = l.discountEgp.trim();
      if (!text) return false;
      try {
        const d = toPiastres(text);
        return d < 0 || d > lineMoney(l).before;
      } catch {
        return true;
      }
    });
    if (badDiscount) {
      return setError(ar.sales.errors.discountInvalid.replace('{item}', badDiscount.item.nameAr));
    }
    if (company?.requiresApprovalNo && !insurance?.approvalNo.trim()) {
      return setError(ar.errors['insurance.approvalRequired'].replace('{company}', company.nameAr));
    }
    if (invoiceType === 'cash' && tendered !== null && tendered < patientPays) {
      return setError(ar.sales.errors.insufficientPaid);
    }
    if (invoiceType === 'credit' && !customer) return setError(ar.sales.errors.noCustomer);
    if (!window.api) return setError(ar.status.noBridge);
    // BR-7: a scheduled item cannot leave without a prescription — ask now.
    if (cart.some((l) => l.item.scheduleClass !== 'none') && !prescription) {
      setAskPrescription(true);
      return;
    }

    // Only the lines being paid for are cleared afterwards — an item scanned
    // while the save is in flight stays in the cart for the next customer.
    const submitted = new Set(cart.map((l) => l.key));
    // For the confirmation: what the cashier hands back, as shown on screen.
    const changeDue = invoiceType === 'cash' && tendered !== null ? tendered - patientPays : null;
    const creditCustomer = invoiceType === 'credit' ? customer?.name ?? null : null;
    submitLock.current = true;
    setSaving(true);
    try {
      const invoiceId = await window.api.sales.checkout(invoiceInput());
      const invoice = await window.api.sales.get(invoiceId);
      // Large and obvious, but not a dialog: focus stays in the search so the
      // next customer's first box can be scanned straight away.
      setDone({ serial: invoice?.serial ?? invoiceId, change: changeDue, customer: creditCustomer });
      setLastInvoiceId(invoiceId);
      setCart((prev) => prev.filter((l) => !submitted.has(l.key)));
      setTendered(null);
      setCustomer(null);
      setPrescription(null);
      setInsurance(null);
      setInvoiceType('cash');
      searchRef.current?.focus();
      // Printing happens after the sale committed and never blocks the till
      // (rule 10): a printer fault is a toast, the sale is already safe.
      if (settings?.printer.mode !== 'none' && settings?.printer.autoPrint) {
        window.api.print.receipt(invoiceId).catch((err) => {
          if (errorCode(err) !== 'print.notConfigured') showToast(ar.till.printFailed, 'error');
        });
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      submitLock.current = false;
      setSaving(false);
    }
  }

  function invoiceInput() {
    return {
      warehouseId: warehouseId!,
      invoiceType,
      customerId: invoiceType === 'credit' ? customer!.id : null,
      cashTendered: invoiceType === 'cash' ? tendered : null,
      insurance: insurance
        ? { companyId: insurance.companyId, memberNo: insurance.memberNo.trim() || null, approvalNo: insurance.approvalNo.trim() || null }
        : null,
      prescription: cart.some((l) => l.item.scheduleClass !== 'none') ? prescription : null,
      lines: cart.map((l, i) => ({
        lineNo: i + 1,
        itemId: l.item.id,
        unitId: l.unitId,
        qtyInUnit: parseQty(l.qty),
        discountAmt: lineMoney(l).discount,
      })),
    };
  }

  /** F8 — park the invoice while the customer fetches money; resume it later. */
  async function hold() {
    if (!window.api || !warehouseId || cart.length === 0 || saving || submitLock.current) return;
    setError(null);
    submitLock.current = true;
    setSaving(true);
    try {
      const id = await window.api.sales.hold(invoiceInput());
      const invoice = await window.api.sales.get(id);
      showToast(ar.till.heldSaved.replace('{serial}', String(invoice?.serial ?? id)));
      setCart([]);
      setTendered(null);
      setCustomer(null);
      setPrescription(null);
      setInsurance(null);
      setInvoiceType('cash');
    } catch (err) {
      setError(errorText(err));
    } finally {
      submitLock.current = false;
      setSaving(false);
    }
  }

  async function showHeld() {
    if (!window.api || !warehouseId) return;
    setHeldList(await window.api.sales.held(warehouseId));
  }

  async function resume(row: HeldInvoiceRow) {
    if (!window.api) return;
    setHeldList(null);
    setError(null);
    try {
      const held = await window.api.sales.resume(row.id);
      const lines: CartLine[] = [];
      for (const l of held.lines) {
        const item = await window.api.items.get(l.itemId);
        if (!item) continue;
        const line = await buildLine(item, l);
        if (line) lines.push(line);
      }
      setCart((prev) => [...prev, ...lines]);
      setInvoiceType(held.invoiceType);
      if (held.customerId) {
        const c = await window.api.customers.get(held.customerId);
        if (c) setCustomer(c);
      }
      if (held.prescription) setPrescription(held.prescription);
      if (held.insurance) {
        await chooseCompany(held.insurance.companyId);
        setInsurance({
          companyId: held.insurance.companyId,
          memberNo: held.insurance.memberNo ?? '',
          approvalNo: held.insurance.approvalNo ?? '',
        });
      }
    } catch (err) {
      setError(errorText(err));
    }
  }

  /** F3 — items with the same active ingredient: in stock first, then cheapest. */
  async function showAlternatives() {
    if (!window.api || !warehouseId) return;
    const target = results[0] ?? cart[cart.length - 1]?.item;
    if (!target) return;
    setAlternatives({ item: target, rows: await window.api.items.alternatives(target.id, warehouseId) });
  }

  // The confirmation stays long enough to read the change aloud, then goes.
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(null), 6000);
    return () => clearTimeout(t);
  }, [done]);

  /** F6 — show the per-line discount and jump into the last line's; again to hide it. */
  function toggleDiscount() {
    if (showDiscount) {
      setShowDiscount(false);
      searchRef.current?.focus();
      return;
    }
    setShowDiscount(true);
    const last = cart[cart.length - 1];
    if (last) setFocusDiscountKey(last.key);
  }

  useEffect(() => {
    if (prescription && continueAfterRx.current) {
      continueAfterRx.current = false;
      void checkout();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prescription]);

  // Latest handlers without re-binding the listener on every keystroke.
  async function printLast() {
    if (!lastInvoiceId) return;
    try {
      await window.api!.print.document('sale', lastInvoiceId);
    } catch (err) {
      setError(errorText(err));
    }
  }

  const actions = useRef({ checkout, selectInvoiceType, hold, showAlternatives, printLast, toggleDiscount });
  actions.current = { checkout, selectInvoiceType, hold, showAlternatives, printLast, toggleDiscount };
  const typeRef = useRef(invoiceType);
  typeRef.current = invoiceType;

  // Only the invoice on screen answers F-keys — other open invoices stay put.
  usePageShortcuts(
    () => [
      { id: 'pay', code: 'F12', run: () => void actions.current.checkout() },
      { id: 'search', code: 'F2', run: () => searchRef.current?.focus() },
      { id: 'alternatives', code: 'F3', run: () => void actions.current.showAlternatives() },
      { id: 'hold', code: 'F8', run: () => void actions.current.hold() },
      { id: 'lineDiscount', code: 'F6', run: () => actions.current.toggleDiscount() },
      { id: 'printLast', code: 'KeyP', ctrl: true, run: () => void actions.current.printLast() },
      {
        id: 'type',
        code: 'F4',
        run: () => actions.current.selectInvoiceType(typeRef.current === 'cash' ? 'credit' : 'cash'),
      },
    ],
    []
  );
  // A cart with items is unsaved work: closing this page asks first.
  usePageDirty(cart.length > 0);

  return (
    <div className="pos pos2 sales">
      <div className="pos2__main">
      <div className="pos__search-bar">
        <SearchInput
          ref={searchRef}
          className="field pos__search"
          placeholder={ar.sales.itemSearch}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.code === 'ArrowDown' && results.length) {
              e.preventDefault();
              setActiveResult((i) => (i + 1) % results.length);
            } else if (e.code === 'ArrowUp' && results.length) {
              e.preventDefault();
              setActiveResult((i) => (i - 1 + results.length) % results.length);
            } else if (e.code === 'Enter' || e.code === 'NumpadEnter') {
              // Swallow it: left alone, the same Enter would also submit the
              // quick-add form that opens under the cursor.
              e.preventDefault();
              void searchEnter();
            } else if (e.code === 'Escape') {
              setQuery('');
              setResults([]);
              setResultsFor('');
            }
          }}
        />
        {query ? (
          <span className="sales__search-hint">
            <KeyBadge k="Esc" /> {ar.salesUx.clearSearch}
          </span>
        ) : (
          <KeyBadge k="F2" />
        )}
        <span className="pos__warehouse">
          {ar.sales.warehouse}: {warehouseName}
        </span>
        {query.trim() && (
          <ul className="autocomplete autocomplete--pos">
            {results.map((it, i) => (
              <li key={it.id}>
                <button
                  type="button"
                  className={i === activeResult ? 'autocomplete__active' : undefined}
                  onMouseEnter={() => setActiveResult(i)}
                  onClick={() => void addItemToCart(it, { focusQty: true })}
                >
                  <span>{it.nameAr}</span>
                  <span className="pos__result-meta">
                    {it.stockBase !== undefined && (
                      <span className={it.stockBase > 0 ? 'stock-pill' : 'stock-pill stock-pill--out'}>
                        {it.stockBase > 0 ? ar.sales.inStock : ar.items.list.out}
                      </span>
                    )}
                    {it.publicPrice !== null && <span dir="ltr">{fromPiastresGrouped(it.publicPrice)}</span>}
                  </span>
                </button>
              </li>
            ))}
            <li>
              <button type="button" className="autocomplete__new" onClick={() => setQuickAdd({ name: query })}>
                {ar.quickItem.openNamed.replace('{name}', query.trim())}
              </button>
            </li>
          </ul>
        )}
      </div>

      {done && (
        <div className="sales__done" role="status" aria-live="polite">
          <div className="sales__done-main">
            <span className="sales__done-title">{ar.salesUx.doneTitle}</span>
            <span className="sales__done-meta">
              {ar.salesUx.doneInvoice.replace('{serial}', String(done.serial))}
              {done.customer && <> · {ar.salesUx.doneCredit.replace('{customer}', done.customer)}</>}
            </span>
            <span className="sales__done-next">{ar.salesUx.doneNext}</span>
          </div>
          {done.change !== null && (
            <div className="sales__done-change">
              <span>{ar.salesUx.doneChange}</span>
              <b dir="ltr">
                {fromPiastresGrouped(Math.max(done.change, 0))} <small>{ar.common.currency}</small>
              </b>
            </div>
          )}
        </div>
      )}

      <div className="btn-row sales__tools">
        <button type="button" className="btn btn--sm" onClick={() => void showHeld()}>
          {ar.till.held}
        </button>
        <button type="button" className="btn btn--sm" disabled={!lastInvoiceId} onClick={() => void printLast()}>
          {ar.salesUx.printLast} <KeyBadge k="Ctrl+P" />
        </button>
        {cart.length > 0 && (
          <button
            type="button"
            className={showDiscount ? 'btn btn--sm btn--soft' : 'btn btn--sm'}
            aria-pressed={showDiscount}
            onClick={toggleDiscount}
          >
            {showDiscount ? ar.salesUx.hideDiscount : ar.salesUx.showDiscount} <KeyBadge k="F6" />
          </button>
        )}
        {prescription && <span className="badge badge--success">{ar.prescription.attached}</span>}
      </div>
      {nudge.noStock && (
        <div className="guide-note">
          <span className="guide-note__text">{ar.nudge.noStock}</span>
          <button type="button" className="btn btn--sm" onClick={() => openScreen('items.opening')}>
            {ar.nudge.openStock}
          </button>
        </div>
      )}
      {!nudge.noStock && nudge.noShift && (
        <div className="guide-note">
          <span className="guide-note__text">{ar.nudge.noShift}</span>
          <button type="button" className="btn btn--sm" onClick={() => openScreen('sales.shiftHandover')}>
            {ar.nudge.openShift}
          </button>
        </div>
      )}
      {error && <div className="alert alert--error">{error}</div>}

      {cart.length === 0 ? (
        // Right after a sale the confirmation says what to do next.
        !done && (
          <div className="sales__empty">
            <EmptyState title={ar.salesUx.emptyTitle} hint={ar.salesUx.emptyHint} />
          </div>
        )
      ) : (
        <div className="table-wrap"><table className="datatable pos2__cart">
          <thead>
            <tr>
              <th>{ar.sales.item}</th>
              <th>{ar.sales.unit}</th>
              <th>{ar.sales.qty}</th>
              <th>{ar.sales.unitPrice}</th>
              {discountVisible && <th>{ar.sales.discount}</th>}
              <th>{ar.sales.lineTotal}</th>
              <th className="sales__col-avail">{ar.sales.available}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {cart.map((l) => {
              const m = lineMoney(l);
              const base = lineBase(l);
              const short = base !== null && base > l.availableBase;
              const nearExpiry = l.nearestExpiry && nearExpiryLimit && l.nearestExpiry <= nearExpiryLimit;
              const hasBadges =
                l.requiresPrescription || l.item.scheduleClass !== 'none' || l.item.storageCondition !== 'room' || nearExpiry;
              return (
                <tr key={l.key} className="sales__line">
                  <td>
                    <div className="sales__item-name">{l.item.nameAr}</div>
                    {hasBadges && (
                      <div className="badges">
                        {l.requiresPrescription && <span className="badge badge--warning">{ar.sales.warnings.prescription}</span>}
                        {l.item.scheduleClass !== 'none' && <span className="badge badge--error">{ar.sales.warnings.controlled}</span>}
                        {l.item.storageCondition !== 'room' && <span className="badge badge--muted">{ar.sales.warnings.fridge}</span>}
                        {nearExpiry && (
                          <span className="badge badge--warning">
                            {ar.sales.warnings.nearExpiry.replace('{date}', l.nearestExpiry!)}
                          </span>
                        )}
                      </div>
                    )}
                    {/* Owner tools: faint until the row is hovered or focused (Shift+Tab from the unit reaches them). */}
                    <div className="line-links sales__line-links">
                      <button type="button" className="line-link" title={ar.sales.editItemHint} onClick={() => openItem(l.item.id)}>
                        {ar.salesUx.editItem}
                      </button>
                      <ShortageButton itemId={l.item.id} itemName={l.item.nameAr} listed={shortageItems.has(l.item.id)} link />
                    </div>
                  </td>
                  <td>
                    <select
                      className="field field--sm"
                      value={l.unitId}
                      onChange={(e) => updateLine(l.key, { unitId: Number(e.target.value) })}
                    >
                      {l.units.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.nameAr}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <input
                      className={base === null || short ? 'field field--sm sales__qty field--invalid' : 'field field--sm sales__qty'}
                      dir="ltr"
                      inputMode="decimal"
                      data-qty={l.key}
                      value={l.qty}
                      onChange={(e) => updateLine(l.key, { qty: toAsciiDigits(e.target.value) })}
                      onKeyDown={lineEnter}
                    />
                  </td>
                  <td dir="ltr" className="sales__price">{fromPiastresGrouped(m.unit.salePrice)}</td>
                  {discountVisible && (
                    <td>
                      <input
                        className="field field--xs"
                        dir="ltr"
                        inputMode="decimal"
                        placeholder="0"
                        data-discount={l.key}
                        value={l.discountEgp}
                        // Keep the column while the cursor is in it, even if the text is cleared.
                        onFocus={() => setShowDiscount(true)}
                        onChange={(e) => updateLine(l.key, { discountEgp: toAsciiDigits(e.target.value) })}
                        onKeyDown={lineEnter}
                      />
                    </td>
                  )}
                  <td dir="ltr" className="sales__line-total">{fromPiastresGrouped(m.after)}</td>
                  <td className={short ? 'sales__col-avail text-bad small' : 'sales__col-avail muted small'}>
                    {l.availableBase > 0 ? mixedQty(l.availableBase, l.units) : ar.items.list.out}
                  </td>
                  <td>
                    <button
                      type="button"
                      className="pline__remove"
                      onClick={() => removeLine(l.key)}
                      title={ar.sales.remove}
                      aria-label={`${ar.sales.remove} — ${l.item.nameAr}`}
                    >
                      ×
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table></div>
      )}

      </div>

      <aside className="pos2__side panel">
        <div className="pos2__total">
          <span className="pos2__total-label">{insurance ? ar.insurance.patientPays : ar.sales.total}</span>
          <span className="pos2__total-value sales__total-value" dir="ltr">
            {fromPiastresGrouped(insurance ? patientPays : totals.total)} <small>{ar.common.currency}</small>
          </span>
        </div>
        <dl className="gret__facts">
          <div>
            <dt>{ar.sales.itemCount}</dt>
            <dd>{cart.length}</dd>
          </div>
          {insurance && (
            <>
              <div>
                <dt>{ar.sales.total}</dt>
                <dd dir="ltr">{fromPiastresGrouped(totals.total)}</dd>
              </div>
              <div>
                <dt>{ar.insurance.companyShare}</dt>
                <dd dir="ltr">{fromPiastresGrouped(insuranceShare)}</dd>
              </div>
            </>
          )}
        </dl>
        <div className="pos2__fields">
          <label className="formfield">
            <span className="formfield__label sales__label-key">
              {ar.sales.invoiceType} <KeyBadge k="F4" />
            </span>
            <select
              className="field"
              value={insurance ? 'insurance' : invoiceType}
              onChange={(e) => selectInvoiceType(e.target.value as 'cash' | 'credit' | 'insurance')}
            >
              <option value="cash">{ar.sales.cash}</option>
              <option value="credit">{ar.sales.credit}</option>
              {companies.length > 0 && <option value="insurance">{ar.insurance.saleType}</option>}
            </select>
          </label>
          {insurance && (
            <>
              <label className="formfield">
                <span className="formfield__label">{ar.insurance.company}</span>
                <select className="field" value={insurance.companyId} onChange={(e) => void chooseCompany(Number(e.target.value))}>
                  {companies.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.nameAr} ({c.coveragePct}%)
                    </option>
                  ))}
                </select>
              </label>
              <label className="formfield">
                <span className="formfield__label">{ar.insurance.memberNo}</span>
                <input
                  className="field"
                  dir="ltr"
                  value={insurance.memberNo}
                  onChange={(e) => setInsurance({ ...insurance, memberNo: toAsciiDigits(e.target.value) })}
                />
              </label>
              <label className="formfield">
                <span className="formfield__label">
                  {ar.insurance.approvalNo}
                  {company?.requiresApprovalNo ? <span className="req"> *</span> : null}
                </span>
                <input
                  className="field"
                  dir="ltr"
                  value={insurance.approvalNo}
                  onChange={(e) => setInsurance({ ...insurance, approvalNo: toAsciiDigits(e.target.value) })}
                />
              </label>
            </>
          )}
          {invoiceType === 'cash' && (
            <label className="formfield">
              <span className="formfield__label">{ar.sales.tendered}</span>
              <MoneyInput value={tendered} onChange={setTendered} placeholder={ar.sales.tenderedHint} />
            </label>
          )}
          {invoiceType === 'credit' && (
            <label className="formfield">
              <span className="formfield__label">
                {ar.sales.customer}
                <span className="req"> *</span>
              </span>
              {customer ? (
                <div className="pos__customer-picked">
                  <span>
                    {customer.name} <span dir="ltr">#{customer.code}</span>
                  </span>
                  <button type="button" className="btn btn--sm" onClick={() => setCustomer(null)}>
                    {ar.sales.changeCustomer}
                  </button>
                </div>
              ) : (
                <div className="field-wrap">
                  <SearchInput
                    className="field"
                    placeholder={ar.sales.customerSearch}
                    value={customerQuery}
                    onChange={(e) => setCustomerQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if ((e.code === 'Enter' || e.code === 'NumpadEnter') && customerResults[0]) selectCustomer(customerResults[0]);
                    }}
                  />
                  {customerResults.length > 0 && (
                    <ul className="autocomplete autocomplete--offset">
                      {customerResults.map((c) => (
                        <li key={c.id}>
                          <button type="button" onClick={() => selectCustomer(c)}>
                            <span>{c.name}</span> <span dir="ltr">#{c.code}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </label>
          )}
        </div>

        {invoiceType === 'cash' && tendered !== null && (
          <div className={change < 0 ? 'pos2__change pos2__change--short' : 'pos2__change'}>
            <span>{change < 0 ? ar.sales.shortBy : ar.sales.change}</span>
            <b dir="ltr">{fromPiastresGrouped(Math.abs(change))}</b>
          </div>
        )}

        <button
          type="button"
          className="btn btn--primary pos2__pay"
          onClick={() => void checkout()}
          disabled={saving || cart.length === 0 || (invoiceType === 'credit' && !customer)}
        >
          {saving ? ar.sales.paying : invoiceType === 'cash' ? ar.sales.confirmCash : ar.sales.confirmCredit}
          <span className="gret__key" dir="ltr">
            F12
          </span>
        </button>
        <div className="pos2__secondary">
          <button type="button" className="btn btn--sm" disabled={saving || cart.length === 0} onClick={() => void hold()}>
            {ar.salesUx.hold} <KeyBadge k="F8" />
          </button>
          <button type="button" className="btn btn--sm" disabled={!results[0] && cart.length === 0} onClick={() => void showAlternatives()}>
            {ar.salesUx.alternatives} <KeyBadge k="F3" />
          </button>
        </div>
      </aside>

      {askPrescription && (
        <PrescriptionDialog
          initial={prescription}
          onCancel={() => setAskPrescription(false)}
          onSubmit={(p) => {
            setPrescription(p);
            setAskPrescription(false);
            continueAfterRx.current = true;
          }}
        />
      )}

      {alternatives && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" onKeyDown={(e) => e.code === 'Escape' && setAlternatives(null)}>
          <div className="modal modal--wide panel stack">
            <h2 className="section-heading">{ar.till.alternativesTitle.replace('{item}', alternatives.item.nameAr)}</h2>
            {alternatives.rows.length === 0 ? (
              <p className="muted">{ar.till.alternativesEmpty}</p>
            ) : (
              <div className="table-wrap"><table className="datatable">
                <thead>
                  <tr>
                    <th>{ar.items.fields.nameAr}</th>
                    <th>{ar.items.fields.publicPrice}</th>
                    <th>{ar.sales.available}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {alternatives.rows.map((a, i) => (
                    <tr key={a.itemId}>
                      <td>
                        {a.nameAr}
                        {a.shelfLocation && <span className="muted small"> · {a.shelfLocation}</span>}
                      </td>
                      <td dir="ltr">{a.publicPrice != null ? fromPiastresGrouped(a.publicPrice) : '—'}</td>
                      <td dir="ltr" className={a.qtyOnHand > 0 ? 'strong' : 'muted'}>{a.qtyOnHand}</td>
                      <td>
                        <button
                          type="button"
                          className="btn btn--primary btn--sm"
                          autoFocus={i === 0}
                          disabled={a.qtyOnHand <= 0}
                          onClick={async () => {
                            const item = await window.api!.items.get(a.itemId);
                            if (item) await addItemToCart(item);
                          }}
                        >
                          {ar.till.add}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            )}
            <div className="btn-row">
              <button type="button" className="btn" autoFocus={alternatives.rows.length === 0} onClick={() => setAlternatives(null)}>
                {ar.common.cancel}
              </button>
            </div>
          </div>
        </div>
      )}

      {heldList && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" onKeyDown={(e) => e.code === 'Escape' && setHeldList(null)}>
          <div className="modal panel stack">
            <h2 className="section-heading">{ar.till.held}</h2>
            {heldList.length === 0 ? (
              <p className="muted">{ar.till.heldEmpty}</p>
            ) : (
              <div className="table-wrap"><table className="datatable">
                <tbody>
                  {heldList.map((h, i) => (
                    <tr key={h.id}>
                      <td dir="ltr">#{h.serial}</td>
                      <td dir="ltr">{h.heldAt.slice(11, 16)}</td>
                      <td>{h.customerName ?? ar.invoices.walkIn}</td>
                      <td dir="ltr">{fromPiastresGrouped(h.total)}</td>
                      <td>
                        <button type="button" className="btn btn--primary btn--sm" autoFocus={i === 0} onClick={() => void resume(h)}>
                          {ar.till.resume}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            )}
            <div className="btn-row">
              <button type="button" className="btn" onClick={() => setHeldList(null)}>
                {ar.common.cancel}
              </button>
            </div>
          </div>
        </div>
      )}
      {quickAdd && (
        <QuickItemDialog
          initialName={quickAdd.name}
          initialBarcode={quickAdd.barcode}
          onClose={() => {
            setQuickAdd(null);
            searchRef.current?.focus();
          }}
          onCreated={(item) => {
            setQuickAdd(null);
            showToast(ar.quickItem.created.replace('{name}', item.nameAr));
            void addItemToCart(item, { focusQty: true });
          }}
        />
      )}
    </div>
  );
}
