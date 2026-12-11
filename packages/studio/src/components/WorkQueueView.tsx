'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Calendar, Check, ChevronDown, Loader2, Search, X } from 'lucide-react';
import { documentApi, workQueueApi } from '../api';
import { PLATFORMS, PLATFORM_META, STAGES, STAGE_META, STUDIO_ROUTES } from '../constants';
import { useEpisodeMatrixConfig } from '../episodeMatrix';
import {
  createDefaultQueueFilter,
  formatDateRangeButtonLabel,
  formatTaipeiFull,
  formatTaipeiMdHm,
  getDefaultQueueFilter,
  isQueueFilterActive,
  isStatusSelectionDefault,
  parseStoredUtcMs,
  saveQueueFilter,
} from '../queueFilter';
import type { QueueFilterState, QueueStatusOption } from '../queueFilter';
import type { EditorOptions, Pagination, Platform, Stage, WorkQueueItem } from '../types';
import { MonthRangeCalendar } from './MonthRangeCalendar';
import type { DateRange } from './MonthRangeCalendar';
import { PlatformIcon } from './PlatformIcon';
import { EmptyState, LanguageBadge, StageBadge, btnGhost, btnPrimary, formatDate, relativeTime } from './ui';

const PER_PAGE = 50;

const STAGE_DOT_CLS: Record<Stage, string> = {
  collect: 'bg-gray-400',
  organize: 'bg-slate-500',
  ideate: 'bg-violet-500',
  write: 'bg-blue-500',
  edit: 'bg-amber-500',
  scheduled: 'bg-orange-500',
  published: 'bg-emerald-500',
  archived: 'bg-gray-300 dark:bg-gray-600',
};

const FALLBACK_LANG_NAMES: Record<string, string> = {
  'zh-TW': '繁體中文',
  'zh-CN': '簡體中文',
  en: 'English',
  ja: '日本語',
  ko: '한국어',
};

interface MultiSelectOption {
  value: string;
  label: string;
  sublabel?: string;
  icon?: ReactNode;
  dotClassName?: string;
  dividerBefore?: boolean;
}

