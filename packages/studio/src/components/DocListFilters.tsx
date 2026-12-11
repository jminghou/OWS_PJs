'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { PLATFORMS, PLATFORM_META } from '../constants';
import type { Document, EditorOptions, Platform } from '../types';
import { PlatformIcon } from './PlatformIcon';

export const DOC_LIST_FILTER_KEY = 'ows-studio-doclist-filter';

export interface DocListFilterState {
  languages: string[];
  platforms: Platform[];
}

export const EMPTY_DOC_LIST_FILTER: DocListFilterState = {
  languages: [],
  platforms: [],
};

const VALID_PLATFORMS = new Set<string>(PLATFORMS);

const FALLBACK_LANG_NAMES: Record<string, string> = {
  'zh-TW': '繁體中文',
  'zh-CN': '簡體中文',
  en: 'English',
  ja: '日本語',
  ko: '한국어',
};

export function loadDocListFilter(): DocListFilterState {
  if (typeof window === 'undefined') return EMPTY_DOC_LIST_FILTER;
  try {
    const raw = window.localStorage.getItem(DOC_LIST_FILTER_KEY);
    if (!raw) return EMPTY_DOC_LIST_FILTER;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return EMPTY_DOC_LIST_FILTER;
    }
    const obj = parsed as Record<string, unknown>;
    const languages = Array.isArray(obj.languages)
      ? Array.from(
          new Set(
            obj.languages
              .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
              .map((v) => v.trim()),
          ),
        )
      : [];
    const platforms = Array.isArray(obj.platforms)
      ? Array.from(
          new Set(
            obj.platforms.filter(
              (v): v is Platform => typeof v === 'string' && VALID_PLATFORMS.has(v),
            ),
          ),
        )
      : [];
    return { languages, platforms };
  } catch {
    return EMPTY_DOC_LIST_FILTER;
  }
}

export function saveDocListFilter(filter: DocListFilterState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      DOC_LIST_FILTER_KEY,
      JSON.stringify({
        languages: filter.languages,
        platforms: filter.platforms,
      }),
    );
  } catch {
    // ignore storage errors
  }
}

interface FilterOption {
  value: string;
  label: string;
  sublabel?: string;
  icon?: ReactNode;
}

interface CompactMultiSelectProps {
  label: string;
  options: FilterOption[];
  selected: string[];
  onChange: (next: string[]) => void;
  width?: number;
}

function computeFixedPos(rect: DOMRect, popW: number, estH: number): { left: number; top: number } {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 768;
  const left = Math.max(8, Math.min(rect.left, vw - popW - 8));
  const spaceBelow = vh - rect.bottom - 8;
  const top = spaceBelow < Math.min(estH, 220) && rect.top > spaceBelow
    ? Math.max(8, rect.top - Math.min(estH, rect.top - 8) - 4)
    : Math.max(8, Math.min(rect.bottom + 4, vh - 120));
  return { left, top };
}

