-- ============================================================
-- Migration 0015 — طلبيات الموردين (supplier orders)
--
-- An order is what the pharmacy asks one supplier company to deliver: a
-- list of items, each with a quantity in one of the item's units. It can be
-- printed or copied to WhatsApp, and when the goods arrive it is received
-- into a purchase invoice (purchase_invoice_id).
--
-- Lifecycle: draft → sent → received — or cancelled. Orders are never
-- deleted (rule 9). While an order is a draft its lines may be replaced;
-- once it is sent its lines are fixed, and a received or cancelled order is
-- final.
--
-- A line may point at the shortage (النواقص) it answers: sending the order
-- marks that shortage 'ordered', receiving it marks it 'resolved'.
-- ============================================================

CREATE TABLE supplier_orders (
  id                  INTEGER PRIMARY KEY,
  serial              INTEGER NOT NULL UNIQUE,
  supplier_id         INTEGER NOT NULL REFERENCES suppliers(id),
  status              TEXT NOT NULL DEFAULT 'draft'
                      CHECK (status IN ('draft', 'sent', 'received', 'cancelled')),
  notes               TEXT,
  created_at          TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  updated_at          TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  sent_at             TEXT,
  received_at         TEXT,
  cancelled_at        TEXT,
  purchase_invoice_id INTEGER REFERENCES purchase_invoices(id)
);

CREATE INDEX ix_supplier_orders_status ON supplier_orders(status, created_at);
CREATE INDEX ix_supplier_orders_supplier ON supplier_orders(supplier_id, created_at);
-- One invoice receives at most one order.
CREATE UNIQUE INDEX ux_supplier_orders_invoice ON supplier_orders(purchase_invoice_id)
  WHERE purchase_invoice_id IS NOT NULL;

CREATE TABLE supplier_order_lines (
  id           INTEGER PRIMARY KEY,
  order_id     INTEGER NOT NULL REFERENCES supplier_orders(id),
  line_no      INTEGER NOT NULL,
  item_id      INTEGER NOT NULL REFERENCES items(id),
  unit_id      INTEGER NOT NULL REFERENCES item_units(id),
  qty_in_unit  INTEGER NOT NULL CHECK (qty_in_unit > 0),
  shortage_id  INTEGER REFERENCES shortages(id),
  UNIQUE (order_id, item_id)
);

CREATE INDEX ix_supplier_order_lines_item ON supplier_order_lines(item_id);

INSERT INTO sequences (name, next_value) VALUES ('supplier_order', 1);

CREATE TRIGGER trg_supplier_orders_no_delete BEFORE DELETE ON supplier_orders
BEGIN SELECT RAISE(ABORT, 'immutable: supplier orders are cancelled, not deleted'); END;

CREATE TRIGGER trg_supplier_orders_final BEFORE UPDATE ON supplier_orders
WHEN OLD.status IN ('received', 'cancelled')
BEGIN SELECT RAISE(ABORT, 'immutable: a received or cancelled supplier order cannot be edited'); END;

CREATE TRIGGER trg_supplier_order_lines_draft_insert BEFORE INSERT ON supplier_order_lines
WHEN (SELECT status FROM supplier_orders WHERE id = NEW.order_id) <> 'draft'
BEGIN SELECT RAISE(ABORT, 'immutable: lines can only be added to a draft order'); END;

CREATE TRIGGER trg_supplier_order_lines_draft_update BEFORE UPDATE ON supplier_order_lines
WHEN (SELECT status FROM supplier_orders WHERE id = OLD.order_id) <> 'draft'
BEGIN SELECT RAISE(ABORT, 'immutable: lines of a sent order cannot be edited'); END;

CREATE TRIGGER trg_supplier_order_lines_draft_delete BEFORE DELETE ON supplier_order_lines
WHEN (SELECT status FROM supplier_orders WHERE id = OLD.order_id) <> 'draft'
BEGIN SELECT RAISE(ABORT, 'immutable: lines of a sent order cannot be removed'); END;
