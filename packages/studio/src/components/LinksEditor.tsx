'use client';

import { useMemo, useState } from 'react';
import { AlertTriangle, Check, Copy, ExternalLink, Pencil, Plus, Trash2, X } from 'lucide-react';
import {
  LINK_STATUS_META,
  linkTypeLabel,
  validateExternalUrl,
} from '../episodeMatrix';
import type { ExternalLink as ExternalLinkItem, LinkStatus } from '../types';
import { btnDanger, btnGhost, btnPrimary, inputCls, relativeTime, selectCls } from './ui';

const ALL_STATUSES: LinkStatus[] = ['draft', 'ready', 'published', 'broken'];
const FALLBACK_LINK_TYPES = ['podcast_host', 'youtube', 'drive', 'audio_master', 'video_master', 'other'];

interface Props {
  links: ExternalLinkItem[];
  linkTypes: string[];
  languages: Array<{ code: string; label: string }>;
  onSave: (nextLinks: ExternalLinkItem[]) => Promise<void>;
  warnings?: string[];
  defaultLanguage?: string;
  compact?: boolean;
}

interface DraftLink {
  id?: string;
  type: string;
  label: string;
  url: string;
  language: string;
  status: LinkStatus;
  note: string;
}

export function LinksEditor({
  links,
  linkTypes,
  languages,
  onSave,
  warnings = [],
  defaultLanguage = 'all',
  compact = false,
}: Props) {
  const effectiveTypes = linkTypes.length > 0 ? linkTypes : FALLBACK_LINK_TYPES;

  const [editingIndex, setEditingIndex] = useState<number | 'new' | null>(null);
  const [draft, setDraft] = useState<DraftLink>({
    type: effectiveTypes[0],
    label: '',
    url: '',
    language: defaultLanguage,
    status: 'draft',
    note: '',
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const langLabelMap = useMemo(() => {
    const map: Record<string, string> = { all: '全部語言' };
    languages.forEach((l) => { map[l.code] = l.label; });
    return map;
  }, [languages]);

  // 依 type 分組，維持 linkTypes 順序，未知類型放最後
  const grouped = useMemo(() => {
    const order = new Map<string, number>();
    effectiveTypes.forEach((t, i) => order.set(t, i));
    const map = new Map<string, Array<{ link: ExternalLinkItem; index: number }>>();
    links.forEach((link, index) => {
      const list = map.get(link.type) ?? [];
      list.push({ link, index });
      map.set(link.type, list);
    });
    return Array.from(map.entries()).sort(
      (a, b) => (order.get(a[0]) ?? 999) - (order.get(b[0]) ?? 999),
    );
  }, [links, effectiveTypes]);

  const startNew = () => {
    setDraft({
      type: effectiveTypes[0],
      label: '',
      url: '',
      language: defaultLanguage,
      status: 'draft',
      note: '',
    });
    setEditingIndex('new');
    setError(null);
  };

  const startEdit = (index: number) => {
    const target = links[index];
    if (!target) return;
    setDraft({
      id: target.id,
      type: target.type,
      label: target.label || '',
      url: target.url || '',
      language: target.language || 'all',
      status: target.status || 'draft',
      note: target.note || '',
    });
    setEditingIndex(index);
    setError(null);
  };

  const cancelEdit = () => {
    setEditingIndex(null);
    setError(null);
  };

  const submitDraft = async () => {
    const urlErr = validateExternalUrl(draft.url);
    if (urlErr) {
      setError(urlErr);
      return;
    }
    if (draft.label.trim().length > 60) {
      setError('標籤不可超過 60 字元');
      return;
    }
    if (draft.note.trim().length > 200) {
      setError('備註不可超過 200 字元');
      return;
    }

    const item: ExternalLinkItem = {
      ...(draft.id ? { id: draft.id } : {}),
      type: draft.type,
      label: draft.label.trim(),
      url: draft.url.trim(),
      language: draft.language || 'all',
      status: draft.status,
      note: draft.note.trim(),
    };

    const nextLinks = editingIndex === 'new'
      ? [...links, item]
      : links.map((l, idx) => (idx === editingIndex ? item : l));

    setSaving(true);
    setError(null);
    try {
      await onSave(nextLinks);
      setEditingIndex(null);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : '儲存連結失敗');
    } finally {
      setSaving(false);
    }
  };

  const removeLink = async (index: number) => {
    const target = links[index];
    if (!target) return;
    if (!confirm(`移除連結「${target.label || target.url}」？`)) return;
    const nextLinks = links.filter((_, idx) => idx !== index);
    setSaving(true);
    setError(null);
    try {
      await onSave(nextLinks);
      if (editingIndex === index) setEditingIndex(null);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : '移除連結失敗');
    } finally {
      setSaving(false);
    }
  };

  const copyUrl = async (key: string, url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1500);
    } catch {
      alert('無法寫入剪貼簿，請手動複製網址');
    }
  };

  return (
    <div className="space-y-3">
      {warnings.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {warnings.map((w, i) => (
            <span
              key={i}
              className="inline-flex items-center gap-1 rounded-md bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200 px-2 py-1 text-xs font-medium"
            >
              <AlertTriangle size={12} className="flex-shrink-0" />
              <span>{w}</span>
            </span>
          ))}
        </div>
      )}

      {error && (
        <p role="alert" className="text-xs text-destructive bg-destructive/10 rounded-md px-2.5 py-1.5">
          {error}
        </p>
      )}

      {grouped.length === 0 && editingIndex === null ? (
        <p className="text-xs text-muted-foreground py-2">
          尚無外部連結。可記錄 Podcast 託管頁、YouTube 網址、雲端母帶等。
        </p>
      ) : (
        <div className="space-y-3">
          {grouped.map(([type, items]) => (
            <div key={type} className="space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                {linkTypeLabel(type)}（{items.length}）
              </div>
              <ul className="space-y-1.5">
                {items.map(({ link, index }) => {
                  const statusMeta = LINK_STATUS_META[link.status] ?? LINK_STATUS_META.draft;
                  const safeUrl = validateExternalUrl(link.url) === null;
                  const key = link.id || String(index);
                  return (
                    <li
                      key={key}
                      className="rounded-lg border border-border/70 bg-background/40 px-2.5 py-2 text-xs"
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium whitespace-nowrap ${statusMeta.className}`}>
                          {statusMeta.label}
                        </span>
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-muted text-muted-foreground text-[10px] whitespace-nowrap">
                          {langLabelMap[link.language] ?? link.language}
                        </span>
                        <span className="font-medium text-foreground truncate min-w-0 flex-1">
                          {link.label || link.url}
                        </span>
                        <div className="flex items-center gap-1 flex-shrink-0">
                          {safeUrl && (
                            <a
                              href={link.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border bg-card text-foreground hover:bg-muted whitespace-nowrap"
                              title="在新分頁開啟"
                            >
                              <ExternalLink size={11} /> 開啟
                            </a>
                          )}
                          <button
                            type="button"
                            onClick={() => copyUrl(key, link.url)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border bg-card text-foreground hover:bg-muted whitespace-nowrap"
                            title="複製網址"
                          >
                            {copiedKey === key ? <Check size={11} className="text-emerald-600" /> : <Copy size={11} />}
                            {copiedKey === key ? '已複製' : '複製'}
                          </button>
                          <button
                            type="button"
                            onClick={() => startEdit(index)}
                            disabled={saving}
                            aria-label="編輯連結"
                            className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-muted"
                            title="編輯"
                          >
                            <Pencil size={12} />
                          </button>
                          <button
                            type="button"
                            onClick={() => removeLink(index)}
                            disabled={saving}
                            aria-label="移除連結"
                            className="p-1 rounded text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                            title="移除"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
                        <span className="truncate max-w-full font-mono">{link.url}</span>
                        {link.note && <span className="text-foreground/80">備註：{link.note}</span>}
                        {link.updated_at && <span className="ml-auto whitespace-nowrap">更新於 {relativeTime(link.updated_at)}</span>}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      )}

      {editingIndex !== null ? (
        <div className="rounded-lg border border-border bg-muted/40 p-3 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-foreground">
              {editingIndex === 'new' ? '新增外部連結' : '編輯外部連結'}
            </span>
            <button type="button" onClick={cancelEdit} aria-label="取消" className="text-muted-foreground hover:text-foreground">
              <X size={14} />
            </button>
          </div>
          <div className={`grid grid-cols-1 ${compact ? 'sm:grid-cols-2' : 'sm:grid-cols-3'} gap-2`}>
            <label className="block text-xs">
              <span className="text-muted-foreground">類型</span>
              <select
                value={draft.type}
                onChange={(e) => setDraft((d) => ({ ...d, type: e.target.value }))}
                className={`${selectCls} w-full mt-0.5`}
              >
                {effectiveTypes.map((t) => (
                  <option key={t} value={t}>{linkTypeLabel(t)}</option>
                ))}
                {!effectiveTypes.includes(draft.type) && (
                  <option value={draft.type}>{draft.type}</option>
                )}
              </select>
            </label>
            <label className="block text-xs">
              <span className="text-muted-foreground">語言</span>
              <select
                value={draft.language}
                onChange={(e) => setDraft((d) => ({ ...d, language: e.target.value }))}
                className={`${selectCls} w-full mt-0.5`}
              >
                <option value="all">全部語言（all）</option>
                {languages.map((l) => (
                  <option key={l.code} value={l.code}>{l.label}（{l.code}）</option>
                ))}
                {draft.language !== 'all' && !languages.some((l) => l.code === draft.language) && (
                  <option value={draft.language}>{draft.language}</option>
                )}
              </select>
            </label>
            <label className="block text-xs">
              <span className="text-muted-foreground">狀態</span>
              <select
                value={draft.status}
                onChange={(e) => setDraft((d) => ({ ...d, status: e.target.value as LinkStatus }))}
                className={`${selectCls} w-full mt-0.5`}
              >
                {ALL_STATUSES.map((st) => (
                  <option key={st} value={st}>{LINK_STATUS_META[st].label}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <label className="block text-xs">
              <span className="text-muted-foreground">標籤（選填，最多 60 字）</span>
              <input
                value={draft.label}
                onChange={(e) => setDraft((d) => ({ ...d, label: e.target.value }))}
                placeholder="例如：Apple Podcast / 英文版影片"
                maxLength={60}
                className={`${inputCls} py-1.5 mt-0.5 text-xs`}
              />
            </label>
            <label className="block text-xs">
              <span className="text-muted-foreground">網址（限 http / https）</span>
              <input
                value={draft.url}
                onChange={(e) => { setDraft((d) => ({ ...d, url: e.target.value })); setError(null); }}
                placeholder="https://…"
                maxLength={500}
                className={`${inputCls} py-1.5 mt-0.5 text-xs font-mono`}
              />
            </label>
          </div>
          <label className="block text-xs">
            <span className="text-muted-foreground">備註（選填，最多 200 字）</span>
            <input
              value={draft.note}
              onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))}
              placeholder="備註說明…"
              maxLength={200}
              className={`${inputCls} py-1.5 mt-0.5 text-xs`}
            />
          </label>
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={cancelEdit} disabled={saving} className={`${btnGhost} text-xs py-1`}>
              取消
            </button>
            <button type="button" onClick={submitDraft} disabled={saving || !draft.url.trim()} className={`${btnPrimary} text-xs py-1`}>
              {saving ? '儲存中…' : '儲存連結'}
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={startNew}
          disabled={saving || links.length >= 50}
          className={`${btnGhost} text-xs py-1 whitespace-nowrap`}
        >
          <Plus size={12} /> 新增連結
        </button>
      )}
    </div>
  );
}
