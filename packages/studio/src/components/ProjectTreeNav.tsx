'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent as ReactDragEvent, MouseEvent as ReactMouseEvent } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  ListFilter,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import { episodeMatrixApi, projectFolderApi } from '../api';
import { FLOW_STEPS, STAGE_META, STUDIO_ROUTES } from '../constants';
import type { FlowStep } from '../constants';
import { currentIsoWeekTw, isoWeekFromStoredUtc, shiftIsoWeek } from '../episodeMatrix';
import {
  notifyProjectsChanged,
  setFolderTreeSnapshot,
  useProjectTreeStore,
} from '../projectTreeStore';
import type { CompactProject, ProjectFolder, Stage } from '../types';
import { NewProjectDialog } from './NewProjectDialog';
import { btnGhost, btnPrimary, dialogCls, inputCls } from './ui';

const MAX_FOLDER_DEPTH = 8;
const EXPANDED_STORAGE_KEY = 'ows-studio-tree-expanded';
const HEIGHT_STORAGE_KEY = 'ows-studio-tree-height';
const DEFAULT_TREE_HEIGHT = 320;
const MIN_TREE_HEIGHT = 160;
const DRAG_MIME = 'application/x-ows-studio-tree-drag';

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

type DragPayload =
  | { type: 'project'; id: number; folderId: string | null }
  | { type: 'folder'; id: string; parentId: string | null };

type ContextMenuState =
  | { kind: 'folder'; folder: ProjectFolder; depth: number; x: number; y: number }
  | { kind: 'project'; project: CompactProject; x: number; y: number };

type MoveTargetState =
  | { kind: 'folder'; folder: ProjectFolder }
  | { kind: 'project'; project: CompactProject };

function readStorage<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeStorage(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore */
  }
}

function clampTreeHeight(h: number): number {
  const maxH = typeof window !== 'undefined' ? Math.max(240, Math.round(window.innerHeight * 0.8)) : 640;
  return Math.min(maxH, Math.max(MIN_TREE_HEIGHT, Math.round(h)));
}

function isConflictError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { status?: number }).status === 409;
}

function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

function computeDescendantIds(folderId: string, childrenByParent: Map<string | null, ProjectFolder[]>): Set<string> {
  const result = new Set<string>();
  const stack = [...(childrenByParent.get(folderId) ?? [])];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (result.has(cur.id)) continue;
    result.add(cur.id);
    const kids = childrenByParent.get(cur.id);
    if (kids) stack.push(...kids);
  }
  return result;
}

function computeSubtreeHeight(folderId: string, childrenByParent: Map<string | null, ProjectFolder[]>): number {
  const visited = new Set<string>([folderId]);
  const dfs = (fid: string): number => {
    const kids = childrenByParent.get(fid) ?? [];
    let best = 0;
    for (const k of kids) {
      if (visited.has(k.id)) continue;
      visited.add(k.id);
      best = Math.max(best, 1 + dfs(k.id));
    }
    return best;
  };
  return dfs(folderId);
}

function computeFolderDepth(folderId: string | null, folderById: Map<string, ProjectFolder>): number {
  let depth = 0;
  let cur = folderId;
  const visited = new Set<string>();
  while (cur !== null) {
    if (visited.has(cur)) break;
    const node = folderById.get(cur);
    if (!node) break;
    visited.add(cur);
    depth += 1;
    cur = node.parent_id;
  }
  return depth;
}

