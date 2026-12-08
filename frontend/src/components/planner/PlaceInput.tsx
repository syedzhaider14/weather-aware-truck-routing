import clsx from 'clsx';
import { LoaderCircle, MapPin } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';

import { api } from '../../api/client';
import type { Place, PlaceValue } from '../../api/types';

interface Props {
  label: string;
  value: PlaceValue;
  onChange: (v: PlaceValue) => void;
  placeholder: string;
  icon: 'origin' | 'destination';
}

/** Accessible combobox with debounced, cancellable place suggestions. */
export function PlaceInput({ label, value, onChange, placeholder, icon }: Props) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState<Place[]>([]);
  const [active, setActive] = useState(-1);
  const [loading, setLoading] = useState(false);
  const typed = useRef(false);

  useEffect(() => {
    const q = value.label.trim();
    if (!typed.current || q.length < 2 || value.lat != null) {
      setResults([]);
      return;
    }
    const ctrl = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const found = await api.geocode(q, ctrl.signal);
        setResults(found);
        setActive(found.length ? 0 : -1);
        setOpen(true);
      } catch {
        /* aborted or failed — suggestions are best-effort; the server geocodes on submit */
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    }, 220);
    return () => {
      ctrl.abort();
      window.clearTimeout(timer);
    };
  }, [value.label, value.lat]);

  const choose = (p: Place) => {
    typed.current = false;
    onChange({ label: p.label, lat: p.lat, lon: p.lon, detail: p.detail });
    setOpen(false);
    setResults([]);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!open || results.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => (a + 1) % results.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => (a - 1 + results.length) % results.length);
    } else if (e.key === 'Enter' && active >= 0) {
      e.preventDefault();
      choose(results[active]);
    } else if (e.key === 'Escape') {
      setOpen(false);
    }
  };

  const listId = `${id}-list`;
  return (
    <div className="relative">
      <label htmlFor={id} className="label">
        {label}
      </label>
      <div className="relative">
        <span
          className={clsx(
            'pointer-events-none absolute top-1/2 left-3 h-2.5 w-2.5 -translate-y-1/2 rounded-full border-2',
            icon === 'origin' ? 'border-ink-2' : 'border-ink bg-ink',
          )}
        />
        <input
          id={id}
          role="combobox"
          aria-expanded={open && results.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
          autoComplete="off"
          spellCheck={false}
          className="field pr-9 pl-8"
          placeholder={placeholder}
          value={value.label}
          onChange={(e) => {
            typed.current = true;
            onChange({ label: e.target.value });
          }}
          onFocus={() => results.length && setOpen(true)}
          onBlur={() => window.setTimeout(() => setOpen(false), 120)}
          onKeyDown={onKeyDown}
        />
        {loading && (
          <LoaderCircle className="absolute top-1/2 right-3 h-4 w-4 -translate-y-1/2 animate-spin text-ink-3" />
        )}
        {!loading && value.lat != null && (
          <MapPin className="absolute top-1/2 right-3 h-4 w-4 -translate-y-1/2 text-ink-3" aria-label="Location set" />
        )}
      </div>
      {value.detail && value.lat != null && <p className="mt-1 truncate text-xs text-ink-3">{value.detail}</p>}
      {open && results.length > 0 && (
        <ul
          id={listId}
          role="listbox"
          className="glass scroll-thin absolute z-30 mt-1 max-h-72 w-full overflow-auto rounded-lg py-1"
        >
          {results.map((p, i) => (
            <li
              key={`${p.label}-${p.lat}-${p.lon}`}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(p);
              }}
              onMouseEnter={() => setActive(i)}
              className={clsx('cursor-pointer px-3 py-2', i === active && 'bg-hover')}
            >
              <div className="truncate text-sm text-ink">{p.label}</div>
              {p.detail && <div className="truncate text-xs text-ink-3">{p.detail}</div>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
