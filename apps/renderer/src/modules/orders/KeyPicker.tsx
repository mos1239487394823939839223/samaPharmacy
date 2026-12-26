/**
 * A search box with a result list driven entirely from the keyboard:
 * type, ↑/↓ to move, Enter to pick, Esc to close. Keys are read by
 * `event.code` (CLAUDE.md rule 4).
 */

import { forwardRef, useEffect, useRef, useState, type ForwardedRef, type KeyboardEvent, type ReactNode } from 'react';
import { SearchInput } from '../../components/SearchInput';

interface Props<T> {
  label: string;
  placeholder: string;
  /** Results for a query; an empty query may return a starter list. */
  search: (query: string) => Promise<T[]>;
  keyOf: (row: T) => number;
  render: (row: T) => ReactNode;
  onPick: (row: T) => void;
  /** Called with Enter on text that matched nothing (e.g. a typed barcode). */
  onEnterUnmatched?: (text: string) => void;
  autoFocus?: boolean;
  /** Show the starter list (empty query) when the box gets focus. */
  showOnFocus?: boolean;
}

function KeyPickerInner<T>(
  { label, placeholder, search, keyOf, render, onPick, onEnterUnmatched, autoFocus, showOnFocus }: Props<T>,
  ref: ForwardedRef<HTMLInputElement>
) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<T[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const seq = useRef(0);
  const latestSearch = useRef(search);
  latestSearch.current = search;

  function run(q: string) {
    if (timer.current) clearTimeout(timer.current);
    const n = ++seq.current;
    timer.current = setTimeout(() => {
      void latestSearch.current(q).then((rows) => {
        if (n !== seq.current) return;
        setResults(rows);
        setActive(0);
      });
    }, 120);
  }

  useEffect(() => () => timer.current && clearTimeout(timer.current), []);

  function pick(row: T) {
    onPick(row);
    setQuery('');
    setResults([]);
    setOpen(false);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    const list = open ? results : [];
    if (e.code === 'ArrowDown') {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        run(query);
      } else if (list.length) setActive((i) => (i + 1) % list.length);
    } else if (e.code === 'ArrowUp') {
      e.preventDefault();
      if (list.length) setActive((i) => (i - 1 + list.length) % list.length);
    } else if (e.code === 'Enter' || e.code === 'NumpadEnter') {
      e.preventDefault();
      const row = list[active];
      if (row) pick(row);
      else if (query.trim() && onEnterUnmatched) {
        onEnterUnmatched(query.trim());
        setQuery('');
        setResults([]);
      }
    } else if (e.code === 'Escape' && open && list.length) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    }
  }

  return (
    <label className="formfield field-wrap orders-picker">
      <span className="formfield__label">{label}</span>
      <SearchInput
        ref={ref}
        className="field orders-picker__input"
        placeholder={placeholder}
        value={query}
        autoFocus={autoFocus}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
          if (e.target.value.trim() || showOnFocus) run(e.target.value);
          else setResults([]);
        }}
        onFocus={() => {
          if (showOnFocus || query.trim()) {
            setOpen(true);
            run(query);
          }
        }}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={onKeyDown}
        role="combobox"
        aria-expanded={open && results.length > 0}
      />
      {open && results.length > 0 && (
        <ul className="autocomplete orders-picker__list" role="listbox">
          {results.map((r, i) => (
            <li key={keyOf(r)} role="option" aria-selected={i === active}>
              <button
                type="button"
                tabIndex={-1}
                className={i === active ? 'orders-picker__opt orders-picker__opt--active' : 'orders-picker__opt'}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(r)}
              >
                {render(r)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </label>
  );
}

export const KeyPicker = forwardRef(KeyPickerInner) as <T>(
  props: Props<T> & { ref?: ForwardedRef<HTMLInputElement> }
) => ReturnType<typeof KeyPickerInner>;
