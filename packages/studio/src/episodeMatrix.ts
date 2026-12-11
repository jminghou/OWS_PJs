'use client';

/**
 * 集數矩陣（Episode Matrix）共用狀態快取、週次計算（台灣時區 UTC+8）、URL 驗證與顯示標籤。
 * 停用時預設為 enabled: false，未載入前不閃現矩陣元件。
 */
import { useEffect, useState } from 'react';
import { episodeMatrixApi } from './api';
import type {
  EpisodeMatrixConfig,
  EpisodeMatrixConfigResponse,
  LinkStatus,
  MatrixDocBadge,
  WeekExceptionKind,
} from './types';

export const DEFAULT_DISABLED_MATRIX_CONFIG: EpisodeMatrixConfig = {
  enabled: false,
  master_language: 'zh-TW',
  episode_code_format: 'EP{year}-W{week:02d}-{seq:02d}',
  languages: [],
  platforms: [],
  language_platforms: {},
  link_types: ['podcast_host', 'youtube', 'drive', 'audio_master', 'video_master', 'other'],
};

export const LINK_TYPE_LABELS: Record<string, string> = {
  podcast_host: 'Podcast 託管',
  youtube: 'YouTube',
  drive: '雲端硬碟',
  audio_master: '音檔母帶',
  video_master: '影片母帶',
  other: '其他',
};

export function linkTypeLabel(type: string): string {
  return LINK_TYPE_LABELS[type] ?? type;
}

export const LINK_STATUS_META: Record<LinkStatus, { label: string; className: string }> = {
  draft:     { label: '草稿',   className: 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300' },
  ready:     { label: '就緒',   className: 'bg-blue-50 text-blue-700 dark:bg-blue-900/40 dark:text-blue-200' },
  published: { label: '已發布', className: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-200' },
  broken:    { label: '失效',   className: 'bg-rose-50 text-rose-700 dark:bg-rose-900/40 dark:text-rose-200' },
};

export const MATRIX_BADGE_META: Record<MatrixDocBadge, { label: string; short: string; className: string }> = {
  overdue:        { label: '逾期',     short: '逾期',   className: 'bg-rose-100 text-rose-700 dark:bg-rose-900/50 dark:text-rose-200' },
  missing_link:   { label: '缺連結',   short: '缺連結', className: 'bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200' },
  review_pending: { label: '待校對',   short: '待校對', className: 'bg-violet-100 text-violet-700 dark:bg-violet-900/50 dark:text-violet-200' },
  source_changed: { label: '母稿更新', short: '母稿改', className: 'bg-sky-100 text-sky-700 dark:bg-sky-900/50 dark:text-sky-200' },
};

export const EXCEPTION_KIND_META: Record<WeekExceptionKind, { label: string; className: string }> = {
  overdue:              { label: '逾期',               className: 'bg-rose-50 text-rose-700 dark:bg-rose-900/40 dark:text-rose-200' },
  due_soon_unscheduled: { label: '72 小時內到期未排程', className: 'bg-orange-50 text-orange-700 dark:bg-orange-900/40 dark:text-orange-200' },
  missing_link:         { label: '缺連結',             className: 'bg-amber-50 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200' },
  review_pending:       { label: '待校對',             className: 'bg-violet-50 text-violet-700 dark:bg-violet-900/40 dark:text-violet-200' },
};

export const TEMPLATE_SKIP_REASON_LABELS: Record<string, string> = {
  already_exists: '已存在（略過）',
  skipped_blog_not_requested: '部落格預設不自動建立',
  skipped_blog_translation: '部落格多語翻譯請在工作區建立',
  skipped_blog_extra_slot: '部落格僅支援單一槽位',
  skipped_blog_language_not_enabled: '網站尚未啟用此部落格語系',
  work_language_exists: '同組語言版本已存在',
};

// ==================== URL 驗證（與後端 validate_url 一致） ====================

export function validateExternalUrl(raw: string): string | null {
  const s = raw.trim();
  if (!s) return '連結網址不可為空';
  if (s.length > 500) return '連結網址不可超過 500 字元';
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code < 32 || /\s/.test(s[i])) {
      return '連結網址不可包含空白或控制字元';
    }
  }
  try {
    const parsed = new URL(s);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
      return '連結網址必須為有效的 http 或 https 網址';
    }
    return null;
  } catch {
    return '連結網址必須為有效的 http 或 https 網址';
  }
}

// ==================== ISO 週次工具（台灣時區 UTC+8） ====================

const TW_OFFSET_MS = 8 * 60 * 60 * 1000;
const ISO_WEEK_RE = /^(\d{4})-W(\d{2})$/;