function CompactMultiSelect({
  label,
  options,
  selected,
  onChange,
  width = 196,
}: CompactMultiSelectProps) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onResize = () => setOpen(false);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, [open]);

  const toggleOpen = () => {
    if (open) {
      setOpen(false);
      return;
    }
    const rect = btnRef.current?.getBoundingClientRect();
    if (rect) {
      const estH = Math.min(300, (options.length + 1) * 30 + 48);
      setPos(computeFixedPos(rect, width, estH));
    }
    setOpen(true);
  };

  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const isAll = selected.length === 0;

  const toggleValue = (val: string) => {
    if (selectedSet.has(val)) {
      onChange(selected.filter((v) => v !== val));
    } else {
      onChange([...selected, val]);
    }
  };

  return (
    <div className="relative inline-flex">
      <button
        ref={btnRef}
        type="button"
        onClick={toggleOpen}
        aria-expanded={open}
        aria-haspopup="listbox"
        title={isAll ? `${label}：全部` : `${label}（已選 ${selected.length} 項）`}
        className={`inline-flex items-center gap-1 h-7 px-2 rounded-md border text-xs whitespace-nowrap transition-colors ${
          !isAll
            ? 'border-admin-accent-500/70 bg-admin-accent-50/70 text-admin-accent-800 dark:bg-admin-accent-800/30 dark:text-admin-accent-100'
            : 'border-border bg-card text-foreground hover:bg-muted'
        }`}
      >
        <span>{label}</span>
        {!isAll && (
          <span className="inline-flex items-center justify-center min-w-[16px] h-[16px] px-1 rounded-full text-[10px] font-semibold tabular-nums leading-none bg-admin-accent-600 text-white dark:bg-admin-accent-500">
            {selected.length}
          </span>
        )}
        <ChevronDown size={11} className="text-muted-foreground flex-shrink-0" />
      </button>

      {open && pos && (
        <>
          <div
            className="fixed inset-0 z-[70]"
            onClick={(e) => {
              e.stopPropagation();
              setOpen(false);
            }}
          />
          <div
            role="listbox"
            aria-label={label}
            aria-multiselectable="true"
            onClick={(e) => e.stopPropagation()}
            style={{ left: pos.left, top: pos.top, width, maxHeight: 'calc(100vh - 16px)' }}
            className="fixed z-[71] flex flex-col rounded-lg border border-border bg-popover text-popover-foreground shadow-lg text-xs overflow-hidden"
          >
            <div className="flex items-center justify-between px-2.5 py-1.5 border-b border-border/60 text-[11px] text-muted-foreground flex-shrink-0">
              <span>{label}</span>
              <button
                type="button"
                disabled={isAll}
                onClick={() => onChange([])}
                className="hover:text-foreground disabled:opacity-40 disabled:pointer-events-none transition-colors"
              >
                清除
              </button>
            </div>

            <div className="overflow-y-auto py-1 max-h-[240px]">
              <button
                type="button"
                role="option"
                aria-selected={isAll}
                onClick={() => onChange([])}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left hover:bg-muted transition-colors"
              >
                <span
                  className={`inline-flex items-center justify-center w-3.5 h-3.5 rounded border flex-shrink-0 transition-colors ${
                    isAll
                      ? 'border-admin-accent-600 bg-admin-accent-600 text-white dark:border-admin-accent-500 dark:bg-admin-accent-500'
                      : 'border-border bg-card'
                  }`}
                >
                  {isAll && <Check size={10} strokeWidth={3} />}
                </span>
                <span className="truncate flex-1 text-foreground">全部</span>
              </button>

              {options.length > 0 && <div className="my-1 border-t border-border/60" />}

              {options.map((opt) => {
                const checked = selectedSet.has(opt.value);
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={checked}
                    onClick={() => toggleValue(opt.value)}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left hover:bg-muted transition-colors"
                  >
                    <span
                      className={`inline-flex items-center justify-center w-3.5 h-3.5 rounded border flex-shrink-0 transition-colors ${
                        checked
                          ? 'border-admin-accent-600 bg-admin-accent-600 text-white dark:border-admin-accent-500 dark:bg-admin-accent-500'
                          : 'border-border bg-card'
                      }`}
                    >
                      {checked && <Check size={10} strokeWidth={3} />}
                    </span>
                    {opt.icon && <span className="flex-shrink-0 inline-flex items-center">{opt.icon}</span>}
                    <span className="truncate flex-1 text-foreground">{opt.label}</span>
                    {opt.sublabel && (
                      <span className="text-[11px] font-mono text-muted-foreground flex-shrink-0">
                        {opt.sublabel}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

export interface DocListFiltersProps {
  documents: Document[];
  options?: EditorOptions | null;
  value: DocListFilterState;
  onChange: (next: DocListFilterState) => void;
}

export function DocListFilters({ documents, options, value, onChange }: DocListFiltersProps) {
  const languageOptions = useMemo<FilterOption[]>(() => {
    const present = new Set<string>();
    for (const d of documents) {
      if (d.language) present.add(d.language);
    }
    const ordered: string[] = [];
    const seen = new Set<string>();
    if (options?.languages) {
      for (const code of options.languages) {
        if (present.has(code) && !seen.has(code)) {
          ordered.push(code);
          seen.add(code);
        }
      }
    }
    const remaining = Array.from(present)
      .filter((code) => !seen.has(code))
      .sort((a, b) => a.localeCompare(b));
    for (const code of remaining) {
      ordered.push(code);
    }

    return ordered.map((code) => {
      const baseCode = code.split('-')[0];
      const resolved =
        options?.language_names?.[code]
        || FALLBACK_LANG_NAMES[code]
        || FALLBACK_LANG_NAMES[baseCode]
        || code;
      return {
        value: code,
        label: resolved,
        sublabel: resolved !== code ? code : undefined,
      };
    });
  }, [documents, options]);

  const platformOptions = useMemo<FilterOption[]>(() => {
    const present = new Set<Platform>();
    for (const d of documents) {
      if (d.platform) present.add(d.platform);
    }
    const ordered: Platform[] = [];
    const seen = new Set<Platform>();
    for (const p of PLATFORMS) {
      if (present.has(p) && !seen.has(p)) {
        ordered.push(p);
        seen.add(p);
      }
    }
    const remaining = Array.from(present)
      .filter((p) => !seen.has(p))
      .sort((a, b) => a.localeCompare(b));
    for (const p of remaining) {
      ordered.push(p);
    }

    return ordered.map((p) => ({
      value: p,
      label: PLATFORM_META[p]?.label ?? p,
      icon: <PlatformIcon platform={p} size={13} />,
    }));
  }, [documents]);

  const hasActiveFilter = value.languages.length > 0 || value.platforms.length > 0;

  return (
    <div className="px-2.5 py-1.5 border-b border-border/60 flex flex-wrap items-center gap-1.5 flex-shrink-0">
      <CompactMultiSelect
        label="語言"
        options={languageOptions}
        selected={value.languages}
        onChange={(languages) => onChange({ ...value, languages })}
        width={200}
      />
      <CompactMultiSelect
        label="平台"
        options={platformOptions}
        selected={value.platforms}
        onChange={(vals) => onChange({ ...value, platforms: vals as Platform[] })}
        width={188}
      />
      {hasActiveFilter && (
        <button
          type="button"
          onClick={() => onChange(EMPTY_DOC_LIST_FILTER)}
          className="ml-auto text-[11px] text-muted-foreground hover:text-foreground whitespace-nowrap px-1 transition-colors"
        >
          清除
        </button>
      )}
    </div>
  );
}
