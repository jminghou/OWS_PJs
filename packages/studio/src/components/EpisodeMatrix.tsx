'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Check, Copy, ExternalLink, Loader2, Mic, MoreHorizontal, Plus, Sparkles, X,
} from 'lucide-react';
import { documentApi, episodeMatrixApi } from '../api';
import { PLATFORM_META, STAGE_META, STUDIO_ROUTES } from '../constants';
import {
  MATRIX_BADGE_META,
  TEMPLATE_SKIP_REASON_LABELS,
  currentIsoWeekTw,
  formatIsoWeekRange,
  getMatrixStorageKey,
  linkTypeLabel,
  shiftIsoWeek,
  suggestEpisodeCode,
  validateExternalUrl,
} from '../episodeMatrix';
import type {
  ApplyTemplateResponse,
  EpisodeMatrixConfig,
  ExternalLink as ExternalLinkItem,
  MatrixCell,
  MatrixDocument,
  Platform,
  ProjectMatrixResponse,
} from '../types';
import { LanguageFlag } from './LanguageFlag';
import { LinksEditor } from './LinksEditor';
import { PlatformIcon } from './PlatformIcon';
import {
  LanguageBadge, PlatformBadge, Section, StageBadge,
  btnGhost, btnPrimary, dialogCls, fromLocalInput, inputCls, selectCls, toLocalInput,
} from './ui';

interface Props {
  projectId: number;
  config: EpisodeMatrixConfig;
  onChanged: () => void;
}

