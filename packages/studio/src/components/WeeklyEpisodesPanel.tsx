'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Calendar, Settings } from 'lucide-react';
import { episodeMatrixApi } from '../api';
import { PLATFORM_META, STUDIO_ROUTES } from '../constants';
import {
  EXCEPTION_KIND_META,
  currentIsoWeekTw,
  formatIsoWeekRange,
  shiftIsoWeek,
} from '../episodeMatrix';
import type {
  EpisodeMatrixConfig,
  EpisodesWeekResponse,
  WeekExceptionItem,
  WeekExceptionKind,
} from '../types';
import {
  Empty, LanguageBadge, PlatformBadge, Section, StageBadge, formatDate, selectCls,
} from './ui';

const EXCEPTION_KINDS: WeekExceptionKind[] = [
  'overdue',
  'due_soon_unscheduled',
  'missing_link',
  'review_pending',
];

const WEEK_OPTIONS: Array<{ offset: -1 | 0 | 1; label: string }> = [
  { offset: -1, label: '上週' },
  { offset: 0, label: '本週' },
  { offset: 1, label: '下週' },
];

export function WeeklyEpisodesPanel({ config }: { config: EpisodeMatrixConfig }) {
  const [weekOffset, setWeekOffset] = useState<-1 | 0 | 1>(0);
  const [owner, setOwner] = useState('');
  const [language, setLanguage] = useState('');
  const [data, setData] = useState<EpisodesWeekResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [seenDocOwners, setSeenDocOwners] = useState<string[]>([]);

  const targetWeek = useMemo(() => shiftIsoWeek(currentIsoWeekTw(), weekOffset), [weekOffset]);
  const weekRange = useMemo(() => formatIsoWeekRange(targetWeek), [targetWeek]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    episodeMatrixApi
      .getWeek({
        week: targetWeek,
        owner: owner || undefined,
        language: language || undefined,
      })
      .then((res) => {
        if (!active) return;
        setData(res);
        const found = res.exceptions.map((e) => e.owner).filter(Boolean);
        if (found.length > 0) {
          setSeenDocOwners((prev) => Array.from(new Set([...prev, ...found])));
        }
      })
      .catch((e: unknown) => {
        if (active) setError(e instanceof Error ? e.message : '載入週次集數失敗');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [targetWeek, owner, language]);

  const ownerOptions = useMemo(() => {
    const set = new Set<string>();
    config.languages.forEach((l) => { if (l.owner.trim()) set.add(l.owner.trim()); });
    seenDocOwners.forEach((o) => { if (o.trim()) set.add(o.trim()); });
    if (owner) set.add(owner);
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [config.languages, seenDocOwners, owner]);

  const groupedExceptions = useMemo(() => {
    const map = new Map<WeekExceptionKind, WeekExceptionItem[]>();
    EXCEPTION_KINDS.forEach((k) => map.set(k, []));
    if (data?.exceptions) {
      for (const item of data.exceptions) {
        const list = map.get(item.kind);
        if (list) list.push(item);
      }
    }
    return EXCEPTION_KINDS.map((kind) => ({
      kind,
      meta: EXCEPTION_KIND_META[kind],
      items: map.get(kind) ?? [],
    })).filter((g) => g.items.length > 0);
  }, [data]);

  if (data && !data.enabled) return null;

  const weekLabel = weekOffset === -1 ? '上週集數' : weekOffset === 1 ? '下週集數' : '本週集數';

  return (
    <div className="space-y-4 mb-5">
      <Section
        title={weekLabel}
        extra={
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-mono text-muted-foreground whitespace-nowrap">
              {targetWeek}{weekRange ? `（${weekRange}）` : ''}
            </span>
            <Link
              href={STUDIO_ROUTES.episodeMatrix}
              className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground whitespace-nowrap"
              title="集數矩陣設定"
            >
              <Settings size={12} /> 設定
            </Link>
          </div>
        }
      >
        <div className="space-y-4">
          {/* 篩選列：週次切換 + 負責人 + 語言 */}
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="inline-flex items-center rounded-lg border border-border bg-muted/40 p-0.5">
              {WEEK_OPTIONS.map((opt) => (
                <button
                  key={opt.offset}
                  type="button"
                  onClick={() => setWeekOffset(opt.offset)}
                  className={`px-2.5 py-1 rounded-md text-xs whitespace-nowrap transition ${
                    weekOffset === opt.offset
                      ? 'bg-card text-foreground font-medium shadow-sm'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <select
              aria-label="篩選負責人"
              value={owner}
              onChange={(e) => setOwner(e.target.value)}
              className={`${selectCls} min-w-[7.5rem]`}
            >
              <option value="">全部負責人</option>
              {ownerOptions.map((o) => (
                <option key={o} value={o}>{o}</option>
              ))}
            </select>

            <select
              aria-label="篩選語言"
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              className={`${selectCls} min-w-[7.5rem]`}
            >
              <option value="">全部語言</option>
              {config.languages
                .filter((l) => l.active)
                .map((l) => (
                  <option key={l.code} value={l.code}>{l.label}（{l.code}）</option>
                ))}
            </select>

            {(owner || language) && (
              <button
                type="button"
                onClick={() => { setOwner(''); setLanguage(''); }}
                className="text-xs text-muted-foreground hover:text-foreground underline whitespace-nowrap"
              >
                清除篩選
              </button>
            )}
          </div>

          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}

          {/* 本週集數卡片 */}
          {loading && !data ? (
            <Empty text="載入本週集數…" />
          ) : !data || data.episodes.length === 0 ? (
            <Empty text="這週尚未安排集數。到內容專案設定目標週次或發布日期即可出現在這裡。" />
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {data.episodes.map((ep) => {
                const { progress } = ep;
                const done = progress.published + progress.scheduled;
                const pct = progress.planned > 0 ? Math.min(100, Math.round((done / progress.planned) * 100)) : 0;
                return (
                  <Link
                    key={ep.project.id}
                    href={STUDIO_ROUTES.project(ep.project.id)}
                    className="block rounded-xl border border-border bg-background/40 p-3 hover:border-admin-accent-500 hover:bg-admin-accent-50/40 dark:hover:bg-admin-accent-800/20 transition space-y-2"
                  >
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {ep.episode_code && (
                        <span className="px-1.5 py-0.5 rounded bg-admin-accent-50 text-admin-accent-800 dark:bg-admin-accent-800/40 dark:text-admin-accent-100 text-[11px] font-mono font-medium whitespace-nowrap">
                          {ep.episode_code}
                        </span>
                      )}
                      <StageBadge stage={ep.project.stage} />
                    </div>
                    <div className="text-sm font-semibold text-foreground line-clamp-2">
                      {ep.project.title}
                    </div>
                    <div className="flex items-center gap-1 text-[11px] text-muted-foreground whitespace-nowrap">
                      <Calendar size={11} className="flex-shrink-0" />
                      <span>
                        {ep.target_publish_at
                          ? `目標發布：${formatDate(ep.target_publish_at, true)}`
                          : ep.project.target_week
                            ? `目標週次：${ep.project.target_week}`
                            : '未設定發布時間'}
                      </span>
                    </div>
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <div className="flex-1 h-1.5 rounded-full bg-muted overflow-hidden">
                          <div className="h-full bg-emerald-500 transition-all" style={{ width: `${pct}%` }} />
                        </div>
                        <span className="text-[11px] font-medium tabular-nums whitespace-nowrap">
                          {done}/{progress.planned}（{pct}%）
                        </span>
                      </div>
                      <div className="text-[10px] text-muted-foreground tabular-nums">
                        已建立 {progress.created} · 待發布 {progress.scheduled} · 已發布 {progress.published}
                      </div>
                    </div>
                  </Link>
                );
              })}
            </div>
          )}

          {/* 例外清單（依種類分組） */}
          <div className="pt-3 border-t border-border/60 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-foreground">
                例外清單{data ? `（${data.exceptions.length}）` : ''}
              </h3>
            </div>

            {loading && !data ? (
              <p className="text-xs text-muted-foreground py-2">載入例外清單…</p>
            ) : groupedExceptions.length === 0 ? (
              <p className="text-xs text-muted-foreground py-2">
                目前篩選條件下沒有需要處理的例外項目。
              </p>
            ) : (
              <div className="space-y-3">
                {groupedExceptions.map((group) => (
                  <div key={group.kind} className="space-y-1.5">
                    <div className="flex items-center gap-2">
                      <span className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium whitespace-nowrap ${group.meta.className}`}>
                        {group.meta.label}
                      </span>
                      <span className="text-xs text-muted-foreground tabular-nums">{group.items.length} 項</span>
                    </div>
                    <ul className="divide-y divide-border/50 rounded-lg border border-border/70 bg-background/40">
                      {group.items.map((item, idx) => (
                        <li key={`${item.kind}-${item.document.id}-${idx}`}>
                          <Link
                            href={STUDIO_ROUTES.workspace(item.document.id)}
                            className="flex flex-wrap sm:flex-nowrap items-center gap-2 px-3 py-2 text-xs hover:bg-muted transition"
                          >
                            <span className="inline-flex items-center gap-1 flex-shrink-0">
                              <PlatformBadge platform={item.document.platform} />
                              <LanguageBadge language={item.language} />
                            </span>
                            <div className="flex-1 min-w-0">
                              <div className="font-medium text-foreground truncate">
                                {item.document.title || '（無標題）'}
                              </div>
                              <div className="text-[11px] text-muted-foreground truncate">
                                {PLATFORM_META[item.document.platform]?.label}
                                {item.project.episode_code ? ` · ${item.project.episode_code}` : ''}
                                {` · ${item.project.title}`}
                              </div>
                            </div>
                            <span className="text-[11px] text-muted-foreground whitespace-nowrap">
                              {item.owner ? `負責人：${item.owner}` : '未指派'}
                            </span>
                            <StageBadge stage={item.document.stage} />
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </Section>
    </div>
  );
}
