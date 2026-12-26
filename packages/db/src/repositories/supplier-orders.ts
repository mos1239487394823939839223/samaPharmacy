/**
 * طلبيات الموردين — what the pharmacy asks one supplier to deliver.
 *
 * draft → sent → received (into a purchase invoice), or cancelled. Orders are
 * never deleted. A line can answer a shortage (النواقص): sending the order
 * marks it 'ordered', receiving it 'resolved', cancelling it re-opens it.
 */

import { DomainError } from '@pharmacy/core';
import type {
  SupplierOrderDetail,
  SupplierOrderInput,
  SupplierOrderLineRow,
  SupplierOrderRow,
  SupplierOrderScope,
  SupplierOrderStatus,
  SupplierOrderSuggestion,
  SupplierOrderUnit,
} from '@pharmacy/shared';
import type { Db } from '../connection';
import { NOW, TODAY } from '../time';
import { nextSequence } from './items';

/** Same definition of sellable stock as the stock screens. */
const SELLABLE_STOCK = `COALESCE((
  SELECT SUM(b.qty_on_hand) FROM batches b
  WHERE b.item_id = i.id AND b.is_quarantined = 0
    AND (i.no_expiry = 1 OR b.expiry_date IS NULL OR b.expiry_date > ${TODAY})
), 0)`;

const ORDER_SELECT = `
  SELECT o.id, o.serial, o.supplier_id AS supplierId, s.name_ar AS supplierName, s.phone1 AS supplierPhone,
         o.status, o.notes, o.created_at AS createdAt, o.updated_at AS updatedAt, o.sent_at AS sentAt,
         o.received_at AS receivedAt, o.cancelled_at AS cancelledAt,
         o.purchase_invoice_id AS purchaseInvoiceId, pi.serial AS purchaseInvoiceSerial,
         (SELECT COUNT(*) FROM supplier_order_lines l WHERE l.order_id = o.id) AS lineCount
  FROM supplier_orders o
  JOIN suppliers s ON s.id = o.supplier_id
  LEFT JOIN purchase_invoices pi ON pi.id = o.purchase_invoice_id
`;

function unitsOf(db: Db): (itemId: number) => SupplierOrderUnit[] {
  const stmt = db.prepare('SELECT id, name_ar AS nameAr, factor FROM item_units WHERE item_id = ? ORDER BY factor DESC, id');
  return (itemId) => stmt.all(itemId) as SupplierOrderUnit[];
}

/**
 * What to order: open shortages plus items at or below their minimum stock,
 * leaving out anything already on a draft or sent order. Each comes with the
 * supplier it was last bought from and a quantity to start from.
 */
