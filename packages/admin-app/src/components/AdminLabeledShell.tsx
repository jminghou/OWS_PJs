'use client';

/**
 * labeled 外殼：頂列（產品名／搜尋／快速動作／主題／使用者）＋ 240px 文字標籤分組側欄。
 *
 * 只用 token 類別（bg-background / bg-card / border-border / text-muted-foreground …），
 * 深色模式 = 根節點加 `dark` class，globals.css 的 .dark 會把整組 HSL 變數換掉。
 * 不動 Tailwind 的 darkMode 設定，公開站完全不受影響。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useAuthStore } from '@ows/platform-api';
import { getAdminConfig, getHomePath } from '../config';
import type { AdminNavGroup } from '../config';
import { PLATFORM_NAV } from '../platformNav';
import { isNavActive, useVisibleGroups } from './useVisibleNav';

type Theme = 'light' | 'dark';
const THEME_KEY = 'ows-admin-theme';

/** 選單項目沒提供圖示時的通用圖示（與 rail 外殼相同），避免文字沒對齊。 */
function GenericNavIcon() {
  return (
    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 6h16M4 12h16M4 18h7" />
    </svg>
  );
}
const COLLAPSED_KEY = 'ows-admin-nav-collapsed';
const PANEL_COLLAPSED_KEY = 'ows-admin-nav-panel-collapsed';
const SIDEBAR_WIDTH_KEY = 'ows-admin-sidebar-width';
const DEFAULT_SIDEBAR_WIDTH = 240;
const MIN_SIDEBAR_WIDTH = 200;
const MAX_SIDEBAR_WIDTH = 480;

