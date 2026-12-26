import { z } from 'zod';

/** draft → sent → received; cancelled = dropped. */
export type SupplierOrderStatus = 'draft' | 'sent' | 'received' | 'cancelled';
export const OPEN_SUPPLIER_ORDER: SupplierOrderStatus[] = ['draft', 'sent'];

export const supplierOrderLineInputSchema = z.object({
  itemId: z.number().int().positive(),
  unitId: z.number().int().positive(),
  /** Count of that unit (boxes, strips…). */
  qtyInUnit: z.number().int().positive().max(100000),
  /** The النواقص row this line answers; found by item when omitted. */
  shortageId: z.number().int().positive().nullable().optional(),
});
export type SupplierOrderLineInput = z.infer<typeof supplierOrderLineInputSchema>;

export const supplierOrderInputSchema = z.object({
  supplierId: z.number().int().positive(),
  notes: z.string().trim().max(500).nullable().optional(),
  lines: z.array(supplierOrderLineInputSchema).min(1).max(1000),
});
export type SupplierOrderInput = z.infer<typeof supplierOrderInputSchema>;

export const supplierOrderScopeSchema = z.enum(['open', 'closed', 'all']);
export type SupplierOrderScope = z.infer<typeof supplierOrderScopeSchema>;

export interface SupplierOrderUnit {
  id: number;
  nameAr: string;
  /** Base units in one of this unit. */
  factor: number;
}

/** Something worth ordering: an open shortage or an item at/below its minimum. */
export interface SupplierOrderSuggestion {
  itemId: number;
  itemCode: number;
  itemNameAr: string;
  itemNameEn: string | null;
  barcode: string | null;
  /** Sellable stock now, base units. */
  stockBase: number;
  minStock: number;
  maxStock: number | null;
  reason: 'shortage' | 'lowStock';
  shortageId: number | null;
  shortageNote: string | null;
  /** Supplier of the item's most recent confirmed purchase; null if never bought. */
  suggestedSupplierId: number | null;
  suggestedSupplierName: string | null;
  /** Suggested unit and quantity in it. */
  unitId: number;
  qtyInUnit: number;
  /** The item's units, largest first. */
  units: SupplierOrderUnit[];
}

export interface SupplierOrderRow {
  id: number;
  serial: number;
  supplierId: number;
  supplierName: string;
  supplierPhone: string | null;
  status: SupplierOrderStatus;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  sentAt: string | null;
  receivedAt: string | null;
  cancelledAt: string | null;
  purchaseInvoiceId: number | null;
  purchaseInvoiceSerial: number | null;
  lineCount: number;
}

export interface SupplierOrderLineRow {
  id: number;
  lineNo: number;
  itemId: number;
  itemCode: number;
  itemNameAr: string;
  itemNameEn: string | null;
  unitId: number;
  unitNameAr: string;
  qtyInUnit: number;
  shortageId: number | null;
  stockBase: number;
  units: SupplierOrderUnit[];
}

export interface SupplierOrderDetail extends SupplierOrderRow {
  lines: SupplierOrderLineRow[];
}
