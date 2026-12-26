/**
 * "Open the orders screen straight on a new order" — used by the النواقص
 * page's «اعمل طلبية» button. The orders screen takes the request on mount,
 * and on NEW_ORDER_EVENT when it is already open.
 */

export const NEW_ORDER_EVENT = 'pharmacy:new-supplier-order';

let pending = false;

export function requestNewOrder(): void {
  pending = true;
  window.dispatchEvent(new Event(NEW_ORDER_EVENT));
}

/** True once per request. */
export function takeNewOrderRequest(): boolean {
  const p = pending;
  pending = false;
  return p;
}
