'use client';

/**
 * 側欄專案樹與內容專案頁共用的輕量資料快取與跨元件同步事件。
 * 任何地方建立／編輯／刪除專案或變更資料夾後呼叫 notifyProjectsChanged()，
 * 側欄專案樹會立即重抓最新資料。
 */
import { useCallback, useEffect, useState } from 'react';
import { projectApi, projectFolderApi } from './api';
import type { CompactProject, ProjectFolder, ProjectFolderTree } from './types';

export const PROJECTS_CHANGED_EVENT = 'ows-studio-projects-changed';

interface TreeStoreState {
  folders: ProjectFolder[];
  version: number;
  projects: CompactProject[];
  loading: boolean;
  error: string | null;
  loadedKey: string | null;
}

const state: TreeStoreState = {
  folders: [],
  version: 0,
  projects: [],
  loading: true,
  error: null,
  loadedKey: null,
};

let inflightKey: string | null = null;
let inflightPromise: Promise<void> | null = null;
let nextEventId = 1;
let lastHandledEventId = 0;
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((fn) => fn());
}

export function setFolderTreeSnapshot(tree: ProjectFolderTree): void {
  state.folders = tree.folders;
  state.version = tree.version;
  emit();
}

export function notifyProjectsChanged(): void {
  state.loadedKey = null;
  const eventId = nextEventId++;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(PROJECTS_CHANGED_EVENT, { detail: { eventId } }));
  }
  emit();
}

function makeQueryKey(includeArchived: boolean): string {
  return includeArchived ? '1' : '0';
}

export function fetchProjectTree(
  includeArchived: boolean,
  force = false,
): Promise<void> {
  const key = makeQueryKey(includeArchived);
  if (!force && state.loadedKey === key && !state.error) {
    return Promise.resolve();
  }
  if (!force && inflightPromise && inflightKey === key) {
    return inflightPromise;
  }

  inflightKey = key;
  if (state.loadedKey === null) {
    state.loading = true;
    emit();
  }

  const p = Promise.all([
    projectFolderApi.getTree(),
    projectApi.listCompact({
      include_archived: includeArchived ? 1 : undefined,
    }),
  ])
    .then(([treeRes, projRes]) => {
      state.folders = treeRes.folders;
      state.version = treeRes.version;
      state.projects = projRes.projects;
      state.error = null;
      state.loadedKey = key;
    })
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : '載入專案樹失敗';
      state.error = msg;
    })
    .finally(() => {
      state.loading = false;
      if (inflightPromise === p) {
        inflightPromise = null;
        inflightKey = null;
      }
      emit();
    });

  inflightPromise = p;
  return p;
}

export function useProjectTreeStore(includeArchived: boolean) {
  const [, tick] = useState(0);

  const reload = useCallback((force = true) => {
    return fetchProjectTree(includeArchived, force);
  }, [includeArchived]);

  useEffect(() => {
    const onStoreChange = () => tick((n) => n + 1);
    listeners.add(onStoreChange);
    fetchProjectTree(includeArchived, false);

    const onExternalChange = (ev: Event) => {
      const detail = (ev as CustomEvent<{ eventId?: number }>).detail;
      const eid = detail?.eventId;
      if (eid && eid <= lastHandledEventId) return;
      if (eid) lastHandledEventId = eid;
      fetchProjectTree(includeArchived, true);
    };
    window.addEventListener(PROJECTS_CHANGED_EVENT, onExternalChange);
    return () => {
      listeners.delete(onStoreChange);
      window.removeEventListener(PROJECTS_CHANGED_EVENT, onExternalChange);
    };
  }, [includeArchived]);

  return {
    folders: state.folders,
    version: state.version,
    projects: state.projects,
    loading: state.loading,
    error: state.error,
    reload,
  };
}