export function listOrderSuggestions(db: Db): SupplierOrderSuggestion[] {
  const rows = db
    .prepare(
      `WITH on_order AS (
         SELECT DISTINCT l.item_id FROM supplier_order_lines l
         JOIN supplier_orders o ON o.id = l.order_id
         WHERE o.status IN ('draft', 'sent')
       ),
       candidates AS (
         SELECT i.id AS itemId, sh.id AS shortageId, sh.unit_id AS shortageUnitId, sh.required_qty AS requiredQty,
                sh.note AS shortageNote, 'shortage' AS reason, sh.created_at AS sortKey
         FROM shortages sh JOIN items i ON i.id = sh.item_id
         WHERE sh.status = 'open' AND i.is_active = 1
         UNION ALL
         SELECT i.id, NULL, NULL, NULL, NULL, 'lowStock', NULL
         FROM items i
         WHERE i.is_active = 1 AND i.min_stock > 0 AND ${SELLABLE_STOCK} <= i.min_stock
           AND NOT EXISTS (SELECT 1 FROM shortages sh WHERE sh.item_id = i.id AND sh.status IN ('open', 'ordered'))
       )
       SELECT c.itemId, c.shortageId, c.shortageUnitId, c.requiredQty, c.shortageNote, c.reason,
              i.code AS itemCode, i.name_ar AS itemNameAr, i.name_en AS itemNameEn,
              (SELECT barcode FROM item_barcodes b WHERE b.item_id = i.id ORDER BY b.is_primary DESC, b.id LIMIT 1) AS barcode,
              ${SELLABLE_STOCK} AS stockBase, i.min_stock AS minStock, i.max_stock AS maxStock,
              (SELECT pi.supplier_id FROM purchase_invoice_lines pl JOIN purchase_invoices pi ON pi.id = pl.invoice_id
                WHERE pl.item_id = i.id AND pi.status = 'confirmed'
                ORDER BY pi.confirmed_at DESC, pi.id DESC LIMIT 1) AS suggestedSupplierId
       FROM candidates c JOIN items i ON i.id = c.itemId
       WHERE c.itemId NOT IN (SELECT item_id FROM on_order)
       ORDER BY c.reason = 'lowStock', c.sortKey, i.name_ar`
    )
    .all() as Array<{
    itemId: number;
    shortageId: number | null;
    shortageUnitId: number | null;
    requiredQty: number | null;
    shortageNote: string | null;
    reason: 'shortage' | 'lowStock';
    itemCode: number;
    itemNameAr: string;
    itemNameEn: string | null;
    barcode: string | null;
    stockBase: number;
    minStock: number;
    maxStock: number | null;
    suggestedSupplierId: number | null;
  }>;

  const units = unitsOf(db);
  const supplierName = db.prepare('SELECT name_ar AS n FROM suppliers WHERE id = ?');
  const out: SupplierOrderSuggestion[] = [];
  for (const r of rows) {
    const itemUnits = units(r.itemId);
    const box = itemUnits[0];
    if (!box) continue; // an item with no unit cannot be ordered
    let unitId = box.id;
    let qtyInUnit = 1;
    if (r.requiredQty) {
      unitId = itemUnits.some((u) => u.id === r.shortageUnitId) ? r.shortageUnitId! : box.id;
      qtyInUnit = r.requiredQty;
    } else if (r.maxStock != null && r.maxStock > r.stockBase) {
      qtyInUnit = Math.max(1, Math.ceil((r.maxStock - r.stockBase) / box.factor));
    }
    const sup = r.suggestedSupplierId == null ? undefined : (supplierName.get(r.suggestedSupplierId) as { n: string } | undefined);
    out.push({
      itemId: r.itemId,
      itemCode: r.itemCode,
      itemNameAr: r.itemNameAr,
      itemNameEn: r.itemNameEn,
      barcode: r.barcode,
      stockBase: r.stockBase,
      minStock: r.minStock,
      maxStock: r.maxStock,
      reason: r.reason,
      shortageId: r.shortageId,
      shortageNote: r.shortageNote,
      suggestedSupplierId: r.suggestedSupplierId,
      suggestedSupplierName: sup?.n ?? null,
      unitId,
      qtyInUnit,
      units: itemUnits,
    });
  }
  return out;
}

export function listSupplierOrders(db: Db, scope: SupplierOrderScope = 'all', limit = 300): SupplierOrderRow[] {
  const where =
    scope === 'open' ? "WHERE o.status IN ('draft','sent')" : scope === 'closed' ? "WHERE o.status IN ('received','cancelled')" : '';
  return db.prepare(`${ORDER_SELECT} ${where} ORDER BY o.created_at DESC, o.id DESC LIMIT ?`).all(limit) as SupplierOrderRow[];
}

export function getSupplierOrder(db: Db, id: number): SupplierOrderDetail | undefined {
  const order = db.prepare(`${ORDER_SELECT} WHERE o.id = ?`).get(id) as SupplierOrderRow | undefined;
  if (!order) return undefined;
  const units = unitsOf(db);
  const lines = (
    db
      .prepare(
        `SELECT l.id, l.line_no AS lineNo, l.item_id AS itemId, i.code AS itemCode, i.name_ar AS itemNameAr,
                i.name_en AS itemNameEn, l.unit_id AS unitId, u.name_ar AS unitNameAr, l.qty_in_unit AS qtyInUnit,
                l.shortage_id AS shortageId, ${SELLABLE_STOCK} AS stockBase
         FROM supplier_order_lines l
         JOIN items i ON i.id = l.item_id
         JOIN item_units u ON u.id = l.unit_id
         WHERE l.order_id = ?
         ORDER BY l.line_no, l.id`
      )
      .all(id) as Omit<SupplierOrderLineRow, 'units'>[]
  ).map((l) => ({ ...l, units: units(l.itemId) }));
  return { ...order, lines };
}