export function EpisodeMatrix({ projectId, config, onChanged }: Props) {
  const [matrix, setMatrix] = useState<ProjectMatrixResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // 集數表頭編輯狀態
  const [episodeCode, setEpisodeCode] = useState('');
  const [targetWeek, setTargetWeek] = useState('');
  const [targetPublishAt, setTargetPublishAt] = useState('');
  const [metaDirty, setMetaDirty] = useState(false);
  const [metaSaving, setMetaSaving] = useState(false);
  const [metaError, setMetaError] = useState<string | null>(null);

  // 語言篩選（persisted in localStorage per site）
  const [visibleLangs, setVisibleLangs] = useState<string[] | null>(null);
  const [ownerFilter, setOwnerFilter] = useState<string>('');

  // 建立單格中
  const [creatingCellKey, setCreatingCellKey] = useState<string | null>(null);

  // 範本對話框與文件 Meta 對話框
  const [templateOpen, setTemplateOpen] = useState(false);
  const [editingDoc, setEditingDoc] = useState<MatrixDocument | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3500);
  }, []);

  const syncHeaderFromMatrix = useCallback((data: ProjectMatrixResponse) => {
    setEpisodeCode(data.project.episode_code || '');
    setTargetWeek(data.project.target_week || '');
    setTargetPublishAt(toLocalInput(data.project.target_publish_at));
    setMetaDirty(false);
    setMetaError(null);
  }, []);

  const loadMatrix = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await episodeMatrixApi.getProjectMatrix(projectId);
      setMatrix(data);
      syncHeaderFromMatrix(data);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : '載入集數矩陣失敗');
    } finally {
      setLoading(false);
    }
  }, [projectId, syncHeaderFromMatrix]);

  useEffect(() => {
    loadMatrix();
  }, [loadMatrix]);

  const columnsKey = matrix ? matrix.columns.map((c) => c.code).join(',') : '';

  // 載入 localStorage 語言篩選
  useEffect(() => {
    if (!columnsKey) return;
    try {
      const raw = localStorage.getItem(getMatrixStorageKey('lang_filter'));
      if (!raw) {
        setVisibleLangs(null);
        return;
      }
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const validCodes = new Set(columnsKey.split(','));
        const filtered = parsed.filter((c): c is string => typeof c === 'string' && validCodes.has(c));
        setVisibleLangs(filtered.length > 0 ? filtered : null);
      }
    } catch {
      setVisibleLangs(null);
    }
  }, [columnsKey]);

  const persistVisibleLangs = (next: string[] | null) => {
    setVisibleLangs(next);
    try {
      const key = getMatrixStorageKey('lang_filter');
      if (next === null) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  };

  // 所有負責人清單（供「依負責人」快速篩選）
  const allOwners = useMemo(() => {
    if (!matrix) return [];
    const set = new Set<string>();
    matrix.columns.forEach((c) => { if (c.owner) set.add(c.owner); });
    matrix.cells.forEach((cell) => {
      if (cell.document?.effective_owner) set.add(cell.document.effective_owner);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [matrix]);

  const displayedColumns = useMemo(() => {
    if (!matrix) return [];
    if (ownerFilter) {
      const target = ownerFilter.toLowerCase();
      return matrix.columns.filter(
        (c) =>
          c.owner.toLowerCase() === target ||
          matrix.cells.some(
            (cell) => cell.language === c.code && cell.document?.effective_owner?.toLowerCase() === target,
          ),
      );
    }
    if (visibleLangs && visibleLangs.length > 0) {
      const set = new Set(visibleLangs);
      return matrix.columns.filter((c) => set.has(c.code));
    }
    return matrix.columns;
  }, [matrix, ownerFilter, visibleLangs]);

  // 以 (platform, slot, language) 建查表
  const cellMap = useMemo(() => {
    const map = new Map<string, MatrixCell>();
    if (!matrix) return map;
    for (const c of matrix.cells) {
      map.set(`${c.platform}::${c.slot}::${c.language}`, c);
    }
    return map;
  }, [matrix]);

  // Podcast 母稿儲存格（固定顯示於集數表頭）
  const podcastMasterCell = useMemo(() => {
    if (!matrix) return null;
    return cellMap.get(`podcast::1::${config.master_language}`) ?? null;
  }, [matrix, cellMap, config.master_language]);

  // 相關 Podcast 連結（專案層級 + Podcast 母稿文件層級）
  const podcastLinks = useMemo(() => {
    if (!matrix) return [];
    const projLinks = (matrix.project.links || []).filter(
      (l) => l.type === 'podcast_host' || l.type === 'audio_master',
    );
    const docLinks = ((podcastMasterCell?.document?.attributes?.links as ExternalLinkItem[] | undefined) || []).filter(
      (l) => l.type === 'podcast_host' || l.type === 'audio_master',
    );
    return [...docLinks, ...projLinks];
  }, [matrix, podcastMasterCell]);

  // 依後端 badges 整理缺少連結的警示
  const missingLinkWarnings = useMemo(() => {
    if (!matrix) return [];
    const warnings: string[] = [];
    const missingPodcast = matrix.cells.some(
      (c) => c.platform === 'podcast' && c.document?.badges.includes('missing_link'),
    );
    if (missingPodcast) {
      warnings.push('Podcast 已發布但缺少 podcast_host 連結');
    }
    const missingYtLangs = matrix.cells
      .filter((c) => c.platform === 'youtube' && c.document?.badges.includes('missing_link'))
      .map((c) => c.language);
    if (missingYtLangs.length > 0) {
      warnings.push(`YouTube（${Array.from(new Set(missingYtLangs)).join('、')}）已發布但缺少 youtube 連結`);
    }
    return warnings;
  }, [matrix]);

  // 儲存集數表頭（episode_code / target_week / target_publish_at）
  const saveEpisodeHeader = async () => {
    setMetaSaving(true);
    setMetaError(null);
    try {
      await episodeMatrixApi.patchProjectMeta(projectId, {
        episode_code: episodeCode.trim() ? episodeCode.trim() : null,
        target_week: targetWeek.trim() ? targetWeek.trim() : null,
        target_publish_at: fromLocalInput(targetPublishAt),
      });
      await loadMatrix();
      onChanged();
      showToast('已儲存集數資訊');
    } catch (e: unknown) {
      setMetaError(e instanceof Error ? e.message : '儲存集數資訊失敗');
    } finally {
      setMetaSaving(false);
    }
  };

  // 儲存專案連結
  const saveProjectLinks = async (nextLinks: ExternalLinkItem[]) => {
    await episodeMatrixApi.patchProjectMeta(projectId, { links: nextLinks });
    await loadMatrix();
    onChanged();
  };

  // 點擊空白 planned 格建立文件
  const createCellDocument = async (platform: Platform, slot: number, langCode: string, isMaster: boolean) => {
    if (!matrix) return;
    const cellKey = `${platform}::${slot}::${langCode}`;
    if (creatingCellKey) return;
    setCreatingCellKey(cellKey);
    try {
      if (isMaster) {
        const platLabel = matrix.rows.find((r) => r.platform === platform)?.label ?? PLATFORM_META[platform]?.label ?? platform;
        const langLabel = matrix.columns.find((c) => c.code === langCode)?.label ?? langCode;
        const suffix = `｜${platLabel} #${slot}｜${langLabel}`;
        const prefix = matrix.project.title.slice(0, Math.max(1, 200 - suffix.length));
        await documentApi.create(projectId, {
          platform,
          language: langCode,
          title: `${prefix}${suffix}`.slice(0, 200),
          attributes: { slot_index: slot },
        });
        await loadMatrix();
        onChanged();
        showToast(`已建立 ${platLabel} #${slot}（${langLabel}）`);
      } else {
        const res = await episodeMatrixApi.applyTemplate(projectId, {
          languages: [langCode],
          platforms: [platform],
        });
        setMatrix(res.matrix);
        onChanged();
        showToast(
          res.created.length > 0
            ? `已建立 ${res.created.length} 份翻譯草稿並連結至母稿`
            : '無新增草稿（該儲存格已存在或不符合條件）',
        );
      }
    } catch (e: unknown) {
      alert(e instanceof Error ? e.message : '建立文件失敗');
    } finally {
      setCreatingCellKey(null);
    }
  };

  const toggleLanguageChip = (code: string) => {
    if (!matrix) return;
    setOwnerFilter('');
    const allCodes = matrix.columns.map((c) => c.code);
    const current = visibleLangs ?? allCodes;
    const exists = current.includes(code);
    let next: string[];
    if (exists) {
      if (current.length <= 1) return; // 至少保留一欄
      next = current.filter((c) => c !== code);
    } else {
      next = allCodes.filter((c) => c === code || current.includes(c));
    }
    persistVisibleLangs(next.length === allCodes.length ? null : next);
  };

  const copyQuickUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(url);
      setTimeout(() => setCopiedUrl((cur) => (cur === url ? null : cur)), 1500);
    } catch {
      alert('無法複製網址');
    }
  };

  if (loading && !matrix) {
    return (
      <Section title="集數矩陣">
        <p className="text-sm text-muted-foreground py-4 text-center">載入集數矩陣中…</p>
      </Section>
    );
  }

  if (error || !matrix) {
    return (
      <Section title="集數矩陣">
        <p className="text-sm text-destructive py-2">{error || '無法載入集數矩陣'}</p>
      </Section>
    );
  }

  if (!matrix.enabled) return null;

  const { progress } = matrix;
  const doneCount = progress.published + progress.scheduled;
  const pct = progress.planned > 0 ? Math.min(100, Math.round((doneCount / progress.planned) * 100)) : 0;
  const weekRange = targetWeek ? formatIsoWeekRange(targetWeek) : '';
  const configLanguages = config.languages.map((l) => ({ code: l.code, label: l.label }));

  return (
    <div className="space-y-4">
      {toast && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-50 dark:bg-emerald-900/20 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200 flex items-center justify-between gap-2">
          <span>{toast}</span>
          <button type="button" onClick={() => setToast(null)} aria-label="關閉提示">
            <X size={13} />
          </button>
        </div>
      )}

      {/* 3a. 集數資訊表頭 + Podcast 母稿焦點 */}
      <Section
        title="集數排程與母稿"
        extra={
          metaDirty && (
            <button
              type="button"
              onClick={saveEpisodeHeader}
              disabled={metaSaving}
              className={`${btnPrimary} text-xs py-1 whitespace-nowrap`}
            >
              {metaSaving ? '儲存中…' : '儲存集數資訊'}
            </button>
          )
        }
      >
        <div className="space-y-3">
          {metaError && (
            <p role="alert" className="text-xs text-destructive bg-destructive/10 rounded-md px-2.5 py-1.5">
              {metaError}
            </p>
          )}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <label className="block text-xs">
              <div className="flex items-center justify-between gap-1">
                <span className="text-muted-foreground">集數代碼（episode_code）</span>
                {!episodeCode.trim() && (
                  <button
                    type="button"
                    onClick={() => {
                      setEpisodeCode(suggestEpisodeCode(config.episode_code_format, targetWeek));
                      setMetaDirty(true);
                    }}
                    className="text-[11px] text-admin-accent-600 dark:text-admin-accent-200 hover:underline whitespace-nowrap"
                  >
                    套用建議代碼
                  </button>
                )}
              </div>
              <input
                value={episodeCode}
                onChange={(e) => { setEpisodeCode(e.target.value); setMetaDirty(true); }}
                placeholder={suggestEpisodeCode(config.episode_code_format, targetWeek)}
                maxLength={40}
                className={`${inputCls} py-1.5 mt-1 font-mono text-xs`}
              />
            </label>

            <label className="block text-xs">
              <div className="flex items-center justify-between gap-1">
                <span className="text-muted-foreground">
                  目標週次{weekRange ? `（${weekRange}）` : ''}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => { setTargetWeek(currentIsoWeekTw()); setMetaDirty(true); }}
                    className="text-[11px] text-admin-accent-600 dark:text-admin-accent-200 hover:underline"
                  >
                    本週
                  </button>
                  <button
                    type="button"
                    onClick={() => { setTargetWeek(shiftIsoWeek(currentIsoWeekTw(), 1)); setMetaDirty(true); }}
                    className="text-[11px] text-admin-accent-600 dark:text-admin-accent-200 hover:underline"
                  >
                    下週
                  </button>
                </span>
              </div>
              <input
                value={targetWeek}
                onChange={(e) => { setTargetWeek(e.target.value); setMetaDirty(true); }}
                placeholder="YYYY-Www（如 2026-W50）"
                className={`${inputCls} py-1.5 mt-1 font-mono text-xs`}
              />
            </label>

            <label className="block text-xs">
              <span className="text-muted-foreground">目標發布時間（台灣時間）</span>
              <input
                type="datetime-local"
                value={targetPublishAt}
                onChange={(e) => { setTargetPublishAt(e.target.value); setMetaDirty(true); }}
                className={`${inputCls} py-1.5 mt-1 text-xs`}
              />
            </label>
          </div>

          {/* Podcast 母稿卡片 */}
          {podcastMasterCell && podcastMasterCell.planned && (
            <div className="rounded-lg border border-violet-200 dark:border-violet-800/60 bg-violet-50/60 dark:bg-violet-950/20 p-3 flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <span className="inline-flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-violet-100 dark:bg-violet-900/50 text-violet-700 dark:text-violet-200">
                  <Mic size={16} />
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-xs font-semibold text-foreground whitespace-nowrap">Podcast 母稿</span>
                    <LanguageBadge language={config.master_language} />
                    {podcastMasterCell.document ? (
                      <>
                        <StageBadge stage={podcastMasterCell.document.stage} />
                        {podcastMasterCell.document.badges.map((b) => (
                          <span
                            key={b}
                            className={`px-1.5 py-0.5 rounded text-[10px] font-medium whitespace-nowrap ${MATRIX_BADGE_META[b].className}`}
                          >
                            {MATRIX_BADGE_META[b].short}
                          </span>
                        ))}
                      </>
                    ) : (
                      <span className="text-xs text-muted-foreground">尚未建立</span>
                    )}
                  </div>
                  {podcastMasterCell.document && (
                    <Link
                      href={STUDIO_ROUTES.workspace(podcastMasterCell.document.id)}
                      className="text-xs text-admin-accent-700 dark:text-admin-accent-200 hover:underline truncate block mt-0.5"
                    >
                      {podcastMasterCell.document.title || '（開啟 Podcast 母稿工作區）'}
                    </Link>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {podcastLinks.map((lnk, idx) => {
                  const ok = validateExternalUrl(lnk.url) === null;
                  return (
                    <span
                      key={lnk.id || idx}
                      className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-[11px]"
                    >
                      <span className="text-muted-foreground">{lnk.label || linkTypeLabel(lnk.type)}</span>
                      {ok && (
                        <a
                          href={lnk.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-admin-accent-600 hover:underline inline-flex items-center"
                          title="開啟連結"
                        >
                          <ExternalLink size={11} />
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => copyQuickUrl(lnk.url)}
                        className="text-muted-foreground hover:text-foreground"
                        title="複製網址"
                      >
                        {copiedUrl === lnk.url ? <Check size={11} className="text-emerald-600" /> : <Copy size={11} />}
                      </button>
                    </span>
                  );
                })}
                {podcastMasterCell.document ? (
                  <Link
                    href={STUDIO_ROUTES.workspace(podcastMasterCell.document.id)}
                    className={`${btnGhost} text-xs py-1 whitespace-nowrap`}
                  >
                    開啟母稿
                  </Link>
                ) : (
                  <button
                    type="button"
                    disabled={creatingCellKey !== null}
                    onClick={() => createCellDocument('podcast', 1, config.master_language, true)}
                    className={`${btnPrimary} text-xs py-1 whitespace-nowrap`}
                  >
                    <Plus size={12} /> 建立 Podcast 母稿
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </Section>

      {/* 3b. 外部連結面板 */}
      <Section title={`外部連結（${matrix.project.links.length}）`}>
        <LinksEditor
          links={matrix.project.links}
          linkTypes={config.link_types}
          languages={configLanguages}
          onSave={saveProjectLinks}
          warnings={missingLinkWarnings}
          defaultLanguage="all"
        />
      </Section>

      {/* 3c & 3d. 集數矩陣與工具列 */}
      <Section
        title="多語多平台矩陣"
        extra={
          <button
            type="button"
            onClick={() => setTemplateOpen(true)}
            className={`${btnPrimary} text-xs py-1 whitespace-nowrap`}
          >
            <Sparkles size={13} /> 套用週更範本
          </button>
        }
      >
        <div className="space-y-3">
          {/* 進度摘要 */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
            <div className="flex items-center gap-2 min-w-[200px] flex-1 max-w-sm">
              <div className="flex-1 h-2 rounded-full bg-muted overflow-hidden">
                <div
                  className="h-full bg-emerald-500 transition-all"
                  style={{ width: `${pct}%` }}
                />
              </div>
              <span className="tabular-nums font-medium whitespace-nowrap">
                {doneCount} / {progress.planned}（{pct}%）
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-muted-foreground tabular-nums">
              <span className="whitespace-nowrap">計畫 {progress.planned}</span>
              <span>·</span>
              <span className="whitespace-nowrap">已建立 {progress.created}</span>
              <span>·</span>
              <span className="whitespace-nowrap">待發布 {progress.scheduled}</span>
              <span>·</span>
              <span className="whitespace-nowrap text-emerald-700 dark:text-emerald-300 font-medium">已發布 {progress.published}</span>
            </div>
          </div>

          {/* 語言篩選與快速預設 */}
          <div className="flex flex-wrap items-center gap-1.5 pb-2 border-b border-border/60 text-xs">
            <button
              type="button"
              onClick={() => { setOwnerFilter(''); persistVisibleLangs(null); }}
              className={`px-2 py-1 rounded text-xs whitespace-nowrap transition ${
                !ownerFilter && visibleLangs === null
                  ? 'bg-foreground text-background font-medium'
                  : 'bg-muted text-muted-foreground hover:text-foreground'
              }`}
            >
              全部
            </button>
            <button
              type="button"
              onClick={() => { setOwnerFilter(''); persistVisibleLangs([config.master_language]); }}
              className={`px-2 py-1 rounded text-xs whitespace-nowrap transition ${
                !ownerFilter && visibleLangs?.length === 1 && visibleLangs[0] === config.master_language
                  ? 'bg-foreground text-background font-medium'
                  : 'bg-muted text-muted-foreground hover:text-foreground'
              }`}
            >
              只看母稿
            </button>
            {allOwners.length > 0 && (
              <select
                aria-label="依負責人篩選語言"
                value={ownerFilter}
                onChange={(e) => setOwnerFilter(e.target.value)}
                className={`${selectCls} py-1 text-xs`}
              >
                <option value="">依負責人…</option>
                {allOwners.map((owner) => (
                  <option key={owner} value={owner}>{owner}</option>
                ))}
              </select>
            )}
            <span className="text-border mx-0.5">|</span>
            {matrix.columns.map((col) => {
              const active = !ownerFilter && (visibleLangs === null || visibleLangs.includes(col.code));
              return (
                <button
                  key={col.code}
                  type="button"
                  onClick={() => toggleLanguageChip(col.code)}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] border whitespace-nowrap transition ${
                    active
                      ? 'border-admin-accent-500 bg-admin-accent-50 dark:bg-admin-accent-800/30 text-admin-accent-800 dark:text-admin-accent-100 font-medium'
                      : 'border-border bg-card text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <LanguageFlag code={col.code} title={col.label} />
                  <span>{col.label}</span>
                </button>
              );
            })}
          </div>

          {/* 矩陣表格（橫向捲動 + 凍結首欄） */}
          {matrix.rows.length === 0 || displayedColumns.length === 0 ? (
            <p className="text-xs text-muted-foreground py-6 text-center">
              {ownerFilter ? `沒有由「${ownerFilter}」負責的語言欄位。` : '尚未設定任何列或語言欄位。'}
            </p>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="border-b border-border bg-muted/40">
                    <th className="sticky left-0 z-10 bg-muted/95 backdrop-blur-sm border-r border-border px-3 py-2 text-left font-semibold text-foreground min-w-[144px] whitespace-nowrap">
                      平台 / 槽位
                    </th>
                    {displayedColumns.map((col) => (
                      <th
                        key={col.code}
                        className="px-2.5 py-2 text-left font-medium min-w-[136px] whitespace-nowrap border-r border-border/50 last:border-r-0"
                      >
                        <div className="flex items-center gap-1">
                          <LanguageFlag code={col.code} title={col.label} />
                          <span className="font-semibold text-foreground">{col.label}</span>
                          <span className="text-[10px] font-mono text-muted-foreground">{col.code}</span>
                          {col.is_master && (
                            <span className="text-[10px] px-1 rounded bg-admin-accent-100 text-admin-accent-800 dark:bg-admin-accent-800/40 dark:text-admin-accent-100">
                              母
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] text-muted-foreground font-normal truncate mt-0.5">
                          {col.owner ? `負責人：${col.owner}` : '未指派'}
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {matrix.rows.map((row) => {
                    const rowLabel = row.slots > 1 ? `${row.label} #${row.slot}` : row.label;
                    return (
                      <tr key={`${row.platform}::${row.slot}`} className="hover:bg-muted/20">
                        <td className="sticky left-0 z-10 bg-card border-r border-border px-3 py-2 min-w-[144px] whitespace-nowrap">
                          <div className="flex items-center gap-1.5 font-medium text-foreground">
                            <PlatformIcon platform={row.platform} size={13} />
                            <span>{rowLabel}</span>
                          </div>
                        </td>
                        {displayedColumns.map((col) => {
                          const cellKey = `${row.platform}::${row.slot}::${col.code}`;
                          const cell = cellMap.get(cellKey);
                          const isCreating = creatingCellKey === cellKey;

                          if (!cell || !cell.planned) {
                            return (
                              <td
                                key={cellKey}
                                className="px-2 py-2 text-center text-muted-foreground/50 border-r border-border/40 last:border-r-0"
                              >
                                —
                              </td>
                            );
                          }

                          if (cell.document) {
                            const doc = cell.document;
                            const stageMeta = STAGE_META[doc.stage] ?? { label: doc.stage, className: 'bg-muted text-muted-foreground' };
                            return (
                              <td
                                key={cellKey}
                                className="px-2 py-1.5 align-top border-r border-border/40 last:border-r-0"
                              >
                                <div className="group relative rounded-md border border-border/70 bg-card hover:border-admin-accent-500 transition p-1.5">
                                  <div className="flex items-center gap-1">
                                    <Link
                                      href={STUDIO_ROUTES.workspace(doc.id)}
                                      title={doc.title || '（無標題）'}
                                      className={`inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-medium whitespace-nowrap ${stageMeta.className}`}
                                    >
                                      {stageMeta.label}
                                    </Link>
                                    <button
                                      type="button"
                                      onClick={() => setEditingDoc(doc)}
                                      aria-label={`編輯 ${doc.title || rowLabel} 中繼資料`}
                                      title="編輯負責人、形式、目標時間與連結"
                                      className="ml-auto p-0.5 rounded text-muted-foreground hover:text-foreground hover:bg-muted"
                                    >
                                      <MoreHorizontal size={13} />
                                    </button>
                                  </div>
                                  {doc.badges.length > 0 && (
                                    <div className="flex flex-wrap gap-1 mt-1">
                                      {doc.badges.map((b) => (
                                        <span
                                          key={b}
                                          title={MATRIX_BADGE_META[b].label}
                                          className={`px-1 py-0.5 rounded text-[10px] leading-none font-medium whitespace-nowrap ${MATRIX_BADGE_META[b].className}`}
                                        >
                                          {MATRIX_BADGE_META[b].short}
                                        </span>
                                      ))}
                                    </div>
                                  )}
                                  {doc.effective_owner && doc.effective_owner !== col.owner && (
                                    <div className="text-[10px] text-muted-foreground truncate mt-1" title={`負責人覆寫：${doc.effective_owner}`}>
                                      @{doc.effective_owner}
                                    </div>
                                  )}
                                </div>
                              </td>
                            );
                          }

                          // planned 但尚未建立
                          const isBlogNonMaster = row.platform === 'blog' && !col.is_master;
                          if (isBlogNonMaster) {
                            return (
                              <td
                                key={cellKey}
                                className="px-2 py-1.5 text-center border-r border-border/40 last:border-r-0"
                              >
                                <span
                                  title="請在部落格母稿的工作區新增翻譯"
                                  className="inline-flex w-full items-center justify-center rounded-md border border-dashed border-border/60 py-1.5 text-[11px] text-muted-foreground/60 cursor-not-allowed whitespace-nowrap"
                                >
                                  工作區翻譯
                                </span>
                              </td>
                            );
                          }

                          return (
                            <td
                              key={cellKey}
                              className="px-2 py-1.5 border-r border-border/40 last:border-r-0"
                            >
                              <button
                                type="button"
                                disabled={creatingCellKey !== null}
                                onClick={() => createCellDocument(row.platform, row.slot, col.code, col.is_master)}
                                title={col.is_master ? `建立 ${rowLabel}（${col.label}）` : `補齊 ${rowLabel}（${col.label}）並連結母稿`}
                                className="w-full inline-flex items-center justify-center gap-1 rounded-md border border-dashed border-border py-1.5 text-muted-foreground hover:border-admin-accent-500 hover:text-admin-accent-700 dark:hover:text-admin-accent-200 hover:bg-muted/40 disabled:opacity-50 transition"
                              >
                                {isCreating ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />}
                              </button>
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* 3e. 其他文件（不落在矩陣中的既有文件） */}
          {matrix.extra_documents.length > 0 && (
            <div className="pt-2 border-t border-border/60 space-y-2">
              <h3 className="text-xs font-semibold text-muted-foreground">
                其他文件（{matrix.extra_documents.length}）
              </h3>
              <ul className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {matrix.extra_documents.map((doc) => (
                  <li
                    key={doc.id}
                    className="flex items-center gap-2 rounded-lg border border-border/70 px-2.5 py-2 text-xs"
                  >
                    <PlatformBadge platform={doc.platform} />
                    <LanguageBadge language={doc.language} />
                    <Link
                      href={STUDIO_ROUTES.workspace(doc.id)}
                      className="font-medium text-foreground hover:text-admin-accent-600 truncate flex-1 min-w-0"
                    >
                      {doc.title || '（無標題）'}
                    </Link>
                    <StageBadge stage={doc.stage} />
                    <button
                      type="button"
                      onClick={() => setEditingDoc(doc)}
                      aria-label="編輯文件中繼資料"
                      className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-muted"
                      title="編輯中繼資料"
                    >
                      <MoreHorizontal size={13} />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </Section>

      {/* 套用週更範本對話框 */}
      {templateOpen && (
        <ApplyTemplateDialog
          projectId={projectId}
          config={config}
          onClose={() => setTemplateOpen(false)}
          onApplied={(res) => {
            setMatrix(res.matrix);
            setTemplateOpen(false);
            onChanged();
            showToast(
              res.created.length > 0
                ? `已套用週更範本，建立 ${res.created.length} 份草稿`
                : '所有規劃中的儲存格皆已存在，未建立新草稿',
            );
          }}
        />
      )}

      {/* 文件層級中繼資料對話框（3f） */}
      {editingDoc && (
        <DocumentMetaDialog
          doc={editingDoc}
          config={config}
          defaultLangOwner={matrix.columns.find((c) => c.code === editingDoc.language)?.owner || ''}
          onClose={() => setEditingDoc(null)}
          onSaved={async () => {
            await loadMatrix();
            onChanged();
          }}
        />
      )}
    </div>
  );
}

// ==================== 套用週更範本對話框 ====================

function ApplyTemplateDialog({
  projectId,
  config,
  onClose,
  onApplied,
}: {
  projectId: number;
  config: EpisodeMatrixConfig;
  onClose: () => void;
  onApplied: (res: ApplyTemplateResponse) => void;
}) {
  const [includeBlog, setIncludeBlog] = useState(false);
  const [preview, setPreview] = useState<ApplyTemplateResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasBlogInConfig = config.platforms.some((p) => p.code === 'blog');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    const platforms = includeBlog ? config.platforms.map((p) => p.code) : undefined;
    episodeMatrixApi.applyTemplate(projectId, { dry_run: true, platforms })
      .then((res) => { if (active) setPreview(res); })
      .catch((e: unknown) => { if (active) setError(e instanceof Error ? e.message : '預覽範本失敗'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [projectId, includeBlog, config.platforms]);

  const skippedSummary = useMemo(() => {
    if (!preview) return [];
    const counts = new Map<string, number>();
    for (const s of preview.skipped) {
      counts.set(s.reason, (counts.get(s.reason) ?? 0) + 1);
    }
    return Array.from(counts.entries()).map(([reason, count]) => ({
      reason,
      label: TEMPLATE_SKIP_REASON_LABELS[reason] ?? reason,
      count,
    }));
  }, [preview]);

  const wouldCreate = preview?.would_create ?? [];

  const confirmApply = async () => {
    setApplying(true);
    setError(null);
    try {
      const platforms = includeBlog ? config.platforms.map((p) => p.code) : undefined;
      const res = await episodeMatrixApi.applyTemplate(projectId, { dry_run: false, platforms });
      onApplied(res);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : '套用範本失敗');
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-start sm:items-center justify-center px-3 py-4 bg-black/40" onClick={onClose}>
      <div
        className={`w-full max-w-lg max-h-[85vh] flex flex-col ${dialogCls} p-4 sm:p-5 space-y-4`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">套用週更範本</h3>
          <button type="button" onClick={onClose} aria-label="關閉" className="text-muted-foreground hover:text-foreground">
            <X size={16} />
          </button>
        </div>

        {hasBlogInConfig && (
          <label className="flex items-start gap-2 rounded-lg border border-border bg-muted/40 p-3 text-xs cursor-pointer">
            <input
              type="checkbox"
              checked={includeBlog}
              onChange={(e) => setIncludeBlog(e.target.checked)}
              className="mt-0.5 rounded border-border"
            />
            <div>
              <div className="font-medium text-foreground">同時建立部落格母稿（{config.master_language}）</div>
              <p className="text-muted-foreground mt-0.5">
                勾選後會建立一篇官網草稿文章（contents）；多語部落格翻譯一律保留在工作區手動建立，不會批次產生。
              </p>
            </div>
          </label>
        )}

        {error && (
          <p role="alert" className="text-xs text-destructive bg-destructive/10 rounded-md px-3 py-2">
            {error}
          </p>
        )}

        {loading ? (
          <div className="py-6 text-center text-xs text-muted-foreground">計算將建立的草稿數量…</div>
        ) : preview && (
          <div className="space-y-3 overflow-y-auto min-h-0 flex-1 pr-1">
            <div className="rounded-lg border border-border bg-card p-3 text-sm">
              預計建立 <strong className="tabular-nums text-admin-accent-700 dark:text-admin-accent-200">{wouldCreate.length}</strong> 份草稿文件
            </div>

            {wouldCreate.length > 0 && (
              <div className="max-h-44 overflow-y-auto rounded-lg border border-border/60 divide-y divide-border/40 text-xs">
                {wouldCreate.map((item, idx) => (
                  <div key={idx} className="px-3 py-1.5 flex items-center gap-2">
                    <PlatformIcon platform={item.platform} size={12} />
                    <span className="font-mono text-[11px] text-muted-foreground whitespace-nowrap">{item.language}</span>
                    <span className="truncate flex-1">{item.title}</span>
                  </div>
                ))}
              </div>
            )}

            {skippedSummary.length > 0 && (
              <div className="text-xs text-muted-foreground space-y-1">
                <div className="font-medium text-foreground">略過摘要：</div>
                <ul className="list-disc pl-4 space-y-0.5">
                  {skippedSummary.map((s) => (
                    <li key={s.reason}>
                      {s.label}：{s.count} 格
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2 border-t border-border/60">
          <button type="button" onClick={onClose} disabled={applying} className={btnGhost}>
            取消
          </button>
          <button
            type="button"
            onClick={confirmApply}
            disabled={loading || applying || wouldCreate.length === 0}
            className={btnPrimary}
          >
            {applying ? '建立中…' : `確定建立 ${wouldCreate.length} 份`}
          </button>
        </div>
      </div>
    </div>
  );
}

// ==================== 文件層級中繼資料對話框（3f） ====================

function DocumentMetaDialog({
  doc,
  config,
  defaultLangOwner,
  onClose,
  onSaved,
}: {
  doc: MatrixDocument;
  config: EpisodeMatrixConfig;
  defaultLangOwner: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const attrs = doc.attributes || {};
  const initialLinks = Array.isArray(attrs.links) ? (attrs.links as ExternalLinkItem[]) : [];

  const [owner, setOwner] = useState(typeof attrs.owner === 'string' ? attrs.owner : '');
  const [format, setFormat] = useState(typeof attrs.format === 'string' ? attrs.format : '');
  const [targetPublishAt, setTargetPublishAt] = useState(
    toLocalInput(typeof attrs.target_publish_at === 'string' ? attrs.target_publish_at : null),
  );
  const [links, setLinks] = useState<ExternalLinkItem[]>(initialLinks);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const saveFields = async () => {
    setSaving(true);
    setError(null);
    try {
      await episodeMatrixApi.patchDocumentMeta(doc.id, {
        owner: owner.trim() ? owner.trim() : null,
        format: format.trim() ? format.trim() : null,
        target_publish_at: fromLocalInput(targetPublishAt),
      });
      await onSaved();
      onClose();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : '更新文件中繼資料失敗');
    } finally {
      setSaving(false);
    }
  };

  const saveDocLinks = async (nextLinks: ExternalLinkItem[]) => {
    const res = await episodeMatrixApi.patchDocumentMeta(doc.id, { links: nextLinks });
    const updated = res.document.attributes?.links;
    setLinks(Array.isArray(updated) ? (updated as ExternalLinkItem[]) : nextLinks);
    await onSaved();
  };

  const configLanguages = config.languages.map((l) => ({ code: l.code, label: l.label }));

  return (
    <div className="fixed inset-0 z-[60] flex items-start sm:items-center justify-center px-3 py-4 bg-black/40" onClick={onClose}>
      <div
        className={`w-full max-w-xl max-h-[88vh] flex flex-col ${dialogCls} p-4 sm:p-5 space-y-4`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <PlatformBadge platform={doc.platform} />
              <LanguageBadge language={doc.language} />
              <StageBadge stage={doc.stage} />
              <h3 className="text-sm font-semibold truncate">{doc.title || '（無標題）'}</h3>
            </div>
            <Link
              href={STUDIO_ROUTES.workspace(doc.id)}
              className="inline-flex items-center gap-1 text-xs text-admin-accent-600 dark:text-admin-accent-200 hover:underline mt-1"
            >
              前往工作佇列 <ExternalLink size={11} />
            </Link>
          </div>
          <button type="button" onClick={onClose} aria-label="關閉" className="text-muted-foreground hover:text-foreground">
            <X size={16} />
          </button>
        </div>

        <div className="overflow-y-auto space-y-4 pr-1">
          {error && (
            <p role="alert" className="text-xs text-destructive bg-destructive/10 rounded-md px-3 py-2">
              {error}
            </p>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block text-xs">
              <span className="text-muted-foreground">負責人覆寫（留空沿用語言預設）</span>
              <input
                value={owner}
                onChange={(e) => setOwner(e.target.value)}
                placeholder={defaultLangOwner ? `預設：${defaultLangOwner}` : '輸入負責人姓名'}
                maxLength={60}
                className={`${inputCls} py-1.5 mt-1 text-xs`}
              />
            </label>
            <label className="block text-xs">
              <span className="text-muted-foreground">內容形式（format）</span>
              <input
                value={format}
                onChange={(e) => setFormat(e.target.value)}
                placeholder="例如：reel、carousel、short、post"
                maxLength={30}
                className={`${inputCls} py-1.5 mt-1 text-xs`}
              />
            </label>
          </div>

          <label className="block text-xs">
            <span className="text-muted-foreground">目標發布時間（台灣時間）</span>
            <input
              type="datetime-local"
              value={targetPublishAt}
              onChange={(e) => setTargetPublishAt(e.target.value)}
              className={`${inputCls} py-1.5 mt-1 text-xs`}
            />
          </label>

          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} disabled={saving} className={`${btnGhost} text-xs py-1`}>
              關閉
            </button>
            <button type="button" onClick={saveFields} disabled={saving} className={`${btnPrimary} text-xs py-1`}>
              {saving ? '儲存中…' : '儲存欄位'}
            </button>
          </div>

          <div className="pt-3 border-t border-border/60 space-y-2">
            <h4 className="text-xs font-semibold text-foreground">此文件的外部連結（{links.length}）</h4>
            <LinksEditor
              links={links}
              linkTypes={config.link_types}
              languages={configLanguages}
              onSave={saveDocLinks}
              defaultLanguage={doc.language}
              compact
            />
          </div>
        </div>
      </div>
    </div>
  );
}
