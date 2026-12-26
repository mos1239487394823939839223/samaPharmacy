import { describe, it, expect, beforeEach } from 'vitest';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { Db } from '../connection';
import { migrate } from '../migrate';
import { createItem } from './items';
import { createSupplier } from './suppliers';
import { getDefaultWarehouse } from './warehouses';
import { createPurchaseInvoice, confirmPurchaseInvoice, voidPurchaseInvoice } from './purchases';
import { addShortage, listShortages } from './shortages';
import {
  cancelSupplierOrder,
  createSupplierOrder,
  getSupplierOrder,
  listOrderSuggestions,
  listSupplierOrders,
  markSupplierOrderReceived,
  markSupplierOrderSent,
  updateSupplierOrder,
} from './supplier-orders';
import { FUTURE_EXPIRY } from '../test-helpers';

let db: Db;
let concor: number;
let box: number;
let tab: number;
let panadol: number;
let panadolBox: number;
let ibnSina: number;
let other: number;
let warehouseId: number;

function unitId(itemId: number, factor: number): number {
  return (db.prepare('SELECT id FROM item_units WHERE item_id = ? AND factor = ?').get(itemId, factor) as { id: number }).id;
}

function buy(itemId: number, unit: number, supplierId: number, no: string): number {
  const id = createPurchaseInvoice(db, {
    supplierInvoiceNo: no,
    supplierId,
    warehouseId,
    purchaseType: 'credit',
    invoiceDate: '2026-01-01',
    lines: [{ lineNo: 1, itemId, unitId: unit, qtyInUnit: 1, qtyBase: 30, unitPurchasePrice: 1000, expiryDate: FUTURE_EXPIRY }],
  });
  confirmPurchaseInvoice(db, id);
  return id;
}

beforeEach(() => {
  db = new Database(':memory:') as Db;
  db.pragma('foreign_keys = ON');
  migrate(db, join(__dirname, '../../migrations'));
  warehouseId = getDefaultWarehouse(db).id;
  concor = createItem(db, {
    nameAr: 'كونكور 5 مجم',
    units: [
      { nameAr: 'قرص', factor: 1, salePrice: 240, isBase: true, isDefaultSale: false },
      { nameAr: 'علبة', factor: 30, salePrice: 7200, isBase: false, isDefaultSale: true },
    ],
  } as never);
  box = unitId(concor, 30);
  tab = unitId(concor, 1);
  panadol = createItem(db, {
    nameAr: 'بنادول',
    minStock: 60,
    maxStock: 200,
    units: [
      { nameAr: 'قرص', factor: 1, salePrice: 100, isBase: true, isDefaultSale: false },
      { nameAr: 'علبة', factor: 30, salePrice: 3000, isBase: false, isDefaultSale: true },
    ],
  } as never);
  panadolBox = unitId(panadol, 30);
  ibnSina = createSupplier(db, { nameAr: 'ابن سينا' });
  other = createSupplier(db, { nameAr: 'المتحدة' });
});

describe('supplier order suggestions', () => {
  it('lists open shortages and low-stock items with the last supplier and a quantity', () => {
    addShortage(db, { itemId: concor, unitId: box, requiredQty: 4, note: 'عاجل' });
    buy(panadol, panadolBox, other, 'A-1');
    buy(panadol, panadolBox, ibnSina, 'A-2'); // most recent purchase wins

    const s = listOrderSuggestions(db);
    expect(s).toHaveLength(2);
    expect(s[0]).toMatchObject({ itemId: concor, reason: 'shortage', unitId: box, qtyInUnit: 4, shortageNote: 'عاجل', suggestedSupplierId: null });
    // 60 on hand (2 boxes bought), min 60, max 200 → 140 tablets → 5 boxes.
    expect(s[1]).toMatchObject({
      itemId: panadol,
      reason: 'lowStock',
      stockBase: 60,
      unitId: panadolBox,
      qtyInUnit: 5,
      suggestedSupplierId: ibnSina,
      suggestedSupplierName: 'ابن سينا',
    });
    expect(s[1]!.units.map((u) => u.factor)).toEqual([30, 1]);
  });

  it('defaults to one box and leaves out items already on an open order', () => {
    addShortage(db, { itemId: concor });
    expect(listOrderSuggestions(db)[0]).toMatchObject({ unitId: box, qtyInUnit: 1 });
    const id = createSupplierOrder(db, { supplierId: ibnSina, lines: [{ itemId: concor, unitId: box, qtyInUnit: 2 }] });
    expect(listOrderSuggestions(db).map((r) => r.itemId)).not.toContain(concor);
    cancelSupplierOrder(db, id);
    expect(listOrderSuggestions(db).map((r) => r.itemId)).toContain(concor);
  });
});

