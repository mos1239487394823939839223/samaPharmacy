/**
 * The home page while the till is locked (employee mode) — five very large
 * tiles for the day's work, nothing else. Each is one short word with a
 * one-line hint, numbered so a key press opens it:
 *
 *   1–5 (top row or Numpad)  open that tile
 *   arrows                    move between tiles
 *   Enter                     open the highlighted tile
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ScreenId } from '../lib/navigation';
import { usePageActive } from '../lib/workspace';
import { ar } from '../i18n/ar';
import { AlertIcon, CartIcon, ClipboardIcon, TruckIcon, UndoIcon } from './icons';
import { digitOf } from './OwnerPinDialog';
import '../styles/employee.css';

const t = ar.employee;

export interface WorkTile {
  id: keyof typeof ar.employee.tiles;
  screen: ScreenId;
  tone: 'sales' | 'stock' | 'purchases';
  icon: ReactNode;
}

/** The day's work, in the order the keys 1–5 open it. */
export const WORK_TILES: WorkTile[] = [
  { id: 'sale', screen: 'sales.invoices', tone: 'sales', icon: <CartIcon /> },
  { id: 'return', screen: 'sales.returnByInvoice', tone: 'sales', icon: <UndoIcon /> },
  { id: 'receive', screen: 'purchases.invoices', tone: 'purchases', icon: <TruckIcon /> },
  { id: 'orders', screen: 'purchases.orders', tone: 'purchases', icon: <ClipboardIcon /> },
  { id: 'shortages', screen: 'items.shortages', tone: 'stock', icon: <AlertIcon /> },
];

function isTyping(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  return (el as HTMLElement).isContentEditable === true;
}

/** How many tiles sit on the first row — for ↑/↓. */
function columnCount(tiles: HTMLElement[]): number {
  const top = tiles[0]?.offsetTop;
  if (top === undefined) return 1;
  return Math.max(1, tiles.filter((el) => el.offsetTop === top).length);
}

export function EmployeeHome({ onNavigate }: { onNavigate: (screen: ScreenId) => void }) {
  const active = usePageActive();
  const [cursor, setCursor] = useState(0);
  const refs = useRef<Array<HTMLButtonElement | null>>([]);

  const latest = useRef({ cursor, onNavigate });
  latest.current = { cursor, onNavigate };

  useEffect(() => {
    if (!active) return;
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
      // A key typed into the header search (or any field) is text, not a tile.
      if (isTyping(document.activeElement)) return;
      if (document.querySelector('.modal-backdrop')) return;

      const d = digitOf(e.code);
      if (d) {
        const tile = WORK_TILES[Number(d) - 1];
        if (tile) {
          e.preventDefault();
          latest.current.onNavigate(tile.screen);
        }
        return;
      }

      const tiles = refs.current.filter((el): el is HTMLButtonElement => Boolean(el));
      const onTile = tiles.includes(document.activeElement as HTMLButtonElement);
      const current = latest.current.cursor;

      if (e.code === 'Enter' || e.code === 'NumpadEnter') {
        // A focused tile handles Enter itself (it is a button).
        if (onTile) return;
        e.preventDefault();
        latest.current.onNavigate(WORK_TILES[current]!.screen);
        return;
      }

      const rtl = document.documentElement.dir !== 'ltr';
      const cols = columnCount(tiles);
      let step = 0;
      if (e.code === 'ArrowLeft') step = rtl ? 1 : -1;
      else if (e.code === 'ArrowRight') step = rtl ? -1 : 1;
      else if (e.code === 'ArrowDown') step = cols;
      else if (e.code === 'ArrowUp') step = -cols;
      else if (e.code === 'Home') step = -current;
      else if (e.code === 'End') step = WORK_TILES.length - 1 - current;
      else return;

      e.preventDefault();
      const next = onTile ? Math.min(WORK_TILES.length - 1, Math.max(0, current + step)) : current;
      setCursor(next);
      tiles[next]?.focus();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [active]);

  return (
    <section className="emp-home" aria-label={t.homeTitle}>
      <header className="emp-home__head">
        <h1 className="emp-home__title">{t.homeTitle}</h1>
        <p className="emp-home__subtitle">{t.homeSubtitle}</p>
      </header>

      <div className="emp-home__grid" role="group" aria-label={t.homeSubtitle}>
        {WORK_TILES.map((tile, i) => {
          const text = t.tiles[tile.id];
          return (
            <button
              key={tile.id}
              ref={(el) => {
                refs.current[i] = el;
              }}
              type="button"
              className="emp-tile"
              data-tone={tile.tone}
              data-autofocus={i === 0 ? '' : undefined}
              tabIndex={i === cursor ? 0 : -1}
              aria-keyshortcuts={String(i + 1)}
              onFocus={() => setCursor(i)}
              onClick={() => onNavigate(tile.screen)}
            >
              <kbd className="emp-tile__key" dir="ltr">
                {i + 1}
              </kbd>
              <span className="emp-tile__icon">{tile.icon}</span>
              <span className="emp-tile__word">{text.word}</span>
              <span className="emp-tile__hint">{text.hint}</span>
            </button>
          );
        })}
      </div>

      <p className="emp-home__keys">{t.homeKeysHint}</p>
    </section>
  );
}
