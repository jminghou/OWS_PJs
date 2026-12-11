'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { AdminLayout } from '@ows/admin-app';
import {
  ArrowDown, ArrowUp, Check, ChevronDown, ChevronRight, Code, Plus, Sparkles, Trash2,
} from 'lucide-react';
import { episodeMatrixApi } from '../api';
import { PLATFORMS, PLATFORM_META, STUDIO_ROUTES } from '../constants';
import { DEFAULT_DISABLED_MATRIX_CONFIG, setEpisodeMatrixConfigCache } from '../episodeMatrix';
import type {
  EpisodeMatrixConfig,
  EpisodeMatrixLanguage,
  EpisodeMatrixPlatform,
  Platform,
} from '../types';
import { PlatformIcon } from '../components/PlatformIcon';
import {
  PageHeader, Section, StudioPage, btnDanger, btnGhost, btnPrimary, inputCls, selectCls,
} from '../components/ui';

function cloneConfig(cfg: EpisodeMatrixConfig): EpisodeMatrixConfig {
  return {
    enabled: cfg.enabled,
    master_language: cfg.master_language,
    episode_code_format: cfg.episode_code_format,
    languages: cfg.languages.map((l) => ({ ...l })),
    platforms: cfg.platforms.map((p) => ({ ...p })),
    language_platforms: Object.fromEntries(
      Object.entries(cfg.language_platforms || {}).map(([k, v]) => [k, [...v]]),
    ),
    link_types: [...(cfg.link_types || [])],
  };
}