describe('supplier orders', () => {
  it('creates a numbered draft, links the shortage by item, and edits it while draft', () => {
    const shortage = addShortage(db, { itemId: concor });
    const id = createSupplierOrder(db, { supplierId: ibnSina, notes: 'صباحًا', lines: [{ itemId: concor, unitId: box, qtyInUnit: 3 }] });
    const o = getSupplierOrder(db, id)!;
    expect(o).toMatchObject({ serial: 1, status: 'draft', supplierName: 'ابن سينا', notes: 'صباحًا', lineCount: 1 });
    expect(o.lines[0]).toMatchObject({ itemNameAr: 'كونكور 5 مجم', unitNameAr: 'علبة', qtyInUnit: 3, shortageId: shortage });

    updateSupplierOrder(db, id, {
      supplierId: other,
      lines: [
        { itemId: panadol, unitId: panadolBox, qtyInUnit: 1 },
        { itemId: concor, unitId: tab, qtyInUnit: 10 },
      ],
    });
    const u = getSupplierOrder(db, id)!;
    expect(u.supplierName).toBe('المتحدة');
    expect(u.lines.map((l) => [l.itemId, l.qtyInUnit])).toEqual([
      [panadol, 1],
      [concor, 10],
    ]);
    expect(createSupplierOrder(db, { supplierId: ibnSina, lines: [{ itemId: panadol, unitId: panadolBox, qtyInUnit: 1 }] })).toBeGreaterThan(id);
    expect(listSupplierOrders(db, 'open')).toHaveLength(2);
  });

  it('rejects a foreign unit and a duplicated item', () => {
    expect(() => createSupplierOrder(db, { supplierId: ibnSina, lines: [{ itemId: concor, unitId: panadolBox, qtyInUnit: 1 }] })).toThrow(
      expect.objectContaining({ code: 'supplierOrder.unitInvalid' })
    );
    expect(() =>
      createSupplierOrder(db, {
        supplierId: ibnSina,
        lines: [
          { itemId: concor, unitId: box, qtyInUnit: 1 },
          { itemId: concor, unitId: tab, qtyInUnit: 1 },
        ],
      })
    ).toThrow(expect.objectContaining({ code: 'supplierOrder.duplicateItem' }));
    expect(listSupplierOrders(db)).toHaveLength(0);
  });

  it('sending marks shortages ordered and fixes the lines; cancelling re-opens them', () => {
    const shortage = addShortage(db, { itemId: concor });
    const id = createSupplierOrder(db, { supplierId: ibnSina, lines: [{ itemId: concor, unitId: box, qtyInUnit: 1 }] });
    markSupplierOrderSent(db, id);
    markSupplierOrderSent(db, id); // printing twice is fine
    expect(getSupplierOrder(db, id)!.sentAt).not.toBeNull();
    expect(listShortages(db).find((s) => s.id === shortage)!.status).toBe('ordered');
    expect(() => updateSupplierOrder(db, id, { supplierId: ibnSina, lines: [{ itemId: concor, unitId: box, qtyInUnit: 2 }] })).toThrow(
      expect.objectContaining({ code: 'supplierOrder.notDraft' })
    );
    expect(() => db.prepare('DELETE FROM supplier_order_lines WHERE order_id = ?').run(id)).toThrow(/immutable/);

    cancelSupplierOrder(db, id);
    expect(listShortages(db).find((s) => s.id === shortage)!.status).toBe('open');
    expect(() => markSupplierOrderSent(db, id)).toThrow(expect.objectContaining({ code: 'supplierOrder.closed' }));
    expect(() => db.prepare('DELETE FROM supplier_orders WHERE id = ?').run(id)).toThrow(/immutable/);
    expect(() => db.prepare("UPDATE supplier_orders SET status = 'draft' WHERE id = ?").run(id)).toThrow(/immutable/);
  });

  it('receiving links the purchase invoice and resolves the shortages', () => {
    const shortage = addShortage(db, { itemId: concor });
    const id = createSupplierOrder(db, { supplierId: ibnSina, lines: [{ itemId: concor, unitId: box, qtyInUnit: 1 }] });
    markSupplierOrderSent(db, id);
    const inv = buy(concor, box, ibnSina, 'R-1');
    markSupplierOrderReceived(db, id, inv);
    markSupplierOrderReceived(db, id, inv); // a retry is harmless

    const o = getSupplierOrder(db, id)!;
    expect(o).toMatchObject({ status: 'received', purchaseInvoiceId: inv, purchaseInvoiceSerial: 1 });
    expect(o.receivedAt).not.toBeNull();
    expect(listShortages(db, 'closed').find((s) => s.id === shortage)!.status).toBe('resolved');
    expect(listSupplierOrders(db, 'closed').map((r) => r.id)).toEqual([id]);

    // The same invoice cannot receive a second order; a closed order cannot be cancelled.
    const second = createSupplierOrder(db, { supplierId: ibnSina, lines: [{ itemId: panadol, unitId: panadolBox, qtyInUnit: 1 }] });
    expect(() => markSupplierOrderReceived(db, second, inv)).toThrow(expect.objectContaining({ code: 'supplierOrder.invoiceTaken' }));
    expect(() => cancelSupplierOrder(db, id)).toThrow(expect.objectContaining({ code: 'supplierOrder.closed' }));
    expect(() => markSupplierOrderReceived(db, second, 9999)).toThrow(expect.objectContaining({ code: 'purchase.notFound' }));
  });
});