function isoWeekFromUtcCalendar(year: number, monthIndex: number, day: number): string {
  // 以 UTC 計算 ISO-8601 週次（週一為首日，含 1/4 的那週為 W01）
  const d = new Date(Date.UTC(year, monthIndex, day));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const isoYear = d.getUTCFullYear();
  const yearStart = new Date(Date.UTC(isoYear, 0, 1));
  const weekNo = Math.ceil((((d.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  return `${String(isoYear).padStart(4, '0')}-W${String(weekNo).padStart(2, '0')}`;
}

export function currentIsoWeekTw(now: Date = new Date()): string {
  const tw = new Date(now.getTime() + TW_OFFSET_MS);
  return isoWeekFromUtcCalendar(tw.getUTCFullYear(), tw.getUTCMonth(), tw.getUTCDate());
}

export function isoWeekFromStoredUtc(value?: string | null): string | null {
  if (!value) return null;
  const normalized = value.endsWith('Z') || value.includes('+') ? value : `${value}Z`;
  const d = new Date(normalized);
  if (Number.isNaN(d.getTime())) return null;
  return currentIsoWeekTw(d);
}

export function formatYmd(year: number, monthIndex: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function todayTaipeiYmd(now: Date = new Date()): string {
  const tw = new Date(now.getTime() + TW_OFFSET_MS);
  return formatYmd(tw.getUTCFullYear(), tw.getUTCMonth(), tw.getUTCDate());
}

/** 將後端儲存的 naive UTC ISO 字串（+8h）轉成台北日期 YYYY-MM-DD。 */
export function taipeiDateFromStoredUtc(value?: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const withT = trimmed.includes(' ') && !trimmed.includes('T') ? trimmed.replace(' ', 'T') : trimmed;
  const normalized = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(withT) ? withT : `${withT}Z`;
  const d = new Date(normalized);
  if (Number.isNaN(d.getTime())) return null;
  return todayTaipeiYmd(d);
}

export function parseIsoWeekMonday(weekStr: string): Date | null {
  const m = ISO_WEEK_RE.exec(weekStr.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const week = Number(m[2]);
  if (week < 1 || week > 53) return null;
  // ISO W01 必含 1/4；先求該年 W01 週一
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const jan4Day = jan4.getUTCDay() || 7;
  const w1Monday = new Date(Date.UTC(year, 0, 4 - (jan4Day - 1)));
  const targetMonday = new Date(w1Monday.getTime() + (week - 1) * 7 * 86400000);
  // 反算確認不是無效的 W53
  const check = isoWeekFromUtcCalendar(
    targetMonday.getUTCFullYear(),
    targetMonday.getUTCMonth(),
    targetMonday.getUTCDate(),
  );
  return check === weekStr.trim() ? targetMonday : null;
}

export function shiftIsoWeek(weekStr: string, deltaWeeks: number): string {
  const monday = parseIsoWeekMonday(weekStr) ?? parseIsoWeekMonday(currentIsoWeekTw())!;
  const shifted = new Date(monday.getTime() + deltaWeeks * 7 * 86400000);
  return isoWeekFromUtcCalendar(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate());
}

export function formatIsoWeekRange(weekStr: string): string {
  const monday = parseIsoWeekMonday(weekStr);
  if (!monday) return '';
  const sunday = new Date(monday.getTime() + 6 * 86400000);
  const fmt = (d: Date) => `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
  return `${fmt(monday)}–${fmt(sunday)}`;
}

export function suggestEpisodeCode(format?: string | null, targetWeek?: string | null, seq = 1): string {
  const fmt = (format || 'EP{year}-W{week:02d}-{seq:02d}').trim() || 'EP{year}-W{week:02d}-{seq:02d}';
  const week = targetWeek && parseIsoWeekMonday(targetWeek) ? targetWeek : currentIsoWeekTw();
  const m = ISO_WEEK_RE.exec(week);
  const yearNum = m ? Number(m[1]) : new Date().getFullYear();
  const weekNum = m ? Number(m[2]) : 1;
  return fmt
    .replace(/\{year(?::0*(\d+)d)?\}/g, (_, w) => String(yearNum).padStart(w ? Number(w) : 4, '0'))
    .replace(/\{week(?::0*(\d+)d)?\}/g, (_, w) => String(weekNum).padStart(w ? Number(w) : 1, '0'))
    .replace(/\{seq(?::0*(\d+)d)?\}/g, (_, w) => String(seq).padStart(w ? Number(w) : 1, '0'));
}

export function getMatrixStorageKey(suffix: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'ssr';
  return `ows_studio_matrix:${origin}:${suffix}`;
}

// ==================== 模組層設定快取 + React Hook ====================

let configCache: EpisodeMatrixConfig = DEFAULT_DISABLED_MATRIX_CONFIG;
let loaded = false;
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function notify() {
  listeners.forEach((fn) => fn());
}

export function setEpisodeMatrixConfigCache(cfg: EpisodeMatrixConfig) {
  configCache = cfg;
  loaded = true;
  notify();
}

export function refreshEpisodeMatrixConfig(): Promise<void> {
  inflight = episodeMatrixApi.getConfig()
    .then((res: EpisodeMatrixConfigResponse) => {
      configCache = res.config;
      loaded = true;
      notify();
    })
    .catch(() => {
      loaded = true;
      notify();
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

function ensureConfigLoaded() {
  if (loaded || inflight) return inflight;
  return refreshEpisodeMatrixConfig();
}

export function useEpisodeMatrixConfig(): { config: EpisodeMatrixConfig; loaded: boolean } {
  const [, force] = useState(0);
  useEffect(() => {
    const l = () => force((n) => n + 1);
    listeners.add(l);
    ensureConfigLoaded();
    return () => { listeners.delete(l); };
  }, []);
  return { config: configCache, loaded };
}
