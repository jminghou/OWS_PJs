import { PLATFORMS, STAGES } from './constants';
import { todayTaipeiYmd } from './episodeMatrix';
import type { DateRange } from './components/MonthRangeCalendar';
import type { EpisodeMatrixConfig, Platform, Stage } from './types';

export const QUEUE_FILTER_STORAGE_KEY = 'ows-studio-queue-filter';

export type QueueStatusOption = Stage | 'review_pending';

/** 預設為進行中佇列：包含除「已發布」與「封存」外的所有階段。 */
export const DEFAULT_ACTIVE_STAGES: readonly Stage[] = [
  'collect',
  'organize',
  'ideate',
  'write',
  'edit',
  'scheduled',
];

export interface QueueFilterState {
  languages: string[];
  platforms: Platform[];
  statuses: QueueStatusOption[];
  dateRange: DateRange;
  includeArchived: boolean;
}

const VALID_PLATFORMS = new Set<string>(PLATFORMS);
const VALID_STATUSES = new Set<string>([...STAGES, 'review_pending']);
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const TW_OFFSET_MS = 8 * 60 * 60 * 1000;

export function createDefaultQueueFilter(): QueueFilterState {
  return {
    languages: [],
    platforms: [],
    statuses: [...DEFAULT_ACTIVE_STAGES],
    dateRange: { start: null, end: null },
    includeArchived: false,
  };
}

function sanitizeDateRange(raw: unknown): DateRange {
  if (!raw || typeof raw !== 'object') {
    return { start: null, end: null };
  }
  const obj = raw as Record<string, unknown>;
  const start = typeof obj.start === 'string' && YMD_RE.test(obj.start) ? obj.start : null;
  const end = typeof obj.end === 'string' && YMD_RE.test(obj.end) ? obj.end : null;
  return { start, end: start ? end : null };
}

export function loadPersistedQueueFilter(): QueueFilterState | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(QUEUE_FILTER_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const obj = parsed as Record<string, unknown>;

    const languages = Array.isArray(obj.languages)
      ? Array.from(new Set(obj.languages.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)))
      : [];

    const platforms = Array.isArray(obj.platforms)
      ? Array.from(new Set(obj.platforms.filter((v): v is Platform => typeof v === 'string' && VALID_PLATFORMS.has(v))))
      : [];

    const statuses = Array.isArray(obj.statuses)
      ? Array.from(new Set(obj.statuses.filter((v): v is QueueStatusOption => typeof v === 'string' && VALID_STATUSES.has(v))))
      : [...DEFAULT_ACTIVE_STAGES];

    const dateRange = sanitizeDateRange(obj.dateRange);
    const includeArchived = typeof obj.includeArchived === 'boolean' ? obj.includeArchived : false;

    return { languages, platforms, statuses, dateRange, includeArchived };
  } catch {
    return null;
  }
}

export function saveQueueFilter(filter: QueueFilterState): void {
  if (typeof window === 'undefined') return;
  try {
    // 僅持久化篩選條件，搜尋關鍵字不寫入 localStorage
    const payload: QueueFilterState = {
      languages: filter.languages,
      platforms: filter.platforms,
      statuses: filter.statuses,
      dateRange: filter.dateRange,
      includeArchived: filter.includeArchived,
    };
    window.localStorage.setItem(QUEUE_FILTER_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage errors
  }
}

/**
 * 取得工作佇列的初始篩選條件：目前優先讀取 localStorage 持久化紀錄，否則回傳預設進行中佇列。
 *
 * 未來擴充點（依負責人預設篩選）：
 * 目前集數矩陣設定（EpisodeMatrixConfig.languages[].owner）的負責人欄位尚未填入，
 * 未來可在此依據登入者身分與 config.languages[].owner 決定未持久化時的預設篩選（例如預選該負責人的語言）。
 * 目前刻意不實作負責人邏輯。
 */
export function getDefaultQueueFilter(_config?: EpisodeMatrixConfig | null): QueueFilterState {
  return loadPersistedQueueFilter() ?? createDefaultQueueFilter();
}

export function isStatusSelectionDefault(statuses: readonly QueueStatusOption[]): boolean {
  if (statuses.length !== DEFAULT_ACTIVE_STAGES.length) return false;
  const set = new Set<QueueStatusOption>(statuses);
  return DEFAULT_ACTIVE_STAGES.every((s) => set.has(s));
}

export function isQueueFilterActive(filter: QueueFilterState, search: string): boolean {
  return Boolean(
    search.trim()
    || filter.languages.length > 0
    || filter.platforms.length > 0
    || filter.dateRange.start !== null
    || filter.dateRange.end !== null
    || filter.includeArchived
    || !isStatusSelectionDefault(filter.statuses),
  );
}

/** 將後端儲存的 naive UTC ISO 字串解析為 epoch 毫秒。 */
export function parseStoredUtcMs(value?: string | null): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const withT = trimmed.includes(' ') && !trimmed.includes('T') ? trimmed.replace(' ', 'T') : trimmed;
  const normalized = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(withT) ? withT : `${withT}Z`;
  const ms = Date.parse(normalized);
  return Number.isNaN(ms) ? null : ms;
}

/** 將後端儲存的 naive UTC ISO 字串格式化為台北時間 MM/DD HH:mm。 */
export function formatTaipeiMdHm(value?: string | null): string {
  const ms = parseStoredUtcMs(value);
  if (ms === null) return '—';
  const tw = new Date(ms + TW_OFFSET_MS);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(tw.getUTCMonth() + 1)}/${pad(tw.getUTCDate())} ${pad(tw.getUTCHours())}:${pad(tw.getUTCMinutes())}`;
}

/** 完整台北時間字串（供滑鼠懸停提示使用）。 */
export function formatTaipeiFull(value?: string | null): string {
  const ms = parseStoredUtcMs(value);
  if (ms === null) return '';
  const tw = new Date(ms + TW_OFFSET_MS);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${tw.getUTCFullYear()}/${pad(tw.getUTCMonth() + 1)}/${pad(tw.getUTCDate())} ${pad(tw.getUTCHours())}:${pad(tw.getUTCMinutes())}（台北時間）`;
}

/** 格式化日期範圍按鈕上的精簡顯示文字。 */
export function formatDateRangeButtonLabel(range: DateRange): string {
  if (!range.start) return '';
  const currentYear = Number(todayTaipeiYmd().slice(0, 4));
  const fmt = (ymd: string): string => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
    if (!m) return ymd;
    const year = Number(m[1]);
    const md = `${Number(m[2])}/${Number(m[3])}`;
    return year === currentYear ? md : `${year}/${md}`;
  };
  if (!range.end || range.end === range.start) return fmt(range.start);
  return `${fmt(range.start)} - ${fmt(range.end)}`;
}