function orderStatus(db: Db, id: number): SupplierOrderStatus {
  const row = db.prepare('SELECT status FROM supplier_orders WHERE id = ?').get(id) as { status: SupplierOrderStatus } | undefined;
  if (!row) throw new DomainError('supplierOrder.notFound', `Supplier order ${id} not found`, { id });
  return row.status;
}

function assertSupplier(db: Db, supplierId: number): void {
  const s = db.prepare('SELECT is_active AS active FROM suppliers WHERE id = ?').get(supplierId) as { active: number } | undefined;
  if (!s || !s.active) throw new DomainError('supplier.notFound', `Supplier ${supplierId} not found`, { id: supplierId });
}

function writeLines(db: Db, orderId: number, lines: SupplierOrderInput['lines']): void {
  const item = db.prepare('SELECT name_ar AS name, is_active AS active FROM items WHERE id = ?');
  const unit = db.prepare('SELECT 1 FROM item_units WHERE id = ? AND item_id = ?');
  const shortageById = db.prepare("SELECT item_id AS itemId FROM shortages WHERE id = ? AND status IN ('open','ordered')");
  const shortageByItem = db.prepare("SELECT id FROM shortages WHERE item_id = ? AND status IN ('open','ordered')");
  const insert = db.prepare(
    'INSERT INTO supplier_order_lines (order_id, line_no, item_id, unit_id, qty_in_unit, shortage_id) VALUES (?, ?, ?, ?, ?, ?)'
  );
  const seen = new Set<number>();
  lines.forEach((l, i) => {
    const it = item.get(l.itemId) as { name: string; active: number } | undefined;
    if (!it || !it.active) throw new DomainError('item.notFound', `Item ${l.itemId} not found`, { id: l.itemId });
    if (seen.has(l.itemId)) throw new DomainError('supplierOrder.duplicateItem', `Item ${l.itemId} is listed twice`, { item: it.name });
    seen.add(l.itemId);
    if (!unit.get(l.unitId, l.itemId)) {
      throw new DomainError('supplierOrder.unitInvalid', `Unit ${l.unitId} is not a unit of item ${l.itemId}`, { item: it.name });
    }
    let shortageId: number | null = null;
    if (l.shortageId != null) {
      const sh = shortageById.get(l.shortageId) as { itemId: number } | undefined;
      if (sh && sh.itemId === l.itemId) shortageId = l.shortageId;
    }
    if (shortageId == null) shortageId = (shortageByItem.get(l.itemId) as { id: number } | undefined)?.id ?? null;
    insert.run(orderId, i + 1, l.itemId, l.unitId, l.qtyInUnit, shortageId);
  });
}

export function createSupplierOrder(db: Db, input: SupplierOrderInput): number {
  if (input.lines.length === 0) throw new DomainError('supplierOrder.empty', 'An order needs at least one item');
  return db.transaction(() => {
    assertSupplier(db, input.supplierId);
    const serial = nextSequence(db, 'supplier_order');
    const r = db
      .prepare(
        `INSERT INTO supplier_orders (serial, supplier_id, status, notes, created_at, updated_at)
         VALUES (?, ?, 'draft', ?, ${NOW}, ${NOW})`
      )
      .run(serial, input.supplierId, input.notes?.trim() || null);
    const id = Number(r.lastInsertRowid);
    writeLines(db, id, input.lines);
    return id;
  })();
}

/** Replace a draft's supplier, notes and lines. A sent order is fixed. */
export function updateSupplierOrder(db: Db, id: number, input: SupplierOrderInput): void {
  if (input.lines.length === 0) throw new DomainError('supplierOrder.empty', 'An order needs at least one item');
  db.transaction(() => {
    const status = orderStatus(db, id);
    if (status !== 'draft') throw new DomainError('supplierOrder.notDraft', `Supplier order ${id} is ${status}`, { status });
    assertSupplier(db, input.supplierId);
    db.prepare(`UPDATE supplier_orders SET supplier_id = ?, notes = ?, updated_at = ${NOW} WHERE id = ?`).run(
      input.supplierId,
      input.notes?.trim() || null,
      id
    );
    db.prepare('DELETE FROM supplier_order_lines WHERE order_id = ?').run(id);
    writeLines(db, id, input.lines);
  })();
}

