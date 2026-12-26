/**
 * Hand-off from a supplier order (طلبيات الموردين) to a new purchase invoice.
 *
 * The orders screen calls setPurchasePrefill(...) and then navigates to
 * 'purchases.invoices'. The purchases screen opens a new PurchaseForm when a
 * prefill is pending (on mount, and on PURCHASE_PREFILL_EVENT if it is
 * already open), and the form consumes it once with takePurchasePrefill().
 */

export interface PurchasePrefillLine {
  itemId: number;
  /** Unit to buy in; null = the item's default unit. */
  unitId: number | null;
  /** Quantity in that unit; null = leave blank for the pharmacist. */
  qtyInUnit: number | null;
}

export interface PurchasePrefill {
  supplierId: number | null;
  /** The order this invoice receives, if any (for marking it received). */
  orderId: number | null;
  lines: PurchasePrefillLine[];
}

export const PURCHASE_PREFILL_EVENT = 'pharmacy:purchase-prefill';

let pending: PurchasePrefill | null = null;

export function setPurchasePrefill(p: PurchasePrefill): void {
  pending = p;
  window.dispatchEvent(new Event(PURCHASE_PREFILL_EVENT));
}

export function hasPurchasePrefill(): boolean {
  return pending !== null;
}

/** Returns the pending prefill once, then clears it. */
export function takePurchasePrefill(): PurchasePrefill | null {
  const p = pending;
  pending = null;
  return p;
}