function clampSidebarWidth(value: number): number {
  return Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, Math.round(value)));
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export default function AdminLabeledShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, logout } = useAuthStore();
  const { siteName, productName, extraNav = [], navGroups, globalSearch, quickAction } = getAdminConfig();

  const groups: AdminNavGroup[] = navGroups ?? [
    { items: PLATFORM_NAV },
    ...(extraNav.length ? [{ items: extraNav }] : []),
  ];
  const visible = useVisibleGroups(groups);

  const [theme, setTheme] = useState<Theme>('light');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [panelCollapsed, setPanelCollapsed] = useState<Record<string, boolean>>({});
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [desktopSidebarHidden, setDesktopSidebarHidden] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState<number>(DEFAULT_SIDEBAR_WIDTH);
  const [resizing, setResizing] = useState(false);
  const [userMenu, setUserMenu] = useState(false);
  const cleanupResizeRef = useRef<(() => void) | null>(null);

  // 初始狀態放在 effect 讀，避免 SSR/CSR 不一致
  useEffect(() => {
    setTheme(readJson<Theme>(THEME_KEY, 'light'));
    setCollapsed(readJson<Record<string, boolean>>(COLLAPSED_KEY, {}));
    setPanelCollapsed(readJson<Record<string, boolean>>(PANEL_COLLAPSED_KEY, {}));
    const savedWidth = readJson<number>(SIDEBAR_WIDTH_KEY, DEFAULT_SIDEBAR_WIDTH);
    if (typeof savedWidth === 'number' && Number.isFinite(savedWidth)) {
      setSidebarWidth(clampSidebarWidth(savedWidth));
    }
  }, []);

  useEffect(() => {
    return () => {
      cleanupResizeRef.current?.();
    };
  }, []);

  const startResize = useCallback((e: ReactMouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    cleanupResizeRef.current?.();
    const startX = e.clientX;
    const startW = sidebarWidth;
    let latestW = startW;

    setResizing(true);
    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    const onMove = (ev: MouseEvent) => {
      latestW = clampSidebarWidth(startW + (ev.clientX - startX));
      setSidebarWidth(latestW);
    };
    const cleanup = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = prevCursor;
      setResizing(false);
      cleanupResizeRef.current = null;
    };
    const onUp = () => {
      cleanup();
      try { window.localStorage.setItem(SIDEBAR_WIDTH_KEY, JSON.stringify(latestW)); } catch { /* ignore */ }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    cleanupResizeRef.current = cleanup;
  }, [sidebarWidth]);

  const resetSidebarWidth = useCallback(() => {
    setSidebarWidth(DEFAULT_SIDEBAR_WIDTH);
    try { window.localStorage.setItem(SIDEBAR_WIDTH_KEY, JSON.stringify(DEFAULT_SIDEBAR_WIDTH)); } catch { /* ignore */ }
  }, []);

  // 抽屜：Esc 關閉
  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setDrawerOpen(false);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [drawerOpen]);

  const toggleTheme = () => {
    const next: Theme = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    try { window.localStorage.setItem(THEME_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  };

  const groupKey = (g: AdminNavGroup, idx: number) => g.label || `g${idx}`;
  const isCollapsed = (g: AdminNavGroup, idx: number, activeInside: boolean) => {
    const k = groupKey(g, idx);
    return k in collapsed ? collapsed[k] : (!!g.defaultCollapsed && !activeInside);
  };
  const toggleGroup = (g: AdminNavGroup, idx: number, activeInside: boolean) => {
    const k = groupKey(g, idx);
    const next = { ...collapsed, [k]: !isCollapsed(g, idx, activeInside) };
    setCollapsed(next);
    try { window.localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  };

  const togglePanel = (href: string) => {
    setPanelCollapsed((prev) => {
      const next = { ...prev, [href]: !prev[href] };
      try { window.localStorage.setItem(PANEL_COLLAPSED_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  };

  const handleLogout = () => {
    logout();
    router.push('/admin/login');
  };

  // 兩層：分組標題（主選單）粗體、深色、箭頭在右；項目（次選單）縮排、掛在左側導引線上、字較小較淡
  const sidebar = (
    <nav className="flex-1 overflow-y-auto px-3 py-3">
      {visible.map((g, idx) => {
        const activeInside = g.items.some((i) => isNavActive(pathname, i.href));
        const closed = !!g.collapsible && isCollapsed(g, idx, activeInside);
        const nested = !!g.label;
        const headerCls = `w-full flex items-center gap-2 px-2.5 py-2.5 lg:py-2 rounded-lg text-[15px] lg:text-sm font-semibold ${
          activeInside ? 'text-admin-accent-700 dark:text-admin-accent-200' : 'text-foreground'
        }`;
        return (
          <div key={groupKey(g, idx)} className={idx > 0 && nested ? 'mt-1 pt-1 border-t border-border/60' : ''}>
            {g.label && (
              g.collapsible ? (
                <button
                  type="button"
                  onClick={() => toggleGroup(g, idx, activeInside)}
                  aria-expanded={!closed}
                  className={`${headerCls} hover:bg-muted`}
                >
                  <span className="flex-1 text-left truncate">{g.label}</span>
                  <svg className={`w-4 h-4 flex-shrink-0 text-muted-foreground transition-transform ${closed ? '' : 'rotate-90'}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 5l7 7-7 7" />
                  </svg>
                </button>
              ) : (
                <div className={headerCls}>{g.label}</div>
              )
            )}
            {!closed && (
              <ul className={`space-y-0.5 ${nested ? 'ml-[19px] mb-2 pl-2 border-l border-border' : 'mb-2'}`}>
                {g.items.map((item) => {
                  const active = isNavActive(pathname, item.href);
                  const hasPanel = Boolean(item.panel);
                  const panelClosed = hasPanel && !!panelCollapsed[item.href];
                  const rowToneCls = active
                    ? 'bg-admin-accent-100 text-admin-accent-800 font-medium dark:bg-admin-accent-800/40 dark:text-admin-accent-100'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground';
                  return (
                    <li key={item.href}>
                      {hasPanel ? (
                        <div className={`flex items-center rounded-lg text-[14px] lg:text-[13px] transition-colors ${rowToneCls}`}>
                          <Link
                            href={item.href}
                            onClick={() => setDrawerOpen(false)}
                            className="flex items-center gap-2.5 flex-1 min-w-0 pl-2.5 pr-1 py-2 lg:py-1.5"
                          >
                            <span className={`flex-shrink-0 [&>svg]:w-4 [&>svg]:h-4 ${active ? '' : 'text-muted-foreground/80'}`}>
                              {item.icon ?? <GenericNavIcon />}
                            </span>
                            <span className="truncate flex-1 min-w-0">{item.label}</span>
                            {item.badge && <span className="flex-shrink-0 text-xs text-muted-foreground">{item.badge}</span>}
                          </Link>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              togglePanel(item.href);
                            }}
                            aria-expanded={!panelClosed}
                            aria-label={panelClosed ? '展開子面板' : '收合子面板'}
                            title={panelClosed ? '展開' : '收合'}
                            className={`flex-shrink-0 inline-flex items-center justify-center w-6 h-6 mr-1 rounded-md transition-colors ${
                              active
                                ? 'text-admin-accent-700 hover:bg-admin-accent-200/70 dark:text-admin-accent-200 dark:hover:bg-admin-accent-700/50'
                                : 'text-muted-foreground hover:bg-background/60 hover:text-foreground'
                            }`}
                          >
                            <svg
                              className={`w-3.5 h-3.5 transition-transform ${panelClosed ? '' : 'rotate-90'}`}
                              fill="none"
                              stroke="currentColor"
                              viewBox="0 0 24 24"
                              aria-hidden="true"
                            >
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 5l7 7-7 7" />
                            </svg>
                          </button>
                        </div>
                      ) : (
                        <Link
                          href={item.href}
                          onClick={() => setDrawerOpen(false)}
                          className={`flex items-center gap-2.5 px-2.5 py-2 lg:py-1.5 rounded-lg text-[14px] lg:text-[13px] transition-colors ${rowToneCls}`}
                        >
                          <span className={`flex-shrink-0 [&>svg]:w-4 [&>svg]:h-4 ${active ? '' : 'text-muted-foreground/80'}`}>
                            {item.icon ?? <GenericNavIcon />}
                          </span>
                          <span className="truncate flex-1">{item.label}</span>
                          {item.badge && <span className="flex-shrink-0 text-xs text-muted-foreground">{item.badge}</span>}
                        </Link>
                      )}
                      {item.panel && !panelClosed && (
                        <div className="mt-0.5 mb-1.5">
                          {item.panel}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        );
      })}
    </nav>
  );

  return (
    <div className={theme === 'dark' ? 'dark' : ''} data-theme={theme}>
      <div className="ows-admin flex flex-col h-screen h-dvh bg-background text-foreground">
        {/* 頂列 */}
        <header className="flex items-center gap-1.5 sm:gap-3 h-14 px-2 sm:px-4 border-b border-border bg-card flex-shrink-0">
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            className="lg:hidden flex items-center justify-center w-10 h-10 rounded-md text-muted-foreground hover:bg-muted"
            aria-label="開啟選單"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
          <button
            type="button"
            onClick={() => setDesktopSidebarHidden((v) => !v)}
            className="hidden lg:inline-flex items-center justify-center w-8 h-8 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            title={desktopSidebarHidden ? '展開側欄' : '收合側欄'}
            aria-label={desktopSidebarHidden ? '展開側欄' : '收合側欄'}
            aria-expanded={!desktopSidebarHidden}
          >
            <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
          <Link href={getHomePath()} className="hidden sm:block text-[15px] font-semibold tracking-tight whitespace-nowrap">
            {productName || siteName}
          </Link>
          <div className="flex-1 flex justify-center sm:px-2 min-w-0">
            {globalSearch && <div className="w-full max-w-[560px]">{globalSearch}</div>}
          </div>
          <div className="flex items-center gap-1 sm:gap-2 flex-shrink-0">
            {quickAction}
            <button
              type="button"
              onClick={toggleTheme}
              className="hidden md:inline-flex p-2 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
              title={theme === 'dark' ? '切換淺色' : '切換深色'}
            >
              {theme === 'dark' ? (
                <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z" />
                </svg>
              ) : (
                <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z" />
                </svg>
              )}
            </button>
            <div className="relative">
              <button
                type="button"
                onClick={() => setUserMenu((o) => !o)}
                className="flex items-center justify-center w-10 h-10 md:w-8 md:h-8 rounded-full bg-muted text-sm font-medium"
                title={`${user?.username} (${user?.role})`}
              >
                {user?.username?.charAt(0).toUpperCase()}
              </button>
              {userMenu && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setUserMenu(false)} />
                  <div className="absolute right-0 top-full mt-1 z-50 w-52 md:w-44 rounded-lg border border-border bg-popover text-popover-foreground shadow-lg py-1 text-sm">
                    <div className="px-3 py-2 border-b border-border">
                      <div className="font-medium truncate">{user?.username}</div>
                      <div className="text-xs text-muted-foreground">{user?.role}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => { toggleTheme(); setUserMenu(false); }}
                      className="md:hidden w-full text-left px-3 py-3 hover:bg-muted"
                    >
                      {theme === 'dark' ? '切換淺色模式' : '切換深色模式'}
                    </button>
                    <button type="button" onClick={handleLogout} className="w-full text-left px-3 py-3 md:py-2 hover:bg-muted">登出</button>
                  </div>
                </>
              )}
            </div>
          </div>
        </header>

        <div className="flex flex-1 min-h-0">
          {/* 桌面側欄（可拖曳右側調整寬度，雙擊重設） */}
          {!desktopSidebarHidden && (
            <aside
              style={{ width: sidebarWidth, maxWidth: '45vw' }}
              className="relative hidden lg:flex flex-col flex-shrink-0 border-r border-border bg-card"
            >
              {sidebar}
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="調整側欄寬度（雙擊重設）"
                title="拖曳調整側欄寬度，雙擊重設"
                onMouseDown={startResize}
                onDoubleClick={resetSidebarWidth}
                className={`absolute top-0 right-0 bottom-0 w-1.5 -mr-[3px] cursor-col-resize z-20 transition-colors ${
                  resizing ? 'bg-admin-accent-500/60' : 'hover:bg-admin-accent-500/40'
                }`}
              />
            </aside>
          )}

          {/* 行動抽屜 */}
          {drawerOpen && (
            <div className="fixed inset-0 z-50 lg:hidden">
              <div className="absolute inset-0 bg-black/40" onClick={() => setDrawerOpen(false)} />
              <aside
                onClick={(e) => {
                  if ((e.target as HTMLElement).closest('a[href]')) setDrawerOpen(false);
                }}
                className="absolute inset-y-0 left-0 w-[85%] max-w-[18rem] bg-card border-r border-border flex flex-col shadow-xl pb-[env(safe-area-inset-bottom)]"
              >
                <div className="flex items-center justify-between h-14 px-4 border-b border-border">
                  <span className="font-semibold">{productName || siteName}</span>
                  <button type="button" onClick={() => setDrawerOpen(false)} className="-mr-2 flex items-center justify-center w-11 h-11 text-muted-foreground" aria-label="關閉">
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </div>
                {sidebar}
              </aside>
            </div>
          )}

          <main className="flex-1 min-w-0 overflow-y-auto">
            {children}
          </main>
        </div>
      </div>
    </div>
  );
}