interface MultiSelectDropdownProps {
  label: string;
  options: MultiSelectOption[];
  selected: string[];
  onChange: (next: string[]) => void;
  width?: number;
  highlighted?: boolean;
  badgeCount?: number;
  footer?: ReactNode;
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

function MultiSelectDropdown({
  label,
  options,
  selected,
  onChange,
  width = 216,
  highlighted,
  badgeCount,
  footer,
}: MultiSelectDropdownProps) {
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
      const estH = Math.min(340, options.length * 30 + (footer ? 76 : 44));
      setPos(computeFixedPos(rect, width, estH));
    }
    setOpen(true);
  };

  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const toggleValue = (val: string) => {
    if (selectedSet.has(val)) {
      onChange(selected.filter((v) => v !== val));
    } else {
      onChange([...selected, val]);
    }
  };

  const isHighlighted = highlighted ?? selected.length > 0;
  const shownCount = badgeCount ?? selected.length;

  return (
    <div className="relative inline-flex">
      <button
        ref={btnRef}
        type="button"
        onClick={toggleOpen}
        aria-expanded={open}
        aria-haspopup="listbox"
        className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border text-xs whitespace-nowrap transition-colors ${
          isHighlighted
            ? 'border-admin-accent-500/70 bg-admin-accent-50/70 text-admin-accent-800 dark:bg-admin-accent-800/30 dark:text-admin-accent-100'
            : 'border-border bg-card text-foreground hover:bg-muted'
        }`}
      >
        <span>{label}</span>
        {shownCount > 0 && (
          <span
            className={`inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full text-[11px] font-semibold tabular-nums leading-none ${
              isHighlighted
                ? 'bg-admin-accent-600 text-white dark:bg-admin-accent-500'
                : 'bg-muted text-muted-foreground'
            }`}
          >
            {shownCount}
          </span>
        )}
        <ChevronDown size={12} className="text-muted-foreground flex-shrink-0" />
      </button>

      {open && pos && (
        <>
          <div className="fixed inset-0 z-[70]" onClick={() => setOpen(false)} />
          <div
            role="listbox"
            aria-label={label}
            aria-multiselectable="true"
            style={{ left: pos.left, top: pos.top, width, maxHeight: 'calc(100vh - 16px)' }}
            className="fixed z-[71] flex flex-col rounded-lg border border-border bg-popover text-popover-foreground shadow-lg text-xs overflow-hidden"
          >
            {options.length > 0 && (
              <div className="flex items-center justify-between px-2.5 py-1.5 border-b border-border/60 text-[11px] text-muted-foreground flex-shrink-0">
                <span>{label}</span>
                <div className="inline-flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onChange(options.map((o) => o.value))}
                    className="hover:text-foreground transition-colors"
                  >
                    全選
                  </button>
                  <button
                    type="button"
                    onClick={() => onChange([])}
                    className="hover:text-foreground transition-colors"
                  >
                    清除
                  </button>
                </div>
              </div>
            )}

            <div className="overflow-y-auto py-1 max-h-[260px]">
              {options.length === 0 ? (
                <div className="px-3 py-2 text-muted-foreground text-center">沒有可用選項</div>
              ) : (
                options.map((opt) => {
                  const checked = selectedSet.has(opt.value);
                  return (
                    <div key={opt.value}>
                      {opt.dividerBefore && <div className="my-1 border-t border-border/60" />}
                      <button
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
                        {opt.dotClassName && (
                          <span className={`w-2 h-2 rounded-full flex-shrink-0 ${opt.dotClassName}`} />
                        )}
                        <span className="truncate flex-1 text-foreground">{opt.label}</span>
                        {opt.sublabel && (
                          <span className="text-[11px] font-mono text-muted-foreground flex-shrink-0">
                            {opt.sublabel}
                          </span>
                        )}
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            {footer && (
              <div className="border-t border-border/60 px-2.5 py-2 flex-shrink-0 bg-muted/20">
                {footer}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export function WorkQueueView() {
  const router = useRouter();
  const { config: matrixConfig } = useEpisodeMatrixConfig();

  const [filter, setFilter] = useState<QueueFilterState>(createDefaultQueueFilter);
  const [hydrated, setHydrated] = useState(false);
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);

  const [editorOptions, setEditorOptions] = useState<EditorOptions | null>(null);
  const [seenLanguages, setSeenLanguages] = useState<string[]>([]);
  const [items, setItems] = useState<WorkQueueItem[]>([]);
  const [pagination, setPagination] = useState<Pagination | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  // 日期範圍彈出層
  const [dateOpen, setDateOpen] = useState(false);
  const [datePos, setDatePos] = useState<{ left: number; top: number } | null>(null);
  const dateBtnRef = useRef<HTMLButtonElement | null>(null);

  const reqIdRef = useRef(0);
  const didInitRef = useRef(false);

  // 掛載後自 localStorage 還原持久化篩選條件（避免 SSR hydration 不一致）
  useEffect(() => {
    if (didInitRef.current) return;
    didInitRef.current = true;
    setFilter(getDefaultQueueFilter(matrixConfig));
    setHydrated(true);
  }, [matrixConfig]);

  // 取得站台語系設定供語言下拉選單使用
  useEffect(() => {
    documentApi.options().then(setEditorOptions).catch(() => {});
  }, []);

  // 搜尋關鍵字去抖（不寫入 localStorage）
  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch((prev) => {
        if (prev !== searchInput) setPage(1);
        return searchInput;
      });
    }, 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  // Esc / resize 關閉日期浮層
  useEffect(() => {
    if (!dateOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDateOpen(false);
    };
    const onResize = () => setDateOpen(false);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, [dateOpen]);

  const updateFilter = useCallback((updater: (prev: QueueFilterState) => QueueFilterState) => {
    setFilter((prev) => {
      const next = updater(prev);
      saveQueueFilter(next);
      return next;
    });
    setPage(1);
  }, []);

  const resetFilters = useCallback(() => {
    const fresh = createDefaultQueueFilter();
    setFilter(fresh);
    saveQueueFilter(fresh);
    setSearchInput('');
    setDebouncedSearch('');
    setPage(1);
    setDateOpen(false);
  }, []);

  // 載入工作佇列
  useEffect(() => {
    if (!hydrated) return;
    const reqId = ++reqIdRef.current;
    setLoading(true);
    setError(null);

    const selectedStages = filter.statuses.filter((s): s is Stage => s !== 'review_pending');
    const reviewPending = filter.statuses.includes('review_pending');
    const rangeStart = filter.dateRange.start || undefined;
    const rangeEnd = filter.dateRange.start ? (filter.dateRange.end ?? filter.dateRange.start) : undefined;

    workQueueApi
      .list({
        language: filter.languages.length > 0 ? filter.languages : undefined,
        platform: filter.platforms.length > 0 ? filter.platforms : undefined,
        stage: selectedStages.length > 0 ? selectedStages : undefined,
        review_pending: reviewPending ? 1 : undefined,
        q: debouncedSearch.trim() || undefined,
        from: rangeStart,
        to: rangeEnd,
        include_archived: filter.includeArchived ? 1 : undefined,
        page,
        per_page: PER_PAGE,
      })
      .then((res) => {
        if (reqId !== reqIdRef.current) return;
        setItems(res.items);
        setPagination(res.pagination);
        const langs = res.items.map((item) => item.language).filter(Boolean);
        if (langs.length > 0) {
          setSeenLanguages((prev) => {
            const merged = new Set(prev);
            let added = false;
            for (const code of langs) {
              if (!merged.has(code)) {
                merged.add(code);
                added = true;
              }
            }
            return added ? Array.from(merged) : prev;
          });
        }
      })
      .catch((e: unknown) => {
        if (reqId !== reqIdRef.current) return;
        setError(e instanceof Error ? e.message : '載入工作佇列失敗');
      })
      .finally(() => {
        if (reqId === reqIdRef.current) setLoading(false);
      });
  }, [hydrated, filter, debouncedSearch, page, reloadNonce]);

  // 語言下拉選項（合併集數矩陣設定、站台語系、已選與曾出現之語系）
  const languageOptions = useMemo<MultiSelectOption[]>(() => {
    const labelMap = new Map<string, string>();
    const orderedCodes: string[] = [];
    const addCode = (code: string, label?: string) => {
      const c = code.trim();
      if (!c) return;
      if (!labelMap.has(c)) {
        orderedCodes.push(c);
        labelMap.set(c, label?.trim() || '');
      } else if (label?.trim() && !labelMap.get(c)) {
        labelMap.set(c, label.trim());
      }
    };

    for (const lang of matrixConfig.languages) {
      addCode(lang.code, lang.label);
    }
    if (editorOptions) {
      for (const code of editorOptions.languages) {
        addCode(code, editorOptions.language_names[code]);
      }
    }
    for (const code of filter.languages) {
      addCode(code);
    }
    for (const code of seenLanguages) {
      addCode(code);
    }

    return orderedCodes.map((code) => {
      const resolved = labelMap.get(code) || FALLBACK_LANG_NAMES[code] || code;
      return {
        value: code,
        label: resolved,
        sublabel: resolved !== code ? code : undefined,
      };
    });
  }, [matrixConfig.languages, editorOptions, filter.languages, seenLanguages]);

  const platformOptions = useMemo<MultiSelectOption[]>(
    () =>
      PLATFORMS.map((p) => ({
        value: p,
        label: PLATFORM_META[p].label,
        icon: <PlatformIcon platform={p} size={13} />,
      })),
    [],
  );

  const statusOptions = useMemo<MultiSelectOption[]>(
    () => [
      ...STAGES.map((s) => ({
        value: s,
        label: STAGE_META[s].label,
        dotClassName: STAGE_DOT_CLS[s],
      })),
      {
        value: 'review_pending',
        label: '待校對',
        dotClassName: 'bg-violet-500',
        dividerBefore: true,
      },
    ],
    [],
  );

  const toggleDatePopover = () => {
    if (dateOpen) {
      setDateOpen(false);
      return;
    }
    const rect = dateBtnRef.current?.getBoundingClientRect();
    if (rect) {
      setDatePos(computeFixedPos(rect, 244, 290));
    }
    setDateOpen(true);
  };

  const handleDateRangeChange = (next: DateRange) => {
    updateFilter((prev) => ({ ...prev, dateRange: next }));
  };

  const handleRowClick = (e: ReactMouseEvent<HTMLTableRowElement>, docId: number) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('a, button, input, select')) return;
    const selection = typeof window !== 'undefined' ? window.getSelection()?.toString() : '';
    if (selection) return;
    router.push(STUDIO_ROUTES.workspace(docId));
  };

  const dateRangeLabel = formatDateRangeButtonLabel(filter.dateRange);
  const filterActive = isQueueFilterActive(filter, searchInput);
  const statusNonDefault = !isStatusSelectionDefault(filter.statuses) || filter.includeArchived;
  const nowMs = Date.now();

  const total = pagination?.total ?? 0;
  const currentPage = pagination?.page ?? page;
  const totalPages = Math.max(1, pagination?.pages ?? 1);
  const rangeStartNum = total === 0 ? 0 : (currentPage - 1) * (pagination?.per_page ?? PER_PAGE) + 1;
  const rangeEndNum = total === 0 ? 0 : Math.min(total, rangeStartNum + items.length - 1);

  return (
    <div className="w-full px-4 sm:px-6 py-4 sm:py-5 space-y-3">
      {/* 頁首 */}
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-baseline gap-2.5 min-w-0">
          <h1 className="text-lg font-semibold tracking-tight text-foreground">工作佇列</h1>
          {pagination && (
            <span className="text-xs text-muted-foreground tabular-nums">
              共 {pagination.total} 筆
            </span>
          )}
        </div>
        <Link
          href="/admin/articles"
          className="text-xs text-muted-foreground hover:text-foreground hover:underline whitespace-nowrap"
        >
          所有網站文章與既有文章接管
        </Link>
      </div>

      {/* 單列精簡篩選列 */}
      <div className="flex flex-wrap items-center gap-2">
        {/* 搜尋輸入框 */}
        <div className="relative flex-1 min-w-[180px] max-w-xs">
          <Search
            size={13}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
          />
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="搜尋標題或專案…"
            aria-label="搜尋文件標題或專案標題"
            className="w-full h-8 pl-8 pr-7 rounded-lg border border-border bg-card text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-admin-accent-500 focus:border-admin-accent-500"
          />
          {searchInput && (
            <button
              type="button"
              onClick={() => {
                setSearchInput('');
                setDebouncedSearch('');
                setPage(1);
              }}
              aria-label="清除搜尋"
              className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-muted-foreground hover:text-foreground"
            >
              <X size={12} />
            </button>
          )}
        </div>

        {/* 語言多選 */}
        <MultiSelectDropdown
          label="語言"
          options={languageOptions}
          selected={filter.languages}
          onChange={(languages) => updateFilter((prev) => ({ ...prev, languages }))}
          width={216}
        />

        {/* 平台多選 */}
        <MultiSelectDropdown
          label="平台"
          options={platformOptions}
          selected={filter.platforms}
          onChange={(vals) => updateFilter((prev) => ({ ...prev, platforms: vals as Platform[] }))}
          width={200}
        />

        {/* 狀態多選（底部附「含封存專案」切換） */}
        <MultiSelectDropdown
          label="狀態"
          options={statusOptions}
          selected={filter.statuses}
          onChange={(vals) => updateFilter((prev) => ({ ...prev, statuses: vals as QueueStatusOption[] }))}
          highlighted={statusNonDefault}
          width={208}
          footer={
            <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer select-none">
              <input
                type="checkbox"
                checked={filter.includeArchived}
                onChange={(e) => updateFilter((prev) => ({ ...prev, includeArchived: e.target.checked }))}
                className="rounded border-border"
              />
              <span>含封存專案</span>
            </label>
          }
        />

        {/* 日期範圍 */}
        <div className="relative inline-flex items-center">
          <button
            ref={dateBtnRef}
            type="button"
            onClick={toggleDatePopover}
            aria-expanded={dateOpen}
            aria-haspopup="dialog"
            className={`inline-flex items-center gap-1.5 h-8 px-2.5 text-xs whitespace-nowrap border transition-colors ${
              dateRangeLabel
                ? 'rounded-l-lg border-r-0 border-admin-accent-500/70 bg-admin-accent-50/70 text-admin-accent-800 dark:bg-admin-accent-800/30 dark:text-admin-accent-100'
                : 'rounded-lg border-border bg-card text-foreground hover:bg-muted'
            }`}
          >
            <Calendar size={13} className="flex-shrink-0" />
            <span className="tabular-nums">{dateRangeLabel || '日期'}</span>
          </button>
          {dateRangeLabel && (
            <button
              type="button"
              onClick={() => handleDateRangeChange({ start: null, end: null })}
              aria-label="清除日期範圍"
              title="清除日期範圍"
              className="inline-flex items-center justify-center h-8 px-1.5 rounded-r-lg border border-admin-accent-500/70 bg-admin-accent-50/70 text-admin-accent-800 hover:bg-admin-accent-100 dark:bg-admin-accent-800/30 dark:text-admin-accent-100 dark:hover:bg-admin-accent-800/50 transition-colors"
            >
              <X size={12} />
            </button>
          )}

          {dateOpen && datePos && (
            <>
              <div className="fixed inset-0 z-[70]" onClick={() => setDateOpen(false)} />
              <div
                role="dialog"
                aria-label="選擇到期日期範圍"
                style={{ left: datePos.left, top: datePos.top, maxHeight: 'calc(100vh - 16px)' }}
                className="fixed z-[71] w-[244px] overflow-y-auto rounded-lg border border-border bg-popover text-popover-foreground shadow-lg p-2.5 text-xs"
              >
                <MonthRangeCalendar value={filter.dateRange} onChange={handleDateRangeChange} />
              </div>
            </>
          )}
        </div>

        {/* 重設連結 */}
        {filterActive && (
          <button
            type="button"
            onClick={resetFilters}
            className="text-xs text-muted-foreground hover:text-foreground hover:underline whitespace-nowrap px-1"
          >
            重設
          </button>
        )}

        {loading && pagination && (
          <span className="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground">
            <Loader2 size={12} className="animate-spin" />
            更新中
          </span>
        )}
      </div>

      {/* 錯誤狀態 */}
      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setReloadNonce((n) => n + 1)}
            className="underline font-medium whitespace-nowrap"
          >
            重試
          </button>
        </div>
      )}

      {/* 清單主體 */}
      {loading && !pagination ? (
        <div className="rounded-xl border border-border bg-card py-14 flex items-center justify-center gap-2 text-xs text-muted-foreground">
          <Loader2 size={14} className="animate-spin" />
          <span>載入工作佇列…</span>
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-border bg-card">
          {filterActive ? (
            <EmptyState
              title="沒有符合篩選條件的文件"
              description="試著放寬語言、平台、狀態或日期範圍條件，或清除搜尋關鍵字。"
              action={
                <button type="button" onClick={resetFilters} className={btnGhost}>
                  重設篩選
                </button>
              }
            />
          ) : (
            <EmptyState
              title="目前沒有進行中的文件"
              description="到內容專案建立各平台草稿，就會自動出現在工作佇列中。"
              action={
                <Link href={STUDIO_ROUTES.projects} className={btnPrimary}>
                  前往內容專案
                </Link>
              }
            />
          )}
        </div>
      ) : (
        <div className="rounded-xl border border-border bg-card overflow-x-auto">
          <table className={`w-full text-[13px] border-collapse ${loading ? 'opacity-60 transition-opacity' : ''}`}>
            <thead>
              <tr className="border-b border-border bg-muted/40 text-[11px] font-medium text-muted-foreground">
                <th className="w-10 px-2 py-2 text-center whitespace-nowrap">平台</th>
                <th className="w-12 px-1.5 py-2 text-center whitespace-nowrap">語言</th>
                <th className="px-2.5 py-2 text-left min-w-[200px]">標題</th>
                <th className="hidden lg:table-cell px-2.5 py-2 text-left w-[180px] xl:w-[220px]">專案</th>
                <th className="px-2.5 py-2 text-left whitespace-nowrap">狀態</th>
                <th className="px-2.5 py-2 text-left whitespace-nowrap">到期</th>
                <th className="px-3 py-2 text-right whitespace-nowrap">更新</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {items.map((item) => {
                const displayTitle = item.title || '（無標題）';
                const dueMs = parseStoredUtcMs(item.due_at);
                const overdue =
                  dueMs !== null
                  && dueMs < nowMs
                  && item.stage !== 'published'
                  && item.stage !== 'archived';
                const platformLabel = PLATFORM_META[item.platform]?.label ?? item.platform;

                return (
                  <tr
                    key={item.id}
                    onClick={(e) => handleRowClick(e, item.id)}
                    className="h-9 hover:bg-muted/60 transition-colors cursor-pointer"
                  >
                    <td className="px-2 py-1 text-center">
                      <span
                        role="img"
                        aria-label={platformLabel}
                        title={platformLabel}
                        className="inline-flex items-center justify-center"
                      >
                        <PlatformIcon platform={item.platform} size={14} />
                      </span>
                    </td>
                    <td className="px-1.5 py-1 text-center">
                      <LanguageBadge language={item.language} />
                    </td>
                    <td className="px-2.5 py-1 max-w-[240px] sm:max-w-[320px] lg:max-w-[380px] xl:max-w-[520px]">
                      <Link
                        href={STUDIO_ROUTES.workspace(item.id)}
                        title={displayTitle}
                        className="block truncate font-medium text-foreground hover:text-admin-accent-600"
                      >
                        {displayTitle}
                      </Link>
                    </td>
                    <td className="hidden lg:table-cell px-2.5 py-1 max-w-[180px] xl:max-w-[220px]">
                      <span
                        title={item.project.title}
                        className="block truncate text-xs text-muted-foreground"
                      >
                        {item.project.title}
                      </span>
                    </td>
                    <td className="px-2.5 py-1 whitespace-nowrap">
                      <span className="inline-flex items-center gap-1">
                        <StageBadge stage={item.stage} />
                        {item.review_pending && (
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-medium bg-violet-100 text-violet-700 dark:bg-violet-900/50 dark:text-violet-200 whitespace-nowrap">
                            待校對
                          </span>
                        )}
                      </span>
                    </td>
                    <td
                      title={item.due_at ? formatTaipeiFull(item.due_at) : undefined}
                      className={`px-2.5 py-1 whitespace-nowrap tabular-nums text-xs ${
                        overdue
                          ? 'text-rose-600 dark:text-rose-400 font-medium'
                          : 'text-muted-foreground'
                      }`}
                    >
                      {formatTaipeiMdHm(item.due_at)}
                    </td>
                    <td
                      title={item.updated_at ? formatDate(item.updated_at, true) : undefined}
                      className="px-3 py-1 whitespace-nowrap text-right text-xs text-muted-foreground tabular-nums"
                    >
                      {relativeTime(item.updated_at)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* 分頁列 */}
      {pagination && pagination.total > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground pt-1">
          <span className="tabular-nums">
            顯示 {rangeStartNum}–{rangeEndNum} 筆，共 {pagination.total} 筆
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!pagination.has_prev || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className={`${btnGhost} text-xs py-1 px-2.5`}
            >
              上一頁
            </button>
            <span className="tabular-nums text-foreground">
              {currentPage} / {totalPages}
            </span>
            <button
              type="button"
              disabled={!pagination.has_next || loading}
              onClick={() => setPage((p) => p + 1)}
              className={`${btnGhost} text-xs py-1 px-2.5`}
            >
              下一頁
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
