import { useI18n } from '../shared/i18n/index.ts';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { registerBackLayer } from './back-layers.ts';
import { Icon } from './icon.tsx';
import type { JSX } from 'react';

export interface SearchableSelectOption {
  value: string;
  label: string;
}
export function SearchableSelect({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  options: SearchableSelectOption[];
  disabled?: boolean;
  onChange: (value: string) => void;
}): JSX.Element {
  const { t } = useI18n();
  const [open, setOpen] = useState(false),
    [query, setQuery] = useState('');
  const ref = useRef<HTMLDivElement>(null),
    menu = useRef<HTMLDivElement>(null);
  function dismiss() {
    setOpen(false);
    ref.current?.querySelector<HTMLElement>('.searchable-select-trigger')?.focus({ preventScroll: true });
  }
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  useLayoutEffect(() => {
    if (!open || !menu.current) return;
    const panel = menu.current;
    const unregister = registerBackLayer(panel, dismiss);
    const position = () => {
      const trigger = ref.current?.querySelector('.searchable-select-trigger');
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect(),
        viewport = window.visualViewport;
      const left = viewport?.offsetLeft ?? 0,
        top = viewport?.offsetTop ?? 0,
        width = viewport?.width ?? innerWidth,
        height = viewport?.height ?? innerHeight;
      const below = top + height - rect.bottom - 18,
        above = rect.top - top - 18;
      const upwards = below < 180 && above > below,
        space = Math.max(96, upwards ? above : below);
      panel.style.width = Math.min(Math.max(rect.width, 240), width - 24) + 'px';
      panel.style.maxHeight = Math.min(320, space, height - 24) + 'px';
      panel.style.left = Math.max(left + 12, Math.min(rect.left, left + width - panel.offsetWidth - 12)) + 'px';
      panel.style.top =
        Math.max(
          top + 12,
          Math.min(
            upwards ? rect.top - panel.offsetHeight - 6 : rect.bottom + 6,
            top + height - panel.offsetHeight - 12,
          ),
        ) + 'px';
    };
    position();
    panel.querySelector('input')?.focus({ preventScroll: true });
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    window.visualViewport?.addEventListener('resize', position);
    window.visualViewport?.addEventListener('scroll', position);
    return () => {
      unregister();
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
      window.visualViewport?.removeEventListener('resize', position);
      window.visualViewport?.removeEventListener('scroll', position);
    };
  }, [open]);
  const selected = options.find((option) => option.value === value),
    filtered = useMemo(() => {
      const text = query.trim().toLocaleLowerCase();
      return text ? options.filter((option) => option.label.toLocaleLowerCase().includes(text)) : options;
    }, [options, query]);
  return (
    <div className="searchable-select" ref={ref}>
      <span className="searchable-select-label">{label}</span>
      <select
        aria-label={label}
        className="searchable-select-native"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.currentTarget.value)}
      >
        {!options.some((option) => option.value === '') && (
          <option key="empty" value="" disabled>
            {t('common.select.chooseSource')}
          </option>
        )}
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="searchable-select-trigger"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          setOpen(!open);
          setQuery('');
        }}
      >
        <span>{selected?.label ?? label}</span>
        <Icon name="chevron-down" size={16} />
      </button>
      {open && (
        <div
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              dismiss();
            }
          }}
          ref={menu}
          className="searchable-select-menu"
          role="listbox"
          aria-label={label}
        >
          <label className="searchable-select-search">
            <Icon name="search" size={14} />
            <input
              type="search"
              value={query}
              placeholder={t('common.select.searchPlaceholder')}
              aria-label={t('common.select.searchLabel', { label })}
              onInput={(event) => setQuery(event.currentTarget.value)}
            />
          </label>
          <div className="searchable-select-options">
            {filtered.length ? (
              filtered.map((option) => (
                <button
                  type="button"
                  role="option"
                  aria-selected={option.value === value}
                  key={option.value}
                  onClick={() => {
                    onChange(option.value);
                    setOpen(false);
                  }}
                >
                  <span>{option.label}</span>
                  {option.value === value && <Icon name="check" size={14} />}
                </button>
              ))
            ) : (
              <p>{t('common.select.noMatch')}</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