function ProjectTreeNavInner() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const onProjectsPage = pathname === STUDIO_ROUTES.projects;
  const selectedId = onProjectsPage && searchParams.get('id') ? Number(searchParams.get('id')) : null;
  const urlFlow = onProjectsPage ? (searchParams.get('flow') as FlowStep | null) : null;
  const urlStage = onProjectsPage ? (searchParams.get('stage') as Stage | null) : null;

  // 篩選條件
  const [search, setSearch] = useState('');
  const [stageFilter, setStageFilter] = useState<Stage | 'all'>('all');
  const [flowFilter, setFlowFilter] = useState<FlowStep | null>(null);
  const [weekFilter, setWeekFilter] = useState<'all' | 'this' | 'next'>('all');
  const [includeArchived, setIncludeArchived] = useState(false);

  // URL 參數同步（例如從今天頁五步流程列跳過來）
  useEffect(() => {
    if (!onProjectsPage) return;
    if (urlFlow && FLOW_STEPS.some((s) => s.key === urlFlow)) {
      setFlowFilter(urlFlow);
      setStageFilter('all');
    } else if (urlStage && urlStage in STAGE_META) {
      setFlowFilter(null);
      setStageFilter(urlStage);
    }
  }, [onProjectsPage, urlFlow, urlStage]);

  const effectiveIncludeArchived = includeArchived || stageFilter === 'archived';
  const { folders, version, projects, loading, error, reload } = useProjectTreeStore(
    effectiveIncludeArchived,
    flowFilter,
  );

  // 展開狀態與面板高度（localStorage 持久化）
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [treeHeight, setTreeHeight] = useState<number>(DEFAULT_TREE_HEIGHT);
  const [resizingHeight, setResizingHeight] = useState(false);
  const cleanupHeightResizeRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const savedExp = readStorage<Record<string, boolean> | string[]>(EXPANDED_STORAGE_KEY, {});
    if (Array.isArray(savedExp)) {
      const map: Record<string, boolean> = {};
      savedExp.forEach((id) => { map[id] = true; });
      setExpanded(map);
    } else if (savedExp && typeof savedExp === 'object') {
      setExpanded(savedExp);
    }
    const savedH = readStorage<number>(HEIGHT_STORAGE_KEY, DEFAULT_TREE_HEIGHT);
    if (typeof savedH === 'number' && Number.isFinite(savedH)) {
      setTreeHeight(clampTreeHeight(savedH));
    }
  }, []);

  useEffect(() => {
    return () => {
      cleanupHeightResizeRef.current?.();
    };
  }, []);

  // 互動狀態
  const [searchOpen, setSearchOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [filterPos, setFilterPos] = useState<{ left: number; top: number } | null>(null);
  const [activeFolderId, setActiveFolderId] = useState<string | null>(null);
  const [creatingProjectForFolder, setCreatingProjectForFolder] = useState<string | null | undefined>(undefined);
  const [newFolderParentId, setNewFolderParentId] = useState<string | null | undefined>(undefined);
  const [newFolderName, setNewFolderName] = useState('');
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [moveTarget, setMoveTarget] = useState<MoveTargetState | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // 原生 HTML5 拖曳狀態
  const dragRef = useRef<DragPayload | null>(null);
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | '__root__' | null>(null);
  const hoverExpandTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (hoverExpandTimerRef.current) clearTimeout(hoverExpandTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (searchOpen) {
      searchInputRef.current?.focus();
    }
  }, [searchOpen]);

  // Esc 關閉右鍵選單與篩選浮層
  useEffect(() => {
    if (!menu && !filterOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenu(null);
        setFilterOpen(false);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [menu, filterOpen]);

  const setExpandedState = useCallback((updater: (prev: Record<string, boolean>) => Record<string, boolean>) => {
    setExpanded((prev) => {
      const next = updater(prev);
      writeStorage(EXPANDED_STORAGE_KEY, next);
      return next;
    });
  }, []);

  const toggleFolder = useCallback((fid: string) => {
    setExpandedState((prev) => ({ ...prev, [fid]: !prev[fid] }));
  }, [setExpandedState]);

  const expandFolder = useCallback((fid: string) => {
    setExpandedState((prev) => (prev[fid] ? prev : { ...prev, [fid]: true }));
  }, [setExpandedState]);

  const expandAll = useCallback(() => {
    const next: Record<string, boolean> = {};
    folders.forEach((f) => { next[f.id] = true; });
    setExpanded(next);
    writeStorage(EXPANDED_STORAGE_KEY, next);
  }, [folders]);

  const collapseAll = useCallback(() => {
    setExpanded({});
    writeStorage(EXPANDED_STORAGE_KEY, {});
  }, []);

  // 底部拖曳調整高度
  const startHeightResize = useCallback((e: ReactMouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    cleanupHeightResizeRef.current?.();
    const startY = e.clientY;
    const startH = treeHeight;
    let latestH = startH;

    setResizingHeight(true);
    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'row-resize';

    const onMove = (ev: MouseEvent) => {
      latestH = clampTreeHeight(startH + (ev.clientY - startY));
      setTreeHeight(latestH);
    };
    const cleanup = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = prevCursor;
      setResizingHeight(false);
      cleanupHeightResizeRef.current = null;
    };
    const onUp = () => {
      cleanup();
      writeStorage(HEIGHT_STORAGE_KEY, latestH);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    cleanupHeightResizeRef.current = cleanup;
  }, [treeHeight]);

  const resetTreeHeight = useCallback(() => {
    setTreeHeight(DEFAULT_TREE_HEIGHT);
    writeStorage(HEIGHT_STORAGE_KEY, DEFAULT_TREE_HEIGHT);
  }, []);

  // 結構化資料夾索引
  const { folderById, childrenByParent } = useMemo(() => {
    const byId = new Map<string, ProjectFolder>();
    folders.forEach((f) => byId.set(f.id, f));
    const byParent = new Map<string | null, ProjectFolder[]>();
    folders.forEach((f) => {
      const pid = f.parent_id && byId.has(f.parent_id) ? f.parent_id : null;
      const list = byParent.get(pid) ?? [];
      list.push(f);
      byParent.set(pid, list);
    });
    byParent.forEach((list) => {
      list.sort((a, b) => (a.order - b.order) || a.name.localeCompare(b.name, 'zh-Hant'));
    });
    return { folderById: byId, childrenByParent: byParent };
  }, [folders]);

  // 清除已不存在的 activeFolderId
  useEffect(() => {
    if (activeFolderId && !folderById.has(activeFolderId)) {
      setActiveFolderId(null);
    }
  }, [activeFolderId, folderById]);

  // 過濾專案（搜尋、階段、本週/下週、含封存）
  const hasActiveFilter = Boolean(search.trim() || stageFilter !== 'all' || flowFilter !== null || weekFilter !== 'all');

  const filteredProjects = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const thisWeek = weekFilter === 'all' ? '' : currentIsoWeekTw();
    const targetWeek = weekFilter === 'this' ? thisWeek : weekFilter === 'next' ? shiftIsoWeek(thisWeek, 1) : '';

    return projects.filter((p) => {
      if (!flowFilter) {
        if (stageFilter !== 'all') {
          if (p.stage !== stageFilter) return false;
        } else if (!includeArchived && p.stage === 'archived') {
          return false;
        }
      }
      if (needle) {
        const titleHit = p.title.toLowerCase().includes(needle);
        const codeHit = (p.episode_code || '').toLowerCase().includes(needle);
        if (!titleHit && !codeHit) return false;
      }
      if (targetWeek) {
        const tw = (p.target_week || '').trim();
        if (tw) {
          if (tw !== targetWeek) return false;
        } else if (isoWeekFromStoredUtc(p.target_publish_at) !== targetWeek) {
          return false;
        }
      }
      return true;
    });
  }, [projects, flowFilter, stageFilter, includeArchived, search, weekFilter]);

  // 依資料夾分組專案 + 計算各資料夾子樹專案總數
  const { projectsByFolder, subtreeProjectCount } = useMemo(() => {
    const grouped = new Map<string | null, CompactProject[]>();
    filteredProjects.forEach((p) => {
      const fid = p.folder_id && folderById.has(p.folder_id) ? p.folder_id : null;
      const list = grouped.get(fid) ?? [];
      list.push(p);
      grouped.set(fid, list);
    });
    grouped.forEach((list) => {
      list.sort((a, b) => {
        const oa = typeof a.folder_order === 'number' ? a.folder_order : Number.MAX_SAFE_INTEGER;
        const ob = typeof b.folder_order === 'number' ? b.folder_order : Number.MAX_SAFE_INTEGER;
        if (oa !== ob) return oa - ob;
        return (b.updated_at || '').localeCompare(a.updated_at || '');
      });
    });

    const countMap = new Map<string, number>();
    const calc = (fid: string, visited: Set<string>): number => {
      if (countMap.has(fid)) return countMap.get(fid)!;
      let total = (grouped.get(fid) ?? []).length;
      for (const child of childrenByParent.get(fid) ?? []) {
        if (visited.has(child.id)) continue;
        visited.add(child.id);
        total += calc(child.id, visited);
      }
      countMap.set(fid, total);
      return total;
    };
    folders.forEach((f) => calc(f.id, new Set([f.id])));

    return { projectsByFolder: grouped, subtreeProjectCount: countMap };
  }, [filteredProjects, folderById, childrenByParent, folders]);

  // 統一處理資料夾變更錯誤（409 自動重載並顯示提示）
  const handleMutationError = useCallback((err: unknown, fallback: string) => {
    if (isConflictError(err)) {
      setNotice('資料夾已被其他人修改，已為您重新載入最新狀態。');
      reload(true);
    } else {
      setNotice(errorMessage(err, fallback));
    }
  }, [reload]);

  // 建立資料夾
  const submitNewFolder = async () => {
    const trimmed = newFolderName.trim();
    if (!trimmed || busy || newFolderParentId === undefined) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await projectFolderApi.create({
        name: trimmed,
        parent_id: newFolderParentId,
        base_version: version,
      });
      setFolderTreeSnapshot({ version: res.version, folders: res.folders });
      if (newFolderParentId) expandFolder(newFolderParentId);
      setActiveFolderId(res.folder.id);
      setNewFolderParentId(undefined);
      setNewFolderName('');
    } catch (err) {
      handleMutationError(err, '建立資料夾失敗');
    } finally {
      setBusy(false);
    }
  };

  // 重新命名資料夾
  const submitRenameFolder = async (folder: ProjectFolder) => {
    const trimmed = renameValue.trim();
    if (!trimmed || trimmed === folder.name) {
      setRenamingFolderId(null);
      return;
    }
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await projectFolderApi.update(folder.id, {
        name: trimmed,
        base_version: version,
      });
      setFolderTreeSnapshot({ version: res.version, folders: res.folders });
      setRenamingFolderId(null);
    } catch (err) {
      handleMutationError(err, '重新命名失敗');
    } finally {
      setBusy(false);
    }
  };

  // 移動資料夾
  const moveFolder = async (folderId: string, targetParentId: string | null) => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await projectFolderApi.update(folderId, {
        parent_id: targetParentId,
        base_version: version,
      });
      setFolderTreeSnapshot({ version: res.version, folders: res.folders });
      if (targetParentId) expandFolder(targetParentId);
      setMoveTarget(null);
    } catch (err) {
      handleMutationError(err, '移動資料夾失敗');
    } finally {
      setBusy(false);
    }
  };

  // 刪除資料夾
  const deleteFolder = async (folder: ProjectFolder) => {
    if (busy) return;
    if (!window.confirm(`刪除資料夾「${folder.name}」？子資料夾與專案會移到上一層。`)) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await projectFolderApi.delete(folder.id, { base_version: version });
      setFolderTreeSnapshot({ version: res.version, folders: res.folders });
      if (activeFolderId === folder.id) setActiveFolderId(res.new_parent_id);
      notifyProjectsChanged();
    } catch (err) {
      handleMutationError(err, '刪除資料夾失敗');
    } finally {
      setBusy(false);
    }
  };

  // 移動專案
  const moveProject = async (projectId: number, targetFolderId: string | null) => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await projectFolderApi.moveProjects({
        project_ids: [projectId],
        folder_id: targetFolderId,
        base_version: version,
      });
      setFolderTreeSnapshot({ version: res.version, folders: res.folders });
      if (targetFolderId) expandFolder(targetFolderId);
      setMoveTarget(null);
      notifyProjectsChanged();
    } catch (err) {
      handleMutationError(err, '移動專案失敗');
    } finally {
      setBusy(false);
    }
  };

  // 檢查拖放是否合法（前端即時防呆，後端也會再驗證）
  const canDropOn = useCallback((payload: DragPayload | null, targetFolderId: string | null): boolean => {
    if (!payload) return false;
    if (payload.type === 'project') {
      return payload.folderId !== targetFolderId;
    }
    // folder
    if (payload.parentId === targetFolderId) return false;
    if (targetFolderId === payload.id) return false;
    if (targetFolderId !== null) {
      const desc = computeDescendantIds(payload.id, childrenByParent);
      if (desc.has(targetFolderId)) return false;
    }
    const targetDepth = computeFolderDepth(targetFolderId, folderById);
    const height = computeSubtreeHeight(payload.id, childrenByParent);
    return targetDepth + 1 + height <= MAX_FOLDER_DEPTH;
  }, [childrenByParent, folderById]);

  const clearDragState = useCallback(() => {
    dragRef.current = null;
    setDraggingKey(null);
    setDropTargetId(null);
    if (hoverExpandTimerRef.current) {
      clearTimeout(hoverExpandTimerRef.current);
      hoverExpandTimerRef.current = null;
    }
  }, []);

  const handleDragStart = (e: ReactDragEvent, payload: DragPayload) => {
    dragRef.current = payload;
    setDraggingKey(payload.type === 'folder' ? `f:${payload.id}` : `p:${payload.id}`);
    e.dataTransfer.effectAllowed = 'move';
    try {
      e.dataTransfer.setData(DRAG_MIME, JSON.stringify(payload));
      e.dataTransfer.setData('text/plain', payload.type === 'folder' ? payload.id : String(payload.id));
    } catch {
      /* ignore */
    }
  };

  const handleDragOverTarget = (e: ReactDragEvent, targetFolderId: string | null) => {
    const payload = dragRef.current;
    if (!canDropOn(payload, targetFolderId)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    const key = targetFolderId ?? '__root__';
    if (dropTargetId !== key) {
      setDropTargetId(key);
      if (hoverExpandTimerRef.current) {
        clearTimeout(hoverExpandTimerRef.current);
        hoverExpandTimerRef.current = null;
      }
      if (targetFolderId && !expanded[targetFolderId]) {
        hoverExpandTimerRef.current = setTimeout(() => {
          expandFolder(targetFolderId);
        }, 550);
      }
    }
  };

  const handleDropTarget = (e: ReactDragEvent, targetFolderId: string | null) => {
    e.preventDefault();
    e.stopPropagation();
    let payload = dragRef.current;
    if (!payload) {
      try {
        const raw = e.dataTransfer.getData(DRAG_MIME);
        if (raw) payload = JSON.parse(raw) as DragPayload;
      } catch {
        payload = null;
      }
    }
    const valid = canDropOn(payload, targetFolderId);
    clearDragState();
    if (!valid || !payload) return;
    if (payload.type === 'project') {
      void moveProject(payload.id, targetFolderId);
    } else {
      void moveFolder(payload.id, targetFolderId);
    }
  };

  const openMenuAt = (x: number, y: number, next: Omit<Extract<ContextMenuState, { kind: 'folder' }>, 'x' | 'y'> | Omit<Extract<ContextMenuState, { kind: 'project' }>, 'x' | 'y'>) => {
    setFilterOpen(false);
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 768;
    const clampedX = Math.max(8, Math.min(x, vw - 172));
    const clampedY = Math.max(8, Math.min(y, vh - 200));
    setMenu({ ...next, x: clampedX, y: clampedY } as ContextMenuState);
  };

  const toggleFilterPopover = (e: ReactMouseEvent<HTMLButtonElement>) => {
    if (filterOpen) {
      setFilterOpen(false);
      return;
    }
    setMenu(null);
    const rect = e.currentTarget.getBoundingClientRect();
    const popW = 220;
    const popH = 260;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 768;
    setFilterPos({
      left: Math.max(8, Math.min(rect.left, vw - popW - 8)),
      top: Math.max(8, Math.min(rect.bottom + 4, vh - popH - 8)),
    });
    setFilterOpen(true);
  };

  const renderNewFolderInline = (parentId: string | null, depth: number) => (
    <div
      style={{ paddingLeft: `${depth * 12 + 4}px` }}
      className="flex items-center gap-1 pr-0.5 py-0.5"
    >
      <FolderPlus size={13} className="text-muted-foreground flex-shrink-0" />
      <input
        autoFocus
        value={newFolderName}
        onChange={(e) => setNewFolderName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            void submitNewFolder();
          } else if (e.key === 'Escape') {
            setNewFolderParentId(undefined);
            setNewFolderName('');
          }
        }}
        placeholder={parentId ? '子資料夾名稱…' : '新資料夾名稱…'}
        maxLength={60}
        className="flex-1 min-w-0 px-1.5 py-0.5 text-xs rounded border border-admin-accent-500 bg-background text-foreground focus:outline-none"
      />
      <button
        type="button"
        disabled={busy || !newFolderName.trim()}
        onClick={() => void submitNewFolder()}
        className="inline-flex items-center justify-center w-5 h-5 rounded text-admin-accent-700 hover:bg-muted dark:text-admin-accent-300 disabled:opacity-40 flex-shrink-0"
        aria-label="建立資料夾"
        title="建立"
      >
        <Check size={13} />
      </button>
      <button
        type="button"
        onClick={() => { setNewFolderParentId(undefined); setNewFolderName(''); }}
        className="inline-flex items-center justify-center w-5 h-5 rounded text-muted-foreground hover:bg-muted hover:text-foreground flex-shrink-0"
        aria-label="取消"
        title="取消"
      >
        <X size={12} />
      </button>
    </div>
  );

  const renderProjectRow = (project: CompactProject, depth: number) => {
    const isSelected = selectedId === project.id;
    const isDragging = draggingKey === `p:${project.id}`;
    const prog = project.progress;
    const stageMeta = STAGE_META[project.stage];
    const tooltip = [
      project.title,
      project.episode_code ? `[${project.episode_code}]` : '',
      stageMeta ? `(${stageMeta.label})` : '',
    ].filter(Boolean).join(' ');

    return (
      <div
        key={`p-${project.id}`}
        draggable
        onDragStart={(e) => handleDragStart(e, { type: 'project', id: project.id, folderId: project.folder_id ?? null })}
        onDragEnd={clearDragState}
        onContextMenu={(e) => {
          e.preventDefault();
          openMenuAt(e.clientX, e.clientY, { kind: 'project', project });
        }}
        style={{ paddingLeft: `${depth * 12 + 6}px` }}
        className={`relative group flex items-center h-[26px] rounded-lg text-[13px] transition-colors ${
          isDragging ? 'opacity-40' : ''
        } ${
          isSelected
            ? 'bg-admin-accent-100 text-admin-accent-800 font-medium dark:bg-admin-accent-800/40 dark:text-admin-accent-100'
            : 'text-muted-foreground hover:bg-muted hover:text-foreground'
        }`}
      >
        <Link
          href={STUDIO_ROUTES.project(project.id)}
          draggable={false}
          title={tooltip}
          onClick={() => {
            setActiveFolderId(project.folder_id && folderById.has(project.folder_id) ? project.folder_id : null);
          }}
          className="flex items-center gap-1.5 flex-1 min-w-0 h-full pr-1.5"
        >
          <span
            className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${STAGE_DOT_CLS[project.stage] ?? 'bg-gray-400'}`}
            title={stageMeta?.label ?? project.stage}
          />
          <span className="truncate flex-1 min-w-0" title={tooltip}>
            {project.title}
          </span>
          {prog?.overdue && (
            <span
              className="w-1.5 h-1.5 rounded-full bg-rose-500 flex-shrink-0"
              title="此專案有逾期文件"
              aria-label="逾期"
            />
          )}
        </Link>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            const rect = e.currentTarget.getBoundingClientRect();
            openMenuAt(rect.right - 150, rect.bottom + 4, { kind: 'project', project });
          }}
          className={`absolute right-0.5 top-1/2 -translate-y-1/2 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus:opacity-100 focus:pointer-events-auto inline-flex items-center justify-center w-5 h-5 rounded text-muted-foreground hover:text-foreground transition-opacity ${
            isSelected
              ? 'bg-admin-accent-100 dark:bg-admin-accent-800'
              : 'bg-muted'
          }`}
          aria-label="專案選單"
          title="更多操作"
        >
          <MoreHorizontal size={13} />
        </button>
      </div>
    );
  };

  const renderFolderNode = (folder: ProjectFolder, depth: number) => {
    const childFolders = childrenByParent.get(folder.id) ?? [];
    const directProjects = projectsByFolder.get(folder.id) ?? [];
    const totalCount = subtreeProjectCount.get(folder.id) ?? 0;

    // 有篩選條件時，若整個子樹沒有符合專案且資料夾名稱也不符合搜尋字，則隱藏
    if (hasActiveFilter && totalCount === 0) {
      const needle = search.trim().toLowerCase();
      if (!needle || !folder.name.toLowerCase().includes(needle)) {
        return null;
      }
    }

    const isOpen = hasActiveFilter ? true : !!expanded[folder.id];
    const isDropTarget = dropTargetId === folder.id;
    const isDragging = draggingKey === `f:${folder.id}`;
    const isActiveFolder = activeFolderId === folder.id;
    const isRenaming = renamingFolderId === folder.id;

    return (
      <div key={`f-${folder.id}`}>
        <div
          draggable={!isRenaming}
          onDragStart={(e) => handleDragStart(e, { type: 'folder', id: folder.id, parentId: folder.parent_id })}
          onDragEnd={clearDragState}
          onDragOver={(e) => handleDragOverTarget(e, folder.id)}
          onDragLeave={() => {
            if (dropTargetId === folder.id) setDropTargetId(null);
          }}
          onDrop={(e) => handleDropTarget(e, folder.id)}
          onContextMenu={(e) => {
            e.preventDefault();
            openMenuAt(e.clientX, e.clientY, { kind: 'folder', folder, depth });
          }}
          style={{ paddingLeft: `${(depth - 1) * 12 + 2}px` }}
          className={`relative group flex items-center gap-1 pr-1.5 h-[26px] rounded-lg text-[13px] select-none transition-colors cursor-pointer ${
            isDragging ? 'opacity-40' : ''
          } ${
            isDropTarget
              ? 'ring-1 ring-admin-accent-500 bg-admin-accent-50 text-foreground dark:bg-admin-accent-800/40'
              : isActiveFolder
                ? 'bg-muted/70 text-foreground hover:bg-muted'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground'
          }`}
          onClick={() => {
            if (isRenaming) return;
            setActiveFolderId(folder.id);
            toggleFolder(folder.id);
          }}
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              toggleFolder(folder.id);
            }}
            className="p-0.5 text-muted-foreground hover:text-foreground flex-shrink-0"
            aria-label={isOpen ? '收合資料夾' : '展開資料夾'}
          >
            {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </button>
          {isOpen ? (
            <FolderOpen size={13} className="text-muted-foreground flex-shrink-0" />
          ) : (
            <Folder size={13} className="text-muted-foreground flex-shrink-0" />
          )}

          {isRenaming ? (
            <input
              autoFocus
              value={renameValue}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setRenameValue(e.target.value)}
              onBlur={() => void submitRenameFolder(folder)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void submitRenameFolder(folder);
                } else if (e.key === 'Escape') {
                  setRenamingFolderId(null);
                }
              }}
              maxLength={60}
              className="flex-1 min-w-0 px-1 py-0 text-xs rounded border border-admin-accent-500 bg-background text-foreground focus:outline-none"
            />
          ) : (
            <>
              <span className="truncate flex-1 min-w-0" title={`${folder.name}（${totalCount}）`}>
                {folder.name}
              </span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  const rect = e.currentTarget.getBoundingClientRect();
                  openMenuAt(rect.right - 150, rect.bottom + 4, { kind: 'folder', folder, depth });
                }}
                className="absolute right-0.5 top-1/2 -translate-y-1/2 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus:opacity-100 focus:pointer-events-auto inline-flex items-center justify-center w-5 h-5 rounded bg-muted text-muted-foreground hover:text-foreground transition-opacity"
                aria-label="資料夾選單"
                title="資料夾操作"
              >
                <MoreHorizontal size={13} />
              </button>
            </>
          )}
        </div>

        {isOpen && (
          <div className="space-y-0.5 mt-0.5">
            {newFolderParentId === folder.id && renderNewFolderInline(folder.id, depth)}
            {childFolders.map((child) => renderFolderNode(child, depth + 1))}
            {directProjects.map((proj) => renderProjectRow(proj, depth))}
          </div>
        )}
      </div>
    );
  };

  const rootFolders = childrenByParent.get(null) ?? [];
  const rootProjects = projectsByFolder.get(null) ?? [];
  const hasFolders = folders.length > 0;
  const activeFolder = activeFolderId ? folderById.get(activeFolderId) ?? null : null;
  const searchExpanded = searchOpen || search.length > 0;
  const hasNonDefaultFilter =
    weekFilter !== 'all' || includeArchived || stageFilter !== 'all' || flowFilter !== null;
  const iconBtnCls =
    'relative inline-flex items-center justify-center w-6 h-6 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors flex-shrink-0';

  return (
    <div className="min-w-0">
      {/* 單列精簡工具列（約 28px 高）：搜尋、篩選、設定、新增專案、新增資料夾 */}
      <div className="flex items-center gap-0.5 h-7 mb-0.5">
        {searchExpanded ? (
          <div className="flex items-center gap-1 flex-1 min-w-0 h-6 px-1.5 rounded-md bg-muted/60 focus-within:bg-muted">
            <Search size={13} className="text-muted-foreground flex-shrink-0" />
            <input
              ref={searchInputRef}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onBlur={() => {
                if (!search.trim()) {
                  setSearch('');
                  setSearchOpen(false);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setSearch('');
                  setSearchOpen(false);
                }
              }}
              placeholder="搜尋…"
              aria-label="搜尋專案標題或集數代碼"
              className="flex-1 min-w-0 bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
            />
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setSearch('');
                setSearchOpen(false);
              }}
              className="text-muted-foreground hover:text-foreground flex-shrink-0"
              aria-label="清除搜尋"
              title="清除搜尋"
            >
              <X size={12} />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            title="搜尋"
            aria-label="搜尋"
            className={iconBtnCls}
          >
            <Search size={14} />
          </button>
        )}

        <button
          type="button"
          onClick={toggleFilterPopover}
          title="篩選"
          aria-label="篩選"
          aria-expanded={filterOpen}
          className={`${iconBtnCls} ${filterOpen ? 'bg-muted text-foreground' : ''}`}
        >
          <ListFilter size={14} />
          {hasNonDefaultFilter && (
            <span
              className="absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full bg-admin-accent-600 dark:bg-admin-accent-300"
              aria-hidden="true"
            />
          )}
        </button>

        {!searchExpanded && (
          <div className="ml-auto flex items-center gap-0.5">
            <Link
              href={STUDIO_ROUTES.episodeMatrix}
              title="集數矩陣設定"
              aria-label="集數矩陣設定"
              className={iconBtnCls}
            >
              <Settings size={14} />
            </Link>
            <button
              type="button"
              onClick={() => setCreatingProjectForFolder(activeFolder ? activeFolder.id : null)}
              title={activeFolder ? `新專案（加入「${activeFolder.name}」）` : '新專案'}
              aria-label="新專案"
              className={iconBtnCls}
            >
              <Plus size={14} />
            </button>
            <button
              type="button"
              onClick={() => {
                setNewFolderParentId(null);
                setNewFolderName('');
              }}
              title="新資料夾"
              aria-label="新資料夾"
              className={iconBtnCls}
            >
              <FolderPlus size={14} />
            </button>
          </div>
        )}
      </div>

      {/* 衝突／錯誤提示列 */}
      {notice && (
        <div className="flex items-start gap-1.5 mb-1 px-2 py-1.5 rounded-md text-[11px] bg-amber-50 text-amber-900 dark:bg-amber-900/30 dark:text-amber-100 border border-amber-200/70 dark:border-amber-800/60">
          <span className="flex-1 leading-snug">{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="p-0.5 opacity-70 hover:opacity-100" aria-label="關閉提示">
            <X size={11} />
          </button>
        </div>
      )}

      {/* 獨立捲動樹狀清單 */}
      <div
        style={{ height: treeHeight }}
        className="overflow-y-auto py-0.5 space-y-0.5"
      >
        {newFolderParentId === null && renderNewFolderInline(null, 0)}

        {loading && projects.length === 0 && folders.length === 0 ? (
          <div className="py-6 text-center text-xs text-muted-foreground">載入中…</div>
        ) : error && projects.length === 0 ? (
          <div className="py-5 px-2 text-center space-y-1.5">
            <p className="text-xs text-destructive">{error}</p>
            <button
              type="button"
              onClick={() => void reload(true)}
              className="text-xs underline text-muted-foreground hover:text-foreground"
            >
              重試
            </button>
          </div>
        ) : (
          <>
            {/* 資料夾樹 */}
            {rootFolders.map((f) => renderFolderNode(f, 1))}

            {/* 根目錄／未分類專案 */}
            {hasFolders ? (
              <div
                onDragOver={(e) => handleDragOverTarget(e, null)}
                onDragLeave={() => {
                  if (dropTargetId === '__root__') setDropTargetId(null);
                }}
                onDrop={(e) => handleDropTarget(e, null)}
                className={`mt-1 pt-1 border-t border-border/50 rounded-md transition-colors ${
                  dropTargetId === '__root__'
                    ? 'ring-1 ring-admin-accent-500 bg-admin-accent-50 dark:bg-admin-accent-800/40'
                    : ''
                }`}
              >
                <button
                  type="button"
                  onClick={() => setActiveFolderId(null)}
                  className="w-full flex items-center px-1.5 py-0.5 text-[11px] text-muted-foreground/80 hover:text-foreground"
                >
                  <span>未分類</span>
                </button>
                {rootProjects.length > 0 ? (
                  <div className="space-y-0.5">
                    {rootProjects.map((p) => renderProjectRow(p, 0))}
                  </div>
                ) : draggingKey ? (
                  <div className="px-2 py-2 text-[11px] text-center text-muted-foreground border border-dashed border-border rounded">
                    拖曳到此移至根目錄（未分類）
                  </div>
                ) : null}
              </div>
            ) : (
              /* 沒有任何資料夾時保持扁平清單（向後相容） */
              rootProjects.length === 0 ? (
                <div className="py-6 text-center text-xs text-muted-foreground">
                  {hasActiveFilter ? '沒有符合條件的專案' : '尚無內容專案'}
                </div>
              ) : (
                <div className="space-y-0.5">
                  {rootProjects.map((p) => renderProjectRow(p, 0))}
                </div>
              )
            )}

            {hasFolders && filteredProjects.length === 0 && hasActiveFilter && (
              <div className="py-4 text-center text-xs text-muted-foreground">
                沒有符合條件的專案
              </div>
            )}
          </>
        )}
      </div>

      {/* 底部高度調整拖曳條 */}
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="調整專案樹高度（雙擊重設）"
        title="拖曳調整高度，雙擊重設"
        onMouseDown={startHeightResize}
        onDoubleClick={resetTreeHeight}
        className="group/grip h-2 flex items-center justify-center cursor-row-resize select-none"
      >
        <span
          className={`w-8 h-[3px] rounded-full transition-colors ${
            resizingHeight
              ? 'bg-admin-accent-500/60'
              : 'bg-border/50 group-hover/grip:bg-muted-foreground/50'
          }`}
        />
      </div>

      {/* 篩選條件浮層（fixed 定位，避免被捲動區裁切） */}
      {filterOpen && filterPos && (
        <>
          <div className="fixed inset-0 z-[70]" onClick={() => setFilterOpen(false)} />
          <div
            role="dialog"
            aria-label="專案篩選"
            style={{ left: filterPos.left, top: filterPos.top }}
            className="fixed z-[71] w-[220px] rounded-lg border border-border bg-popover text-popover-foreground shadow-lg p-2.5 space-y-2.5 text-xs"
          >
            <div className="space-y-1">
              <div className="text-[11px] font-medium text-muted-foreground">範圍</div>
              <div className="grid grid-cols-3 gap-1">
                {([
                  { key: 'all', label: '全部' },
                  { key: 'this', label: '本週' },
                  { key: 'next', label: '下週' },
                ] as const).map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setWeekFilter(tab.key)}
                    className={`px-2 py-1 rounded-md text-xs transition-colors ${
                      weekFilter === tab.key
                        ? 'bg-admin-accent-100 text-admin-accent-800 font-medium dark:bg-admin-accent-800/40 dark:text-admin-accent-100'
                        : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-[11px] font-medium text-muted-foreground">狀態</div>
              <div className="grid grid-cols-2 gap-1">
                {([
                  { val: false, label: '不含封存' },
                  { val: true, label: '含封存' },
                ] as const).map((opt) => (
                  <button
                    key={opt.label}
                    type="button"
                    onClick={() => setIncludeArchived(opt.val)}
                    className={`px-2 py-1 rounded-md text-xs transition-colors ${
                      includeArchived === opt.val
                        ? 'bg-admin-accent-100 text-admin-accent-800 font-medium dark:bg-admin-accent-800/40 dark:text-admin-accent-100'
                        : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1">
              <label htmlFor="ows-tree-stage-filter" className="block text-[11px] font-medium text-muted-foreground">
                階段
              </label>
              <select
                id="ows-tree-stage-filter"
                value={flowFilter ? `flow:${flowFilter}` : stageFilter}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v.startsWith('flow:')) {
                    setFlowFilter(v.slice(5) as FlowStep);
                    setStageFilter('all');
                  } else {
                    setFlowFilter(null);
                    setStageFilter(v as Stage | 'all');
                  }
                }}
                className="w-full text-xs border border-border rounded-md px-2 py-1 bg-background text-foreground focus:outline-none focus:ring-1 focus:ring-admin-accent-500"
              >
                <option value="all">全部階段</option>
                <optgroup label="流程">
                  {FLOW_STEPS.map((s) => (
                    <option key={s.key} value={`flow:${s.key}`}>{s.label}</option>
                  ))}
                </optgroup>
                <optgroup label="階段">
                  {(Object.keys(STAGE_META) as Stage[]).map((s) => (
                    <option key={s} value={s}>{STAGE_META[s].label}</option>
                  ))}
                </optgroup>
              </select>
            </div>

            {(hasFolders || hasNonDefaultFilter) && (
              <div className="pt-2 border-t border-border/60 flex items-center justify-between text-[11px] text-muted-foreground">
                {hasFolders ? (
                  <div className="inline-flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={expandAll}
                      className="hover:text-foreground transition-colors"
                    >
                      全部展開
                    </button>
                    <span>·</span>
                    <button
                      type="button"
                      onClick={collapseAll}
                      className="hover:text-foreground transition-colors"
                    >
                      全部收合
                    </button>
                  </div>
                ) : (
                  <span />
                )}
                {hasNonDefaultFilter && (
                  <button
                    type="button"
                    onClick={() => {
                      setWeekFilter('all');
                      setIncludeArchived(false);
                      setStageFilter('all');
                      setFlowFilter(null);
                    }}
                    className="hover:text-foreground transition-colors"
                  >
                    重設
                  </button>
                )}
              </div>
            )}
          </div>
        </>
      )}

      {/* 右鍵／選單浮層（fixed 定位，避免被捲動區裁切） */}
      {menu && (
        <>
          <div className="fixed inset-0 z-[70]" onClick={() => setMenu(null)} onContextMenu={(e) => { e.preventDefault(); setMenu(null); }} />
          <div
            style={{ left: menu.x, top: menu.y }}
            className="fixed z-[71] w-40 rounded-lg border border-border bg-popover text-popover-foreground shadow-lg py-1 text-xs"
          >
            {menu.kind === 'folder' ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setRenamingFolderId(menu.folder.id);
                    setRenameValue(menu.folder.name);
                    setMenu(null);
                  }}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 hover:bg-muted text-left"
                >
                  <Pencil size={12} /> 重新命名
                </button>
                {menu.depth < MAX_FOLDER_DEPTH && (
                  <button
                    type="button"
                    onClick={() => {
                      expandFolder(menu.folder.id);
                      setNewFolderParentId(menu.folder.id);
                      setNewFolderName('');
                      setMenu(null);
                    }}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 hover:bg-muted text-left"
                  >
                    <FolderPlus size={12} /> 新增子資料夾
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setActiveFolderId(menu.folder.id);
                    setCreatingProjectForFolder(menu.folder.id);
                    setMenu(null);
                  }}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 hover:bg-muted text-left"
                >
                  <Plus size={12} /> 在此新增專案
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMoveTarget({ kind: 'folder', folder: menu.folder });
                    setMenu(null);
                  }}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 hover:bg-muted text-left"
                >
                  <FolderInput size={12} /> 移動到…
                </button>
                <div className="my-1 border-t border-border/60" />
                <button
                  type="button"
                  onClick={() => {
                    const target = menu.folder;
                    setMenu(null);
                    void deleteFolder(target);
                  }}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 hover:bg-destructive/10 text-destructive text-left"
                >
                  <Trash2 size={12} /> 刪除
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const pid = menu.project.id;
                    setMenu(null);
                    router.push(STUDIO_ROUTES.project(pid));
                  }}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 hover:bg-muted text-left"
                >
                  <ExternalLink size={12} /> 開啟
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMoveTarget({ kind: 'project', project: menu.project });
                    setMenu(null);
                  }}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 hover:bg-muted text-left"
                >
                  <FolderInput size={12} /> 移動到…
                </button>
              </>
            )}
          </div>
        </>
      )}

      {/* 移動到… 資料夾選擇器彈窗 */}
      {moveTarget && (
        <MoveFolderModal
          target={moveTarget}
          folders={folders}
          childrenByParent={childrenByParent}
          busy={busy}
          onClose={() => setMoveTarget(null)}
          onConfirm={(destFolderId) => {
            if (moveTarget.kind === 'folder') {
              void moveFolder(moveTarget.folder.id, destFolderId);
            } else {
              void moveProject(moveTarget.project.id, destFolderId);
            }
          }}
        />
      )}

      {/* 新專案對話框（重用既有的 NewProjectDialog） */}
      {creatingProjectForFolder !== undefined && (
        <NewProjectDialog
          onClose={() => setCreatingProjectForFolder(undefined)}
          onCreated={async (newId) => {
            const targetFid = creatingProjectForFolder;
            if (targetFid) {
              try {
                await episodeMatrixApi.patchProjectMeta(newId, { folder_id: targetFid });
                expandFolder(targetFid);
              } catch {
                /* 專案已建立，若指定資料夾失敗仍導向新專案 */
              }
            }
            notifyProjectsChanged();
            router.push(STUDIO_ROUTES.project(newId));
          }}
        />
      )}
    </div>
  );
}

function MoveFolderModal({
  target,
  folders,
  childrenByParent,
  busy,
  onClose,
  onConfirm,
}: {
  target: MoveTargetState;
  folders: ProjectFolder[];
  childrenByParent: Map<string | null, ProjectFolder[]>;
  busy: boolean;
  onClose: () => void;
  onConfirm: (folderId: string | null) => void;
}) {
  const initialSelection = target.kind === 'folder'
    ? target.folder.parent_id
    : (target.project.folder_id ?? null);
  const [selected, setSelected] = useState<string | null>(initialSelection);
  const [filter, setFilter] = useState('');

  const { excludedIds, movedHeight } = useMemo(() => {
    if (target.kind !== 'folder') {
      return { excludedIds: new Set<string>(), movedHeight: 0 };
    }
    const desc = computeDescendantIds(target.folder.id, childrenByParent);
    desc.add(target.folder.id);
    return {
      excludedIds: desc,
      movedHeight: computeSubtreeHeight(target.folder.id, childrenByParent),
    };
  }, [target, childrenByParent]);

  const options = useMemo(() => {
    const result: Array<{ folder: ProjectFolder; depth: number; disabled: boolean }> = [];
    const walk = (parentId: string | null, depth: number) => {
      const list = childrenByParent.get(parentId) ?? [];
      for (const f of list) {
        if (excludedIds.has(f.id)) continue;
        const exceedsDepth = target.kind === 'folder' && depth + 1 + movedHeight > MAX_FOLDER_DEPTH;
        result.push({ folder: f, depth, disabled: exceedsDepth });
        walk(f.id, depth + 1);
      }
    };
    walk(null, 1);
    const q = filter.trim().toLowerCase();
    return q ? result.filter((o) => o.folder.name.toLowerCase().includes(q)) : result;
  }, [childrenByParent, excludedIds, target.kind, movedHeight, filter]);

  const title = target.kind === 'folder'
    ? `移動資料夾「${target.folder.name}」`
    : `移動專案「${target.project.title}」`;

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center px-3 bg-black/40"
      onClick={onClose}
    >
      <div
        className={`w-full max-w-sm p-4 space-y-3 ${dialogCls}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold truncate">{title}</h3>
          <button type="button" onClick={onClose} className="p-1 text-muted-foreground hover:text-foreground" aria-label="關閉">
            <X size={14} />
          </button>
        </div>

        {folders.length > 6 && (
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="篩選資料夾…"
            className={`${inputCls} py-1.5 text-xs`}
          />
        )}

        <div className="max-h-60 overflow-y-auto border border-border rounded-lg p-1 space-y-0.5 text-xs">
          <button
            type="button"
            onClick={() => setSelected(null)}
            className={`w-full flex items-center gap-2 px-2 py-1.5 rounded text-left transition-colors ${
              selected === null
                ? 'bg-admin-accent-100 text-admin-accent-800 font-medium dark:bg-admin-accent-800/40 dark:text-admin-accent-100'
                : 'hover:bg-muted'
            }`}
          >
            <Folder size={13} className="text-muted-foreground flex-shrink-0" />
            <span>{target.kind === 'folder' ? '根目錄（無上層資料夾）' : '根目錄（未分類）'}</span>
          </button>

          {options.map(({ folder, depth, disabled }) => (
            <button
              key={folder.id}
              type="button"
              disabled={disabled}
              onClick={() => setSelected(folder.id)}
              style={{ paddingLeft: `${depth * 14 + 8}px` }}
              className={`w-full flex items-center gap-2 pr-2 py-1.5 rounded text-left transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                selected === folder.id
                  ? 'bg-admin-accent-100 text-admin-accent-800 font-medium dark:bg-admin-accent-800/40 dark:text-admin-accent-100'
                  : 'hover:bg-muted'
              }`}
              title={disabled ? `移動後超過深度上限（${MAX_FOLDER_DEPTH} 層）` : folder.name}
            >
              <Folder size={13} className="text-muted-foreground flex-shrink-0" />
              <span className="truncate flex-1">{folder.name}</span>
              {disabled && <span className="text-[10px] text-muted-foreground">超過層級</span>}
            </button>
          ))}
        </div>

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={btnGhost}>取消</button>
          <button
            type="button"
            disabled={busy || selected === initialSelection}
            onClick={() => onConfirm(selected)}
            className={btnPrimary}
          >
            {busy ? '移動中…' : '確認移動'}
          </button>
        </div>
      </div>
    </div>
  );
}

export function ProjectTreeNav() {
  return (
    <Suspense fallback={<div className="px-2 py-3 text-xs text-muted-foreground">載入中…</div>}>
      <ProjectTreeNavInner />
    </Suspense>
  );
}