export default function EpisodeMatrixSettingsPage() {
  const [config, setConfig] = useState<EpisodeMatrixConfig>(cloneConfig(DEFAULT_DISABLED_MATRIX_CONFIG));
  const [preset, setPreset] = useState<EpisodeMatrixConfig | null>(null);
  const [allowedPlatforms, setAllowedPlatforms] = useState<Platform[]>(PLATFORMS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // 新增語言草稿列
  const [newLangCode, setNewLangCode] = useState('');
  const [newLangLabel, setNewLangLabel] = useState('');
  const [newLangOwner, setNewLangOwner] = useState('');

  // 新增平台選擇
  const [newPlatformCode, setNewPlatformCode] = useState<Platform | ''>('');

  // 進階 JSON 編輯器
  const [rawOpen, setRawOpen] = useState(false);
  const [rawText, setRawText] = useState('');
  const [rawError, setRawError] = useState<string | null>(null);

  useEffect(() => {
    episodeMatrixApi.getConfig()
      .then((res) => {
        const cloned = cloneConfig(res.config);
        setConfig(cloned);
        setPreset(res.preset);
        if (res.platforms?.length) setAllowedPlatforms(res.platforms);
        setEpisodeMatrixConfigCache(res.config);
        setRawText(JSON.stringify(cloned, null, 2));
        setDirty(false);
        setError(null);
      })
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : '載入設定失敗');
      })
      .finally(() => setLoading(false));
  }, []);

  const updateConfig = (updater: (prev: EpisodeMatrixConfig) => EpisodeMatrixConfig) => {
    setConfig((prev) => {
      const next = updater(prev);
      setRawText(JSON.stringify(next, null, 2));
      return next;
    });
    setDirty(true);
    setNotice(null);
    setError(null);
  };

  // ---- 語言操作 ----
  const updateLanguage = (idx: number, patch: Partial<EpisodeMatrixLanguage>) => {
    updateConfig((prev) => {
      const oldLang = prev.languages[idx];
      if (!oldLang) return prev;
      const nextLangs = prev.languages.map((l, i) => (i === idx ? { ...l, ...patch } : l));
      const nextLp = { ...prev.language_platforms };
      let nextMaster = prev.master_language;
      if (patch.code !== undefined && patch.code !== oldLang.code) {
        const prevList = nextLp[oldLang.code];
        delete nextLp[oldLang.code];
        if (prevList) nextLp[patch.code] = prevList;
        if (nextMaster === oldLang.code) nextMaster = patch.code;
      }
      return { ...prev, master_language: nextMaster, languages: nextLangs, language_platforms: nextLp };
    });
  };

  const moveLanguage = (idx: number, dir: -1 | 1) => {
    updateConfig((prev) => {
      const j = idx + dir;
      if (j < 0 || j >= prev.languages.length) return prev;
      const nextLangs = [...prev.languages];
      [nextLangs[idx], nextLangs[j]] = [nextLangs[j], nextLangs[idx]];
      return { ...prev, languages: nextLangs };
    });
  };

  const removeLanguage = (idx: number) => {
    const target = config.languages[idx];
    if (!target) return;
    if (!confirm(`從設定中移除語言「${target.label || target.code}」？既有文件不會被刪除，將顯示於「其他文件」。`)) return;
    updateConfig((prev) => {
      const nextLangs = prev.languages.filter((_, i) => i !== idx);
      const nextLp = { ...prev.language_platforms };
      delete nextLp[target.code];
      let nextMaster = prev.master_language;
      if (nextMaster === target.code) {
        nextMaster = nextLangs.find((l) => l.active)?.code ?? nextLangs[0]?.code ?? 'zh-TW';
      }
      return { ...prev, master_language: nextMaster, languages: nextLangs, language_platforms: nextLp };
    });
  };

  const addLanguage = () => {
    const code = newLangCode.trim();
    const label = newLangLabel.trim();
    if (!code || !label) return;
    if (config.languages.some((l) => l.code === code)) {
      setError(`語言代碼「${code}」已存在`);
      return;
    }
    updateConfig((prev) => {
      const nextLangs = [...prev.languages, { code, label, owner: newLangOwner.trim(), active: true }];
      const nextLp = {
        ...prev.language_platforms,
        [code]: prev.platforms.map((p) => p.code),
      };
      const nextMaster = prev.languages.length === 0 ? code : prev.master_language;
      return { ...prev, master_language: nextMaster, languages: nextLangs, language_platforms: nextLp };
    });
    setNewLangCode('');
    setNewLangLabel('');
    setNewLangOwner('');
  };

  // ---- 平台操作 ----
  const unusedPlatforms = allowedPlatforms.filter(
    (code) => !config.platforms.some((p) => p.code === code),
  );

  const updatePlatform = (idx: number, patch: Partial<EpisodeMatrixPlatform>) => {
    updateConfig((prev) => {
      const oldPlat = prev.platforms[idx];
      if (!oldPlat) return prev;
      const nextPlats = prev.platforms.map((p, i) => (i === idx ? { ...p, ...patch } : p));
      let nextLp = prev.language_platforms;
      if (patch.code && patch.code !== oldPlat.code) {
        nextLp = Object.fromEntries(
          Object.entries(prev.language_platforms).map(([lang, list]) => [
            lang,
            list.map((c) => (c === oldPlat.code ? patch.code! : c)),
          ]),
        );
      }
      return { ...prev, platforms: nextPlats, language_platforms: nextLp };
    });
  };

  const movePlatform = (idx: number, dir: -1 | 1) => {
    updateConfig((prev) => {
      const j = idx + dir;
      if (j < 0 || j >= prev.platforms.length) return prev;
      const nextPlats = [...prev.platforms];
      [nextPlats[idx], nextPlats[j]] = [nextPlats[j], nextPlats[idx]];
      return { ...prev, platforms: nextPlats };
    });
  };

  const removePlatform = (idx: number) => {
    const target = config.platforms[idx];
    if (!target) return;
    if (!confirm(`從設定中移除平台「${target.label || target.code}」？既有文件不會被刪除，將顯示於「其他文件」。`)) return;
    updateConfig((prev) => {
      const nextPlats = prev.platforms.filter((_, i) => i !== idx);
      const nextLp = Object.fromEntries(
        Object.entries(prev.language_platforms).map(([lang, list]) => [
          lang,
          list.filter((c) => c !== target.code),
        ]),
      );
      return { ...prev, platforms: nextPlats, language_platforms: nextLp };
    });
  };

  const addPlatform = () => {
    const code = newPlatformCode || unusedPlatforms[0];
    if (!code) return;
    if (config.platforms.some((p) => p.code === code)) return;
    const label = PLATFORM_META[code]?.label ?? code;
    updateConfig((prev) => {
      const nextPlats: EpisodeMatrixPlatform[] = [
        ...prev.platforms,
        { code, label, slots: 1, lead_days: 0 },
      ];
      const nextLp: Record<string, Platform[]> = {};
      for (const lang of prev.languages) {
        const existing = prev.language_platforms[lang.code] ?? prev.platforms.map((p) => p.code);
        nextLp[lang.code] = Array.from(new Set([...existing, code]));
      }
      return { ...prev, platforms: nextPlats, language_platforms: nextLp };
    });
    setNewPlatformCode('');
  };

  // ---- 語言 × 平台矩陣勾選 ----
  const getLangPlatforms = (langCode: string): Platform[] => {
    if (Object.prototype.hasOwnProperty.call(config.language_platforms, langCode)) {
      return config.language_platforms[langCode];
    }
    return config.platforms.map((p) => p.code);
  };

  const toggleLangPlatform = (langCode: string, platCode: Platform) => {
    updateConfig((prev) => {
      const current = Object.prototype.hasOwnProperty.call(prev.language_platforms, langCode)
        ? prev.language_platforms[langCode]
        : prev.platforms.map((p) => p.code);
      const has = current.includes(platCode);
      const nextList = has
        ? current.filter((c) => c !== platCode)
        : prev.platforms.map((p) => p.code).filter((c) => c === platCode || current.includes(c));
      return {
        ...prev,
        language_platforms: {
          ...prev.language_platforms,
          [langCode]: nextList,
        },
      };
    });
  };

  const toggleAllForLanguage = (langCode: string, checkAll: boolean) => {
    updateConfig((prev) => ({
      ...prev,
      language_platforms: {
        ...prev.language_platforms,
        [langCode]: checkAll ? prev.platforms.map((p) => p.code) : [],
      },
    }));
  };

  // ---- 載入週更 Podcast 多語範本（不直接儲存） ----
  const loadPreset = () => {
    if (!preset) return;
    if (dirty && !confirm('目前表單有尚未儲存的變更，確定以「週更 Podcast 範本」覆蓋表單內容嗎？')) return;
    const cloned = cloneConfig(preset);
    setConfig(cloned);
    setRawText(JSON.stringify(cloned, null, 2));
    setRawError(null);
    setDirty(true);
    setError(null);
    setNotice('已載入「週更 Podcast 範本」到表單（尚未儲存）。請視需要填入各語系負責人後按右上角「儲存」。');
  };

  // ---- 進階 JSON 套用 ----
  const applyRawJson = () => {
    try {
      const parsed = JSON.parse(rawText) as EpisodeMatrixConfig;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setRawError('JSON 根層級必須為物件');
        return;
      }
      const next: EpisodeMatrixConfig = {
        enabled: Boolean(parsed.enabled),
        master_language: typeof parsed.master_language === 'string' ? parsed.master_language : 'zh-TW',
        episode_code_format: typeof parsed.episode_code_format === 'string'
          ? parsed.episode_code_format
          : DEFAULT_DISABLED_MATRIX_CONFIG.episode_code_format,
        languages: Array.isArray(parsed.languages) ? parsed.languages : [],
        platforms: Array.isArray(parsed.platforms) ? parsed.platforms : [],
        language_platforms: (parsed.language_platforms && typeof parsed.language_platforms === 'object' && !Array.isArray(parsed.language_platforms))
          ? parsed.language_platforms
          : {},
        link_types: Array.isArray(parsed.link_types) && parsed.link_types.length
          ? parsed.link_types
          : [...DEFAULT_DISABLED_MATRIX_CONFIG.link_types],
      };
      setConfig(next);
      setRawText(JSON.stringify(next, null, 2));
      setRawError(null);
      setDirty(true);
      setError(null);
      setNotice('已將 JSON 套用到表單（尚未儲存）。請按「儲存」送出驗證與寫入。');
    } catch (e: unknown) {
      setRawError(e instanceof Error ? `JSON 格式錯誤：${e.message}` : 'JSON 格式錯誤');
    }
  };

  // ---- 儲存 ----
  const save = async () => {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await episodeMatrixApi.saveConfig(config);
      const saved = cloneConfig(res.config);
      setConfig(saved);
      setRawText(JSON.stringify(saved, null, 2));
      setEpisodeMatrixConfigCache(res.config);
      setDirty(false);
      setNotice('集數矩陣設定已儲存。');
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : '儲存失敗');
    } finally {
      setSaving(false);
    }
  };

  return (
    <AdminLayout>
      <StudioPage width="wide" className="space-y-5">
        <PageHeader
          title="集數矩陣設定"
          description="設定多語多平台節目的語言、負責人、平台槽位與語言對應平台。移除語言或平台不會刪除既有文件。"
          actions={
            <>
              <Link href={STUDIO_ROUTES.projects} className={`${btnGhost} whitespace-nowrap`}>
                回內容專案
              </Link>
              {preset && (
                <button type="button" onClick={loadPreset} className={`${btnGhost} whitespace-nowrap`}>
                  <Sparkles size={14} /> 載入週更 Podcast 範本
                </button>
              )}
              <button
                type="button"
                onClick={save}
                disabled={loading || saving || !dirty}
                className={`${btnPrimary} whitespace-nowrap`}
              >
                <Check size={14} /> {saving ? '儲存中…' : '儲存'}
              </button>
            </>
          }
        />

        {error && (
          <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            {error}
          </div>
        )}
        {notice && (
          <div className="rounded-lg border border-emerald-500/30 bg-emerald-50 dark:bg-emerald-900/20 px-4 py-3 text-sm text-emerald-800 dark:text-emerald-200">
            {notice}
          </div>
        )}

        {loading ? (
          <div className="rounded-xl border border-border bg-card p-8 text-center text-sm text-muted-foreground">
            載入設定中…
          </div>
        ) : (
          <>
            {/* 基本設定 */}
            <Section title="基本開關與母稿">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-start">
                <label className="flex items-start gap-2.5 cursor-pointer rounded-lg border border-border p-3 hover:bg-muted/40">
                  <input
                    type="checkbox"
                    checked={config.enabled}
                    onChange={(e) => updateConfig((prev) => ({ ...prev, enabled: e.target.checked }))}
                    className="mt-0.5 rounded border-border"
                  />
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-foreground">啟用集數矩陣</div>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      停用時所有 Studio 頁面維持原有樣貌，不顯示矩陣與週次面板。
                    </p>
                  </div>
                </label>

                <label className="block text-sm">
                  <span className="text-xs font-medium text-muted-foreground">母稿語言（master_language）</span>
                  <select
                    value={config.master_language}
                    onChange={(e) => updateConfig((prev) => ({ ...prev, master_language: e.target.value }))}
                    className={`${inputCls} mt-1`}
                  >
                    {config.languages.length === 0 ? (
                      <option value={config.master_language}>{config.master_language}</option>
                    ) : (
                      config.languages.map((l) => (
                        <option key={l.code} value={l.code}>
                          {l.label}（{l.code}）{l.active ? '' : ' [停用]'}
                        </option>
                      ))
                    )}
                  </select>
                </label>

                <label className="block text-sm">
                  <span className="text-xs font-medium text-muted-foreground">集數代碼格式</span>
                  <input
                    value={config.episode_code_format}
                    onChange={(e) => updateConfig((prev) => ({ ...prev, episode_code_format: e.target.value }))}
                    placeholder="EP{year}-W{week:02d}-{seq:02d}"
                    className={`${inputCls} mt-1 font-mono text-xs`}
                  />
                  <span className="block text-[11px] text-muted-foreground mt-1">
                    可用變數：{'{year}'}、{'{week:02d}'}、{'{seq:02d}'}
                  </span>
                </label>
              </div>
            </Section>

            {/* 語言清單 */}
            <Section title={`語言與負責人（${config.languages.length}）`}>
              <div className="overflow-x-auto">
                <table className="w-full text-sm border-collapse min-w-[600px]">
                  <thead>
                    <tr className="border-b border-border text-left text-xs text-muted-foreground">
                      <th className="py-2 pr-2 w-16 whitespace-nowrap">順序</th>
                      <th className="py-2 px-2 w-32 whitespace-nowrap">代碼</th>
                      <th className="py-2 px-2 w-40 whitespace-nowrap">顯示名稱</th>
                      <th className="py-2 px-2 whitespace-nowrap">負責人</th>
                      <th className="py-2 px-2 w-20 text-center whitespace-nowrap">啟用</th>
                      <th className="py-2 pl-2 w-14 text-right whitespace-nowrap">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {config.languages.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-6 text-center text-xs text-muted-foreground">
                          尚未設定任何語言。可按上方「載入週更 Podcast 範本」或在下方新增。
                        </td>
                      </tr>
                    ) : config.languages.map((lang, idx) => (
                      <tr key={idx} className={lang.active ? '' : 'opacity-60'}>
                        <td className="py-2 pr-2 whitespace-nowrap">
                          <div className="inline-flex items-center gap-0.5">
                            <button
                              type="button"
                              onClick={() => moveLanguage(idx, -1)}
                              disabled={idx === 0}
                              aria-label="上移"
                              className="p-1 text-muted-foreground hover:text-foreground disabled:opacity-30"
                            >
                              <ArrowUp size={13} />
                            </button>
                            <button
                              type="button"
                              onClick={() => moveLanguage(idx, 1)}
                              disabled={idx === config.languages.length - 1}
                              aria-label="下移"
                              className="p-1 text-muted-foreground hover:text-foreground disabled:opacity-30"
                            >
                              <ArrowDown size={13} />
                            </button>
                          </div>
                        </td>
                        <td className="py-2 px-2">
                          <input
                            value={lang.code}
                            onChange={(e) => updateLanguage(idx, { code: e.target.value })}
                            placeholder="zh-TW"
                            className={`${inputCls} py-1 font-mono text-xs min-w-[6rem]`}
                          />
                        </td>
                        <td className="py-2 px-2">
                          <input
                            value={lang.label}
                            onChange={(e) => updateLanguage(idx, { label: e.target.value })}
                            placeholder="繁中"
                            className={`${inputCls} py-1 min-w-[7rem]`}
                          />
                        </td>
                        <td className="py-2 px-2">
                          <input
                            value={lang.owner}
                            onChange={(e) => updateLanguage(idx, { owner: e.target.value })}
                            placeholder="負責人姓名（選填）"
                            className={`${inputCls} py-1 min-w-[9rem]`}
                          />
                        </td>
                        <td className="py-2 px-2 text-center">
                          <input
                            type="checkbox"
                            checked={lang.active}
                            onChange={(e) => updateLanguage(idx, { active: e.target.checked })}
                            aria-label={`啟用 ${lang.label || lang.code}`}
                            className="rounded border-border"
                          />
                        </td>
                        <td className="py-2 pl-2 text-right">
                          <button
                            type="button"
                            onClick={() => removeLanguage(idx)}
                            aria-label={`刪除語言 ${lang.label || lang.code}`}
                            className={`${btnDanger} px-1.5 py-1`}
                            title="移除語言"
                          >
                            <Trash2 size={13} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="mt-3 pt-3 border-t border-border/60 flex flex-wrap items-center gap-2">
                <input
                  value={newLangCode}
                  onChange={(e) => setNewLangCode(e.target.value)}
                  placeholder="代碼（如 en、ja、zh-TW）"
                  className={`${inputCls} py-1.5 w-44 font-mono text-xs`}
                  onKeyDown={(e) => e.key === 'Enter' && addLanguage()}
                />
                <input
                  value={newLangLabel}
                  onChange={(e) => setNewLangLabel(e.target.value)}
                  placeholder="顯示名稱（如 英文）"
                  className={`${inputCls} py-1.5 w-40`}
                  onKeyDown={(e) => e.key === 'Enter' && addLanguage()}
                />
                <input
                  value={newLangOwner}
                  onChange={(e) => setNewLangOwner(e.target.value)}
                  placeholder="負責人（選填）"
                  className={`${inputCls} py-1.5 w-44`}
                  onKeyDown={(e) => e.key === 'Enter' && addLanguage()}
                />
                <button
                  type="button"
                  onClick={addLanguage}
                  disabled={!newLangCode.trim() || !newLangLabel.trim()}
                  className={`${btnGhost} whitespace-nowrap`}
                >
                  <Plus size={14} /> 新增語言
                </button>
              </div>
            </Section>

            {/* 平台與槽位 */}
            <Section title={`平台與槽位（${config.platforms.length}）`}>
              <div className="overflow-x-auto">
                <table className="w-full text-sm border-collapse min-w-[600px]">
                  <thead>
                    <tr className="border-b border-border text-left text-xs text-muted-foreground">
                      <th className="py-2 pr-2 w-16 whitespace-nowrap">順序</th>
                      <th className="py-2 px-2 w-44 whitespace-nowrap">平台代碼</th>
                      <th className="py-2 px-2 whitespace-nowrap">顯示名稱</th>
                      <th className="py-2 px-2 w-28 whitespace-nowrap">每集篇數（1–5）</th>
                      <th className="py-2 px-2 w-32 whitespace-nowrap">提前天數（lead_days）</th>
                      <th className="py-2 pl-2 w-14 text-right whitespace-nowrap">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {config.platforms.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-6 text-center text-xs text-muted-foreground">
                          尚未設定任何平台。
                        </td>
                      </tr>
                    ) : config.platforms.map((plat, idx) => (
                      <tr key={plat.code}>
                        <td className="py-2 pr-2 whitespace-nowrap">
                          <div className="inline-flex items-center gap-0.5">
                            <button
                              type="button"
                              onClick={() => movePlatform(idx, -1)}
                              disabled={idx === 0}
                              aria-label="上移"
                              className="p-1 text-muted-foreground hover:text-foreground disabled:opacity-30"
                            >
                              <ArrowUp size={13} />
                            </button>
                            <button
                              type="button"
                              onClick={() => movePlatform(idx, 1)}
                              disabled={idx === config.platforms.length - 1}
                              aria-label="下移"
                              className="p-1 text-muted-foreground hover:text-foreground disabled:opacity-30"
                            >
                              <ArrowDown size={13} />
                            </button>
                          </div>
                        </td>
                        <td className="py-2 px-2">
                          <div className="flex items-center gap-2">
                            <PlatformIcon platform={plat.code} size={15} />
                            <select
                              value={plat.code}
                              onChange={(e) => {
                                const nextCode = e.target.value as Platform;
                                updatePlatform(idx, {
                                  code: nextCode,
                                  label: PLATFORM_META[nextCode]?.label ?? nextCode,
                                });
                              }}
                              className={`${selectCls} min-w-[8rem]`}
                            >
                              <option value={plat.code}>{PLATFORM_META[plat.code]?.label ?? plat.code}（{plat.code}）</option>
                              {unusedPlatforms.map((code) => (
                                <option key={code} value={code}>
                                  {PLATFORM_META[code]?.label ?? code}（{code}）
                                </option>
                              ))}
                            </select>
                          </div>
                        </td>
                        <td className="py-2 px-2">
                          <input
                            value={plat.label}
                            onChange={(e) => updatePlatform(idx, { label: e.target.value })}
                            placeholder="顯示名稱"
                            className={`${inputCls} py-1 min-w-[7rem]`}
                          />
                        </td>
                        <td className="py-2 px-2">
                          <input
                            type="number"
                            min={1}
                            max={5}
                            step={1}
                            value={plat.slots}
                            onChange={(e) => {
                              const n = Math.min(5, Math.max(1, Math.trunc(Number(e.target.value) || 1)));
                              updatePlatform(idx, { slots: n });
                            }}
                            className={`${inputCls} py-1 w-20 text-center tabular-nums`}
                          />
                        </td>
                        <td className="py-2 px-2">
                          <input
                            type="number"
                            min={-365}
                            max={365}
                            step={1}
                            value={plat.lead_days}
                            onChange={(e) => {
                              const raw = Number(e.target.value);
                              const n = Number.isFinite(raw) ? Math.min(365, Math.max(-365, Math.trunc(raw))) : 0;
                              updatePlatform(idx, { lead_days: n });
                            }}
                            className={`${inputCls} py-1 w-24 text-center tabular-nums`}
                          />
                        </td>
                        <td className="py-2 pl-2 text-right">
                          <button
                            type="button"
                            onClick={() => removePlatform(idx)}
                            aria-label={`移除平台 ${plat.label || plat.code}`}
                            className={`${btnDanger} px-1.5 py-1`}
                            title="移除平台"
                          >
                            <Trash2 size={13} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {unusedPlatforms.length > 0 && (
                <div className="mt-3 pt-3 border-t border-border/60 flex flex-wrap items-center gap-2">
                  <select
                    value={newPlatformCode || unusedPlatforms[0]}
                    onChange={(e) => setNewPlatformCode(e.target.value as Platform)}
                    className={`${selectCls} min-w-[10rem]`}
                  >
                    {unusedPlatforms.map((code) => (
                      <option key={code} value={code}>
                        {PLATFORM_META[code]?.label ?? code}（{code}）
                      </option>
                    ))}
                  </select>
                  <button type="button" onClick={addPlatform} className={`${btnGhost} whitespace-nowrap`}>
                    <Plus size={14} /> 新增平台
                  </button>
                </div>
              )}
            </Section>

            {/* 語言 × 平台勾選格 */}
            <Section title="各語言啟用平台（language_platforms）">
              {config.languages.length === 0 || config.platforms.length === 0 ? (
                <p className="text-xs text-muted-foreground py-4 text-center">
                  請先設定至少一種語言與一個平台。
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-border text-muted-foreground">
                        <th className="sticky left-0 z-10 bg-card py-2 pr-3 text-left font-medium min-w-[140px] whitespace-nowrap">
                          語言
                        </th>
                        {config.platforms.map((p) => (
                          <th key={p.code} className="py-2 px-2 text-center font-medium min-w-[84px] whitespace-nowrap">
                            <span className="inline-flex items-center gap-1 justify-center">
                              <PlatformIcon platform={p.code} size={12} />
                              <span>{p.label || p.code}</span>
                            </span>
                          </th>
                        ))}
                        <th className="py-2 pl-2 text-right font-medium whitespace-nowrap">快捷</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/60">
                      {config.languages.map((lang) => {
                        const selectedPlats = getLangPlatforms(lang.code);
                        const allChecked = config.platforms.every((p) => selectedPlats.includes(p.code));
                        return (
                          <tr key={lang.code} className={lang.active ? 'hover:bg-muted/40' : 'opacity-50'}>
                            <td className="sticky left-0 z-10 bg-card py-2 pr-3 whitespace-nowrap">
                              <div className="font-medium text-foreground">
                                {lang.label || lang.code}
                                {lang.code === config.master_language && (
                                  <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-admin-accent-100 text-admin-accent-800 dark:bg-admin-accent-800/40 dark:text-admin-accent-100">
                                    母稿
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-muted-foreground">
                                {lang.code}{lang.owner ? ` · ${lang.owner}` : ''}
                              </div>
                            </td>
                            {config.platforms.map((p) => {
                              const checked = selectedPlats.includes(p.code);
                              return (
                                <td key={p.code} className="py-2 px-2 text-center">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => toggleLangPlatform(lang.code, p.code)}
                                    aria-label={`${lang.label || lang.code} 啟用 ${p.label || p.code}`}
                                    className="rounded border-border"
                                  />
                                </td>
                              );
                            })}
                            <td className="py-2 pl-2 text-right whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => toggleAllForLanguage(lang.code, !allChecked)}
                                className="text-[11px] text-muted-foreground hover:text-foreground underline"
                              >
                                {allChecked ? '全取消' : '全選'}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </Section>

            {/* 進階：原始 JSON 檢視與編輯（可收合） */}
            <section className="bg-card text-card-foreground border border-border rounded-xl">
              <button
                type="button"
                onClick={() => {
                  if (!rawOpen) setRawText(JSON.stringify(config, null, 2));
                  setRawOpen((o) => !o);
                }}
                className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-muted/40 rounded-xl transition"
              >
                <span className="inline-flex items-center gap-2 text-sm font-medium">
                  <Code size={14} className="text-muted-foreground" />
                  進階：檢視／編輯原始 JSON（含 link_types）
                </span>
                {rawOpen ? <ChevronDown size={15} className="text-muted-foreground" /> : <ChevronRight size={15} className="text-muted-foreground" />}
              </button>
              {rawOpen && (
                <div className="px-4 pb-4 pt-1 border-t border-border space-y-2">
                  <textarea
                    value={rawText}
                    onChange={(e) => { setRawText(e.target.value); setRawError(null); }}
                    rows={16}
                    spellCheck={false}
                    className={`${inputCls} font-mono text-xs leading-relaxed`}
                  />
                  {rawError && <p className="text-xs text-destructive">{rawError}</p>}
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={applyRawJson} className={`${btnGhost} text-xs py-1`}>
                      套用 JSON 到表單
                    </button>
                    <button
                      type="button"
                      onClick={() => { setRawText(JSON.stringify(config, null, 2)); setRawError(null); }}
                      className="text-xs text-muted-foreground hover:text-foreground underline"
                    >
                      還原為目前表單內容
                    </button>
                  </div>
                </div>
              )}
            </section>
          </>
        )}
      </StudioPage>
    </AdminLayout>
  );
}