describe('receiving an order through a purchase invoice', () => {
  const draftFor = (orderId: number, no: string) =>
    createPurchaseInvoice(db, {
      supplierInvoiceNo: no,
      supplierId: ibnSina,
      warehouseId,
      purchaseType: 'credit',
      invoiceDate: '2026-01-01',
      supplierOrderId: orderId,
      lines: [{ lineNo: 1, itemId: concor, unitId: box, qtyInUnit: 1, unitPurchasePrice: 1000, expiryDate: FUTURE_EXPIRY }],
    });

  it('a draft saved from the order and confirmed later (from the list) receives it', () => {
    addShortage(db, { itemId: concor });
    const orderId = createSupplierOrder(db, { supplierId: ibnSina, lines: [{ itemId: concor, unitId: box, qtyInUnit: 1 }] });
    markSupplierOrderSent(db, orderId);
    const inv = draftFor(orderId, 'D-1');
    expect(getSupplierOrder(db, orderId)!.status).toBe('sent');

    confirmPurchaseInvoice(db, inv);
    expect(getSupplierOrder(db, orderId)).toMatchObject({ status: 'received', purchaseInvoiceId: inv });
    expect(listShortages(db, 'active').some((r) => r.itemId === concor)).toBe(false);
    // The form's follow-up call is a harmless repeat.
    expect(() => markSupplierOrderReceived(db, orderId, inv)).not.toThrow();
  });

  it('voiding the draft frees the order for the next invoice', () => {
    const orderId = createSupplierOrder(db, { supplierId: ibnSina, lines: [{ itemId: concor, unitId: box, qtyInUnit: 1 }] });
    const first = draftFor(orderId, 'D-1');
    voidPurchaseInvoice(db, first);
    expect(getSupplierOrder(db, orderId)!.purchaseInvoiceId).toBeNull();
    const second = draftFor(orderId, 'D-2');
    confirmPurchaseInvoice(db, second);
    expect(getSupplierOrder(db, orderId)).toMatchObject({ status: 'received', purchaseInvoiceId: second });
  });

  it('refuses to link a cancelled order', () => {
    const orderId = createSupplierOrder(db, { supplierId: ibnSina, lines: [{ itemId: concor, unitId: box, qtyInUnit: 1 }] });
    cancelSupplierOrder(db, orderId);
    expect(() => draftFor(orderId, 'D-1')).toThrow(/cancelled/);
  });
});