function linkedShortages(db: Db, orderId: number, from: string[]): number[] {
  return (
    db
      .prepare(
        `SELECT sh.id FROM supplier_order_lines l JOIN shortages sh ON sh.id = l.shortage_id
         WHERE l.order_id = ? AND sh.status IN (${from.map(() => '?').join(',')})`
      )
      .all(orderId, ...from) as { id: number }[]
  ).map((r) => r.id);
}

function moveShortages(db: Db, ids: number[], next: 'open' | 'ordered' | 'resolved'): void {
  const closing = next === 'resolved';
  const stmt = db.prepare(`UPDATE shortages SET status = ?, updated_at = ${NOW}, closed_at = ${closing ? NOW : 'NULL'} WHERE id = ?`);
  for (const id of ids) stmt.run(next, id);
}

/** Printed or copied to WhatsApp: the order is out. Idempotent once sent. */
export function markSupplierOrderSent(db: Db, id: number): void {
  db.transaction(() => {
    const status = orderStatus(db, id);
    if (status === 'sent') return;
    if (status !== 'draft') throw new DomainError('supplierOrder.closed', `Supplier order ${id} is ${status}`, { status });
    db.prepare(`UPDATE supplier_orders SET status = 'sent', sent_at = ${NOW}, updated_at = ${NOW} WHERE id = ?`).run(id);
    moveShortages(db, linkedShortages(db, id, ['open']), 'ordered');
  })();
}

/** Drop the order. Shortages it had marked 'ordered' go back on the list. */
export function cancelSupplierOrder(db: Db, id: number): void {
  db.transaction(() => {
    const status = orderStatus(db, id);
    if (status === 'cancelled') return;
    if (status === 'received') throw new DomainError('supplierOrder.closed', `Supplier order ${id} is received`, { status });
    if (status === 'sent') moveShortages(db, linkedShortages(db, id, ['ordered']), 'open');
    db.prepare(`UPDATE supplier_orders SET status = 'cancelled', cancelled_at = ${NOW}, updated_at = ${NOW} WHERE id = ?`).run(id);
  })();
}

/**
 * The goods arrived and were entered as purchase invoice `purchaseInvoiceId`.
 * Links the invoice and resolves the shortages the order answered.
 */
export function markSupplierOrderReceived(db: Db, orderId: number, purchaseInvoiceId: number): void {
  db.transaction(() => {
    const status = orderStatus(db, orderId);
    const linked = db.prepare('SELECT purchase_invoice_id AS inv FROM supplier_orders WHERE id = ?').get(orderId) as { inv: number | null };
    if (status === 'received' && linked.inv === purchaseInvoiceId) return;
    if (status !== 'draft' && status !== 'sent') {
      throw new DomainError('supplierOrder.closed', `Supplier order ${orderId} is ${status}`, { status });
    }
    const inv = db.prepare('SELECT status FROM purchase_invoices WHERE id = ?').get(purchaseInvoiceId) as { status: string } | undefined;
    if (!inv || inv.status === 'voided') {
      throw new DomainError('purchase.notFound', `Purchase invoice ${purchaseInvoiceId} not found`, { id: purchaseInvoiceId });
    }
    const other = db.prepare('SELECT serial FROM supplier_orders WHERE purchase_invoice_id = ? AND id <> ?').get(purchaseInvoiceId, orderId) as
      | { serial: number }
      | undefined;
    if (other) {
      throw new DomainError('supplierOrder.invoiceTaken', `Invoice ${purchaseInvoiceId} already received order ${other.serial}`, {
        serial: other.serial,
      });
    }
    db.prepare(
      `UPDATE supplier_orders SET status = 'received', purchase_invoice_id = ?, received_at = ${NOW}, updated_at = ${NOW},
              sent_at = COALESCE(sent_at, ${NOW}) WHERE id = ?`
    ).run(purchaseInvoiceId, orderId);
    moveShortages(db, linkedShortages(db, orderId, ['open', 'ordered']), 'resolved');
  })();
}
