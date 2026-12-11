'use client';

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { AdminLayout } from '@ows/admin-app';
import { ChevronDown, ChevronRight, ExternalLink, FolderOpen, Plus, Trash2 } from 'lucide-react';
import { contentApi } from '@ows/platform-api';
import { documentApi, projectApi } from '../api';
import { PLATFORMS, PLATFORM_META, STUDIO_ROUTES } from '../constants';
import { useEpisodeMatrixConfig } from '../episodeMatrix';
import { notifyProjectsChanged } from '../projectTreeStore';
import { EpisodeMatrix } from '../components/EpisodeMatrix';
import { PlatformIcon } from '../components/PlatformIcon';
import type { EpisodeMatrixConfig, Platform, ProjectDetail, Stage } from '../types';
import { NewProjectDialog } from '../components/NewProjectDialog';
import { TagChips } from '../components/TagChips';
import {
  Empty, EmptyState, LanguageBadge, PlatformBadge, Section, StageBadge, StageSelect,
  btnDanger, btnGhost, btnPrimary, inputCls, relativeTime,
} from '../components/ui';

const DOCS_PLATFORM_STORAGE_KEY = 'ows-studio-project-docs-platform';

function ProjectsPageContent() {
  const router = useRouter();
  const params = useSearchParams();
  const selectedId = params.get('id') ? Number(params.get('id')) : null;

  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [creating, setCreating] = useState(false);
  const { config: matrixConfig } = useEpisodeMatrixConfig();

  const loadDetail = useCallback(() => {
    if (!selectedId) {
      setDetail(null);
      setLoadingDetail(false);
      return;
    }
    setLoadingDetail(true);
    projectApi.get(selectedId)
      .then(setDetail)
      .catch(() => setDetail(null))
      .finally(() => setLoadingDetail(false));
  }, [selectedId]);
  useEffect(() => { loadDetail(); }, [loadDetail]);

  return (
    <AdminLayout>
      {selectedId ? (
        detail && detail.id === selectedId ? (
          <ProjectDetailView
            key={detail.id}
            project={detail}
            matrixConfig={matrixConfig}
            onChanged={() => { loadDetail(); notifyProjectsChanged(); }}
            onDeleted={() => { notifyProjectsChanged(); router.push(STUDIO_ROUTES.projects); }}
          />
        ) : loadingDetail ? (
          <div className="flex items-center justify-center min-h-[60vh]">
            <Empty text="載入專案中…" />
          </div>
        ) : (
          <div className="flex items-center justify-center min-h-[60vh]">
            <EmptyState
              icon={<FolderOpen size={48} />}
              title="找不到此內容專案"
              description="請從左側專案樹選擇其他專案，或建立新專案。"
              action={
                <button type="button" onClick={() => setCreating(true)} className={btnPrimary}>
                  <Plus size={16} /> 新專案
                </button>
              }
            />
          </div>
        )
      ) : (
        <div className="flex items-center justify-center min-h-[60vh]">
          <EmptyState
            icon={<FolderOpen size={48} />}
            title="選擇左側專案，或建立新專案"
            description="從左側專案樹選擇一個內容專案，或建立新專案把同一主題的觀點、資料與各平台版本收在一起。"
            action={
              <button type="button" onClick={() => setCreating(true)} className={btnPrimary}>
                <Plus size={16} /> 新專案
              </button>
            }
          />
        </div>
      )}

      {creating && (
        <NewProjectDialog
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            notifyProjectsChanged();
            router.push(STUDIO_ROUTES.project(id));
          }}
        />
      )}
    </AdminLayout>
  );
}

