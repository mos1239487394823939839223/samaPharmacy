/** Text helpers for supplier orders: the WhatsApp message, errors, copying. */

import { decodeAppError, type SupplierOrderDetail } from '@pharmacy/shared';
import { ar } from '../../i18n/ar';
import { errorText } from '../../lib/errors';

const t = ar.orders;

function fill(template: string, params: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_m, k: string) => String(params[k] ?? ''));
}
export { fill };

/** Plain text for WhatsApp: pharmacy, date, then «1. الصنف — 3 علبة». */
export function whatsappText(order: SupplierOrderDetail, pharmacy: string, date: string): string {
  const lines = [
    fill(t.waGreeting, { pharmacy }),
    fill(t.sheetTo, { name: order.supplierName }),
    fill(t.sheetNo, { serial: order.serial }),
    fill(t.sheetDate, { date }),
    '',
    ...order.lines.map((l, i) => fill(t.waLine, { n: i + 1, item: l.itemNameAr, qty: l.qtyInUnit, unit: l.unitNameAr })),
  ];
  if (order.notes) lines.push('', fill(t.sheetNotes, { notes: order.notes }));
  lines.push('', t.sheetThanks);
  return lines.join('\n');
}

/** Arabic message for a failure, using this area's own error codes first. */
export function orderErrorText(err: unknown): string {
  const info = decodeAppError(err);
  const own = info ? (t.errors as Record<string, string>)[info.code] : undefined;
  if (info && own) {
    return own.replace(/\{(\w+)\}/g, (_m, k: string) => {
      const v = info.params[k];
      return v === undefined || v === null ? '' : String(v);
    });
  }
  return errorText(err);
}

/** Copy to the clipboard; falls back to a hidden textarea when the async API is unavailable. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}