function ProjectDetailView({ project, matrixConfig, onChanged, onDeleted }: {
  project: ProjectDetail; matrixConfig: EpisodeMatrixConfig; onChanged: () => void; onDeleted: () => void;
}) {
  const router = useRouter();
  const [title, setTitle] = useState(project.title);
  const [thesis, setThesis] = useState(project.thesis || '');
  const [description, setDescription] = useState(project.description || '');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [addingDoc, setAddingDoc] = useState(false);
  const [docsExpanded, setDocsExpanded] = useState(false);
  const [platformFilter, setPlatformFilter] = useState<Platform | null>(null);
  const matrixEnabled = matrixConfig.enabled;

  useEffect(() => {
    try {
      const saved = localStorage.getItem(DOCS_PLATFORM_STORAGE_KEY);
      if (saved && (PLATFORMS as readonly string[]).includes(saved)) {
        setPlatformFilter(saved as Platform);
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  const platformCounts = useMemo(() => {
    const counts = new Map<Platform, number>();
    for (const d of project.documents) {
      counts.set(d.platform, (counts.get(d.platform) ?? 0) + 1);
    }
    return counts;
  }, [project.documents]);

  const availablePlatforms = useMemo(() => {
    const ordered = PLATFORMS.filter((p) => platformCounts.has(p));
    for (const p of platformCounts.keys()) {
      if (!ordered.includes(p)) ordered.push(p);
    }
    return ordered;
  }, [platformCounts]);

  const activePlatform: Platform | null =
    platformFilter && platformCounts.has(platformFilter) ? platformFilter : null;

  const filteredDocuments = useMemo(
    () => (activePlatform ? project.documents.filter((d) => d.platform === activePlatform) : project.documents),
    [project.documents, activePlatform],
  );

  const selectPlatformFilter = (next: Platform | null) => {
    setPlatformFilter(next);
    try {
      if (next === null) localStorage.removeItem(DOCS_PLATFORM_STORAGE_KEY);
      else localStorage.setItem(DOCS_PLATFORM_STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
  };

  const save = async () => {
    setSaving(true);
    try { await projectApi.update(project.id, { title, thesis, description }); setDirty(false); onChanged(); }
    catch (e: any) { alert(e.message || '儲存失敗'); }
    finally { setSaving(false); }
  };

  const setStage = async (s: Stage) => { await projectApi.setStage(project.id, s); onChanged(); };

  const remove = async () => {
    if (!confirm(`刪除專案「${project.title}」？底下的各平台文件與版本會一併刪除（綁定的部落格文章不會）。`)) return;
    await projectApi.delete(project.id);
    onDeleted();
  };

  return (
    <div className={`${matrixEnabled ? 'max-w-6xl' : 'max-w-4xl'} mx-auto p-4 md:p-6 space-y-4`}>
      <div className="flex flex-col sm:flex-row sm:items-start gap-3">
        <div className="flex-1 min-w-0">
          <input value={title} onChange={(e) => { setTitle(e.target.value); setDirty(true); }}
            className="w-full text-2xl font-semibold text-foreground outline-none bg-transparent placeholder:text-muted-foreground/50" placeholder="專案標題" />
          <div className="flex items-center gap-2 mt-2 flex-wrap">
            <StageSelect value={project.stage} onChange={setStage} />
            <TagChips targetType="project" targetId={project.id} tags={project.tags || []} onChange={onChanged} size="md" />
          </div>
        </div>
        <div className="flex items-center gap-1 flex-shrink-0 self-end sm:self-auto">
          {dirty && <button type="button" onClick={save} disabled={saving} className={btnPrimary}>{saving ? '儲存中…' : '儲存'}</button>}
          <button type="button" onClick={remove} className={btnDanger} title="刪除專案"><Trash2 size={14} /></button>
        </div>
      </div>

      <Section title="核心觀點">
        <textarea value={thesis} onChange={(e) => { setThesis(e.target.value); setDirty(true); }} rows={3}
          placeholder="這個主題想說的一句話是什麼？各平台版本都應該圍繞它。" className={`${inputCls} resize-y`} />
        <textarea value={description} onChange={(e) => { setDescription(e.target.value); setDirty(true); }} rows={2}
          placeholder="補充說明、目標讀者、切角（選填）" className={`${inputCls} resize-y mt-2`} />
      </Section>

      {matrixEnabled && (
        <EpisodeMatrix projectId={project.id} config={matrixConfig} onChanged={onChanged} />
      )}

      <Section
        title={matrixEnabled ? `各平台版本清單（${project.documents.length}）` : '各平台版本'}
        extra={
          <div className="flex items-center gap-2">
            {matrixEnabled && (
              <button
                type="button"
                onClick={() => setDocsExpanded((v) => !v)}
                className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground whitespace-nowrap"
              >
                {docsExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                {docsExpanded ? '收合' : '展開'}
              </button>
            )}
            <button type="button" onClick={() => setAddingDoc(true)} className={`${btnGhost} text-xs py-1 whitespace-nowrap`}><Plus size={12} /> 新增版本</button>
          </div>
        }
      >
        {matrixEnabled && !docsExpanded ? (
          <p className="text-xs text-muted-foreground">
            共 {project.documents.length} 份文件，點右上角「展開」可查看完整清單。
          </p>
        ) : project.documents.length === 0 ? <Empty text="還沒有任何版本。新增部落格、FB、IG、Threads、電子報或影片腳本。" /> : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => selectPlatformFilter(null)}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] border whitespace-nowrap transition ${
                  activePlatform === null
                    ? 'border-admin-accent-500 bg-admin-accent-50 dark:bg-admin-accent-800/30 text-admin-accent-800 dark:text-admin-accent-100 font-medium'
                    : 'border-border bg-card text-muted-foreground hover:text-foreground'
                }`}
              >
                <span>全部</span>
                <span className="tabular-nums opacity-70">{project.documents.length}</span>
              </button>
              {availablePlatforms.map((p) => {
                const active = activePlatform === p;
                const label = PLATFORM_META[p]?.label ?? p;
                const count = platformCounts.get(p) ?? 0;
                return (
                  <button
                    key={p}
                    type="button"
                    onClick={() => selectPlatformFilter(p)}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] border whitespace-nowrap transition ${
                      active
                        ? 'border-admin-accent-500 bg-admin-accent-50 dark:bg-admin-accent-800/30 text-admin-accent-800 dark:text-admin-accent-100 font-medium'
                        : 'border-border bg-card text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <PlatformIcon platform={p} size={12} />
                    <span>{label}</span>
                    <span className="tabular-nums opacity-70">{count}</span>
                  </button>
                );
              })}
            </div>
            {filteredDocuments.length === 0 ? (
              <p className="text-xs text-muted-foreground py-4 text-center">無符合的版本</p>
            ) : (
              <ul className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {filteredDocuments.map((d) => (
                  <li key={d.id}>
                    <Link href={STUDIO_ROUTES.workspace(d.id)} className="block rounded-lg border border-border p-3 hover:border-admin-accent-500 hover:bg-admin-accent-50/50 dark:bg-admin-accent-800/20 transition">
                      <div className="flex items-center gap-2">
                        <PlatformBadge platform={d.platform} /><LanguageBadge language={d.language} />
                        <span className="text-sm font-medium text-foreground truncate flex-1">{d.title || '（無標題）'}</span>
                        <StageBadge stage={d.stage} />
                      </div>
                      <div className="text-[11px] text-muted-foreground mt-1 flex gap-2">
                        <span>{relativeTime(d.updated_at)}</span>
                        {d.content_id && <span className="text-blue-500">已綁定文章</span>}
                        {d.published_url && <span className="truncate">{d.published_url}</span>}
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </Section>

      {addingDoc && (
        <NewDocumentDialog projectId={project.id} projectTitle={project.title} existing={project.documents.map((d) => d.platform)}
          onClose={() => setAddingDoc(false)}
          onCreated={(id) => { setAddingDoc(false); router.push(STUDIO_ROUTES.workspace(id)); }} />
      )}
    </div>
  );
}

function NewDocumentDialog({ projectId, projectTitle, existing, onClose, onCreated }: {
  projectId: number; projectTitle: string; existing: Platform[]; onClose: () => void; onCreated: (id: number) => void;
}) {
  const [platform, setPlatform] = useState<Platform>('blog');
  const [language, setLanguage] = useState('');
  const [languages, setLanguages] = useState<string[]>([]);
  useEffect(()=>{documentApi.options().then(o=>{setLanguages(o.languages);setLanguage(o.default_language);}).catch(()=>{});},[]);
  const [title, setTitle] = useState(projectTitle);
  const [mode, setMode] = useState<'new' | 'bind'>('new');
  const [articles, setArticles] = useState<Array<{ id: number; title: string; status: string; slug: string }>>([]);
  const [articleQ, setArticleQ] = useState('');
  const [contentId, setContentId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (platform !== 'blog' || mode !== 'bind') return;
    const t = setTimeout(() => {
      contentApi.getList({ search: articleQ || undefined, per_page: 20, status: '' })
        .then((r) => setArticles(r.contents.map((c: any) => ({ id: c.id, title: c.title, status: c.status, slug: c.slug }))))
        .catch(() => setArticles([]));
    }, 250);
    return () => clearTimeout(t);
  }, [platform, mode, articleQ]);

  const submit = async () => {
    setBusy(true);
    try {
      if (platform === 'blog' && mode === 'bind' && contentId) {
        const adopted = await documentApi.adopt(contentId); onCreated(adopted.id); return;
      }
      const res = await documentApi.create(projectId, {
        platform, title, language: language || undefined,
        content_id: platform === 'blog' && mode === 'bind' && contentId ? contentId : undefined,
      });
      onCreated(res.id);
    } catch (e: any) { alert(e.message || '建立失敗'); }
    finally { setBusy(false); }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-start sm:items-center justify-center px-3 py-4 bg-black/40" onClick={onClose}>
      <div className="w-full max-w-lg max-h-full overflow-y-auto bg-card text-card-foreground border border-border rounded-xl shadow-xl p-4 sm:p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-base font-semibold text-foreground">新增作品</h3><label className="text-xs">原始語言 <select value={language} onChange={e=>setLanguage(e.target.value)} className="bg-card border rounded p-1">{languages.map(l=><option key={l}>{l}</option>)}</select></label>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {PLATFORMS.map((p) => (
            <button key={p} type="button" onClick={() => setPlatform(p)}
              className={`rounded-lg border px-3 py-2 text-sm text-left ${platform === p ? 'border-admin-accent-500 bg-admin-accent-50 dark:bg-admin-accent-800/30 text-admin-accent-800 dark:text-admin-accent-100' : 'border-border hover:border-border'}`}>
              <div className="font-medium flex items-center gap-1.5"><PlatformIcon platform={p} />{PLATFORM_META[p].label}</div>
              {existing.includes(p) && <div className="text-[10px] text-muted-foreground">已有 {existing.filter((x) => x === p).length} 個</div>}
            </button>
          ))}
        </div>
        {platform === 'blog' && (
          <div className="flex gap-1 text-xs">
            <button type="button" onClick={() => setMode('new')} className={`px-2.5 py-2 sm:px-2 sm:py-1 rounded ${mode === 'new' ? 'bg-foreground text-background' : 'text-muted-foreground hover:bg-muted'}`}>建立新文章草稿</button>
            <button type="button" onClick={() => setMode('bind')} className={`px-2.5 py-2 sm:px-2 sm:py-1 rounded ${mode === 'bind' ? 'bg-foreground text-background' : 'text-muted-foreground hover:bg-muted'}`}>開啟／接管既有文章</button>
          </div>
        )}
        {platform === 'blog' && mode === 'bind' ? (
          <div>
            <input value={articleQ} onChange={(e) => setArticleQ(e.target.value)} placeholder="搜尋文章（保留原專案，未接管文章會建立專案）…" className={inputCls} />
            <ul className="mt-2 max-h-48 overflow-y-auto border border-border/60 rounded-lg divide-y divide-border/40">
              {articles.length === 0 && <li className="p-3 text-xs text-muted-foreground text-center">沒有文章</li>}
              {articles.map((a) => (
                <li key={a.id}>
                  <button type="button" onClick={() => setContentId(a.id)} className={`w-full text-left px-3 py-2 text-sm flex items-center gap-2 ${contentId === a.id ? 'bg-admin-accent-50 dark:bg-admin-accent-800/30' : 'hover:bg-muted'}`}>
                    <span className="truncate flex-1">{a.title}</span>
                    <span className="text-[11px] text-muted-foreground">{a.status}</span>
                    <ExternalLink size={11} className="text-muted-foreground/60" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="標題" className={inputCls} />
        )}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={btnGhost}>取消</button>
          <button type="button" onClick={submit} disabled={busy || (platform === 'blog' && mode === 'bind' && !contentId)} className={btnPrimary}>建立並開始寫</button>
        </div>
      </div>
    </div>
  );
}

export default function ProjectsPage() {
  return <Suspense fallback={<div className="p-6">載入中...</div>}><ProjectsPageContent /></Suspense>;
}
