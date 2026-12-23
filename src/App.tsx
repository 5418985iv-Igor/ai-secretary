import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckSquare,
  FolderKanban,
  Home,
  Lightbulb,
  Menu,
  NotebookPen,
  Search,
  Settings,
  Sun,
  Users,
  X,
} from 'lucide-react';
import { ApiError, api } from './lib/api';
import { isTrustedOAuthOrigin, mapAuthErrorMessage, requestGoogleAuthUrl } from './lib/auth';
import { isTaskActive, isTaskOverdue } from './lib/utils';
import { LoginView } from './components/LoginView';
import { HomeView } from './components/HomeView';
import { NotesView } from './components/NotesView';
import { TasksView } from './components/TasksView';
import { ProjectsView } from './components/ProjectsView';
import { SearchView } from './components/SearchView';
import { MyDayView } from './components/MyDayView';
import { SettingsView } from './components/SettingsView';
import { UsersAdminView } from './components/UsersAdminView';
import { PWAInstallButton } from './components/PWAInstallButton';
import { OfflineIndicator } from './components/OfflineIndicator';
import type { AskCitation, AuthConfigStatus, BootstrapPayload, UserProfile } from './shared/types';

type TabId =
  | 'home'
  | 'notes'
  | 'tasks'
  | 'projects'
  | 'ideas'
  | 'search'
  | 'myday'
  | 'users'
  | 'settings';

const BASE_NAV_ITEMS: { id: TabId; label: string; icon: typeof Home; adminOnly?: boolean }[] = [
  { id: 'home', label: 'Главная', icon: Home },
  { id: 'notes', label: 'Мои записи', icon: NotebookPen },
  { id: 'tasks', label: 'Задачи', icon: CheckSquare },
  { id: 'projects', label: 'Проекты', icon: FolderKanban },
  { id: 'ideas', label: 'Идеи', icon: Lightbulb },
  { id: 'search', label: 'Поиск', icon: Search },
  { id: 'myday', label: 'Мой день', icon: Sun },
  { id: 'users', label: 'Пользователи', icon: Users, adminOnly: true },
  { id: 'settings', label: 'Настройки', icon: Settings },
];

interface ToastState {
  message: string;
  kind: 'success' | 'error' | 'info';
}

export default function App() {
  const [sessionUser, setSessionUser] = useState<UserProfile | null>(null);
  const [authConfig, setAuthConfig] = useState<AuthConfigStatus | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const [data, setData] = useState<BootstrapPayload | null>(null);
  const [loadingData, setLoadingData] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<TabId>('home');
  const [highlightNoteId, setHighlightNoteId] = useState<number | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<number | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [toast, setToast] = useState<ToastState | null>(null);

  const showToast = useCallback((message: string, kind: 'success' | 'error' | 'info' = 'info') => {
    setToast({ message, kind });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(timer);
  }, [toast]);

  // Apply Tailwind v4 `.dark` class and sync browser theme-color
  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', theme === 'dark' ? '#0f172a' : '#f8fafc');
    }
  }, [theme]);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const handleAccessLost = useCallback((reason?: string) => {
    setSessionUser(null);
    setData(null);
    setActiveTab('home');
    setAuthError(mapAuthErrorMessage(reason));
  }, []);

  const loadWorkspace = useCallback(async (silent = false) => {
    if (!silent) setLoadingData(true);
    setLoadError(null);
    try {
      const payload = await api.bootstrap();
      setData(payload);
      setSessionUser(payload.user);
      if (payload.user.settings.theme === 'dark' || payload.user.settings.theme === 'light') {
        setTheme(payload.user.settings.theme);
      }
      if (payload.user.role !== 'admin') {
        setActiveTab((prev) => (prev === 'users' ? 'home' : prev));
      }
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.code === 'USER_BLOCKED' || err.code === 'ACCESS_REVOKED')) {
        handleAccessLost(err.code);
        return;
      }
      setLoadError(err instanceof Error ? err.message : 'Не удалось загрузить базу данных.');
    } finally {
      if (!silent) setLoadingData(false);
    }
  }, [handleAccessLost]);

  const checkSession = useCallback(async (loadDataIfSignedIn = true) => {
    try {
      const res = await api.authMe();
      setAuthConfig(res.config);
      if (res.authenticated && res.user) {
        setSessionUser(res.user);
        setAuthError(null);
        if (loadDataIfSignedIn) {
          await loadWorkspace();
        }
      } else {
        setSessionUser(null);
        setData(null);
        if (res.revokedReason) {
          setAuthError(mapAuthErrorMessage(res.revokedReason));
        }
      }
    } catch {
      setSessionUser(null);
      setData(null);
    } finally {
      setAuthReady(true);
    }
  }, [loadWorkspace]);

  // Initial session check & URL error param handling (for non-popup redirect fallback)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const urlError = params.get('auth_error');
    if (urlError) {
      setAuthError(mapAuthErrorMessage(urlError));
      params.delete('auth_error');
      const nextUrl = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}`;
      window.history.replaceState({}, '', nextUrl);
    }
    void checkSession(true);
  }, [checkSession]);

  // Strict same-origin postMessage listener for Google OAuth popup
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (!isTrustedOAuthOrigin(event.origin)) return;
      if (!popupRef.current || event.source !== popupRef.current) return;

      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopPolling();
        popupRef.current = null;
        setAuthBusy(false);
        setAuthError(null);
        void checkSession(true);
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        stopPolling();
        popupRef.current = null;
        setAuthBusy(false);
        setAuthError(mapAuthErrorMessage(event.data.errorCode, event.data.error));
      }
    };

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      stopPolling();
    };
  }, [checkSession, stopPolling]);

  const handleSignIn = async () => {
    setAuthError(null);
    setAuthBusy(true);
    try {
      const authUrl = await requestGoogleAuthUrl();
      // Open Google's authorization URL directly (never a container route)
      const popup = window.open(authUrl, 'google_oauth_popup', 'width=520,height=660');
      if (!popup) {
        setAuthBusy(false);
        setAuthError('Браузер заблокировал всплывающее окно. Разрешите popup-окна и попробуйте снова.');
        return;
      }

      popupRef.current = popup;
      stopPolling();
      pollTimerRef.current = window.setInterval(() => {
        if (!popup.closed) return;
        stopPolling();
        popupRef.current = null;
        setAuthBusy(false);
        // Re-check session in case COOP severed window.opener
        void checkSession(true);
      }, 500);
    } catch (err) {
      setAuthBusy(false);
      setAuthError(err instanceof Error ? err.message : 'Не удалось начать вход через Google.');
    }
  };

  const handleSignOut = async () => {
    try {
      await api.logout();
    } catch {
      // Ignore logout network error and clear client state
    }
    setSessionUser(null);
    setData(null);
    setActiveTab('home');
    setAuthError(null);
  };

  const handleThemeChange = async (next: 'light' | 'dark') => {
    setTheme(next);
    try {
      await api.updateSettings({ theme: next });
      await loadWorkspace(true);
    } catch {
      showToast('Не удалось сохранить тему на сервере.', 'error');
    }
  };

  const handleNavigate = (tab: string) => {
    setActiveTab(tab as TabId);
    setMobileMenuOpen(false);
    if (tab !== 'notes') setHighlightNoteId(null);
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  const handleOpenNote = (noteId: number) => {
    setHighlightNoteId(noteId);
    setActiveTab('notes');
    setMobileMenuOpen(false);
  };

  const handleOpenCitation = (citation: AskCitation) => {
    if (citation.kind === 'note') {
      handleOpenNote(citation.id);
    } else if (citation.kind === 'project') {
      setSelectedProjectId(citation.id);
      setActiveTab('projects');
    } else if (citation.kind === 'task') {
      setActiveTab('tasks');
    } else {
      setActiveTab('projects');
    }
  };

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-6">
        <p className="text-sm text-slate-500 dark:text-slate-400">Загрузка…</p>
      </div>
    );
  }

  if (!sessionUser) {
    return (
      <>
        <LoginView
          onSignIn={handleSignIn}
          error={authError}
          busy={authBusy}
          config={authConfig}
        />
        <OfflineIndicator />
      </>
    );
  }

  if (loadingData && !data) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-6">
        <div className="max-w-sm w-full space-y-3">
          <div className="h-6 bg-slate-200 dark:bg-slate-800 rounded w-2/3 animate-pulse" />
          <div className="h-28 bg-slate-200 dark:bg-slate-800 rounded-xl animate-pulse" />
          <div className="grid grid-cols-2 gap-3">
            <div className="h-16 bg-slate-200 dark:bg-slate-800 rounded-xl animate-pulse" />
            <div className="h-16 bg-slate-200 dark:bg-slate-800 rounded-xl animate-pulse" />
          </div>
        </div>
      </div>
    );
  }

  if (loadError && !data) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
          <h1 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            Ошибка загрузки данных
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">{loadError}</p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void loadWorkspace()}
              className="px-4 py-2 text-sm font-medium rounded-lg bg-slate-900 text-white dark:bg-blue-600 cursor-pointer"
            >
              Повторить
            </button>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="px-4 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 cursor-pointer"
            >
              Выйти
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!data) return null;

  const isAdmin = data.user.role === 'admin';
  const navItems = BASE_NAV_ITEMS.filter((item) => !item.adminOnly || isAdmin);

  const notesCount = data.notes.filter((n) => !n.isArchived).length;
  const projectsCount = data.projects.length;
  const ideasCount = data.notes.filter((n) => !n.isArchived && n.type === 'idea').length;
  const activeTaskCount = data.tasks.filter((t) => isTaskActive(t.status)).length;
  const overdueTaskCount = data.tasks.filter((t) => isTaskOverdue(t.dueDate, t.status)).length;

  const getNavCount = (id: TabId): { value: number; alert?: boolean; label: string } | null => {
    if (id === 'notes') return { value: notesCount, label: `Сохранено записей: ${notesCount}` };
    if (id === 'projects') return { value: projectsCount, label: `Сохранено проектов: ${projectsCount}` };
    if (id === 'ideas') return { value: ideasCount, label: `Сохранено идей: ${ideasCount}` };
    if (id === 'tasks' && activeTaskCount > 0) {
      return {
        value: activeTaskCount,
        alert: overdueTaskCount > 0,
        label: `Активных задач: ${activeTaskCount}`,
      };
    }
    return null;
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-60 lg:fixed lg:inset-y-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <div className="h-16 px-6 flex items-center border-b border-slate-100 dark:border-slate-800">
          <button
            type="button"
            onClick={() => handleNavigate('home')}
            className="text-base font-semibold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap cursor-pointer"
          >
            Мой AI-секретарь
          </button>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto" aria-label="Основная навигация">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            const count = getNavCount(item.id);
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavigate(item.id)}
                className={`w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800/50 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">{item.label}</span>
                </span>
                {count !== null && (
                  <span
                    aria-label={count.label}
                    title={count.label}
                    className={`text-xs font-mono tabular-nums shrink-0 ${
                      count.alert
                        ? 'text-red-600 dark:text-red-400 font-semibold'
                        : active
                          ? 'text-slate-500 dark:text-slate-400'
                          : 'text-slate-400 dark:text-slate-500'
                    }`}
                  >
                    {count.value}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
          <PWAInstallButton
            variant="sidebar"
            onInstalled={() => showToast('Приложение установлено.', 'success')}
          />
          <div className="px-1 space-y-0.5">
            <p className="text-xs font-medium text-slate-700 dark:text-slate-200 truncate">
              {data.user.displayName || data.user.email}
            </p>
            <p className="text-[11px] text-slate-400 dark:text-slate-500">
              {isAdmin ? 'Администратор' : 'Пользователь'}
            </p>
          </div>
        </div>
      </aside>

      {/* Mobile Top Bar (compact <= 52px) */}
      <header className="lg:hidden fixed top-0 inset-x-0 z-30 h-13 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-b border-slate-200 dark:border-slate-800 px-4 flex items-center justify-between gap-4">
        <button
          type="button"
          onClick={() => handleNavigate('home')}
          className="text-sm font-semibold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0 cursor-pointer"
        >
          Мой AI-секретарь
        </button>
        <button
          type="button"
          onClick={() => setMobileMenuOpen(true)}
          aria-label="Открыть меню"
          className="p-2 -mr-2 text-slate-600 dark:text-slate-300 cursor-pointer min-w-[40px] min-h-[40px] flex items-center justify-center"
        >
          <Menu className="w-5 h-5" />
        </button>
      </header>

      {/* Mobile Slide-out Drawer */}
      {mobileMenuOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-slate-950/40"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative w-72 max-w-[82vw] bg-white dark:bg-slate-900 h-full border-r border-slate-200 dark:border-slate-800 flex flex-col">
            <div className="h-14 px-4 flex items-center justify-between border-b border-slate-100 dark:border-slate-800">
              <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Мой AI-секретарь
              </span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Закрыть меню"
                className="p-2 text-slate-500 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                const count = getNavCount(item.id);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNavigate(item.id)}
                    className={`w-full flex items-center justify-between gap-3 px-3 py-3 rounded-lg text-sm font-medium cursor-pointer ${
                      active
                        ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    <span className="flex items-center gap-3 min-w-0">
                      <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span className="truncate">{item.label}</span>
                    </span>
                    {count !== null && (
                      <span
                        aria-label={count.label}
                        className={`text-xs font-mono tabular-nums shrink-0 ${
                          count.alert
                            ? 'text-red-600 dark:text-red-400 font-semibold'
                            : active
                              ? 'text-slate-500 dark:text-slate-400'
                              : 'text-slate-400 dark:text-slate-500'
                        }`}
                      >
                        {count.value}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
            <div className="p-3 border-t border-slate-100 dark:border-slate-800">
              <PWAInstallButton
                variant="sidebar"
                onInstalled={() => {
                  setMobileMenuOpen(false);
                  showToast('Приложение установлено.', 'success');
                }}
              />
            </div>
          </div>
        </div>
      )}

      {/* Main Content Viewport */}
      <main className="flex-1 lg:pl-60 min-w-0">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 pt-18 pb-24 lg:pt-10 lg:pb-14">
          {activeTab === 'home' && (
            <HomeView
              user={data.user}
              categories={data.categories}
              notes={data.notes}
              tasks={data.tasks}
              projects={data.projects}
              onRefresh={() => loadWorkspace(true)}
              onNavigate={handleNavigate}
              onToast={showToast}
            />
          )}

          {activeTab === 'notes' && (
            <NotesView
              notes={data.notes}
              categories={data.categories}
              projects={data.projects}
              highlightId={highlightNoteId}
              onRefresh={() => loadWorkspace(true)}
              onToast={showToast}
            />
          )}

          {activeTab === 'ideas' && (
            <NotesView
              notes={data.notes}
              categories={data.categories}
              projects={data.projects}
              ideasOnly
              onRefresh={() => loadWorkspace(true)}
              onToast={showToast}
            />
          )}

          {activeTab === 'tasks' && (
            <TasksView
              tasks={data.tasks}
              categories={data.categories}
              projects={data.projects}
              notes={data.notes}
              onRefresh={() => loadWorkspace(true)}
              onOpenNote={handleOpenNote}
              onToast={showToast}
            />
          )}

          {activeTab === 'projects' && (
            <ProjectsView
              user={data.user}
              categories={data.categories}
              projects={data.projects}
              notes={data.notes}
              tasks={data.tasks}
              decisions={data.decisions}
              initialProjectId={selectedProjectId}
              onRefresh={() => loadWorkspace(true)}
              onToast={showToast}
            />
          )}

          {activeTab === 'search' && (
            <SearchView
              notes={data.notes}
              tasks={data.tasks}
              projects={data.projects}
              decisions={data.decisions}
              onOpenCitation={handleOpenCitation}
              onToast={showToast}
            />
          )}

          {activeTab === 'myday' && (
            <MyDayView
              notes={data.notes}
              tasks={data.tasks}
              dailyReviews={data.dailyReviews}
              onRefresh={() => loadWorkspace(true)}
              onToast={showToast}
            />
          )}

          {activeTab === 'users' && isAdmin && (
            <UsersAdminView
              currentUser={data.user}
              onToast={showToast}
              onAccessLost={handleAccessLost}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              user={data.user}
              categories={data.categories}
              theme={theme}
              onThemeChange={handleThemeChange}
              onRefresh={() => loadWorkspace(true)}
              onSignOut={handleSignOut}
              onToast={showToast}
            />
          )}
        </div>
      </main>

      {/* Mobile Bottom Navigation (<= 56px tall, keeping total mobile sticky <= 15%) */}
      <nav
        aria-label="Быстрая навигация"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 h-14 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-t border-slate-200 dark:border-slate-800 grid grid-cols-5"
      >
        {(
          [
            { id: 'home', label: 'Главная', icon: Home },
            { id: 'tasks', label: 'Задачи', icon: CheckSquare },
            { id: 'notes', label: 'Записи', icon: NotebookPen },
            { id: 'projects', label: 'Проекты', icon: FolderKanban },
            { id: 'myday', label: 'Мой день', icon: Sun },
          ] as { id: TabId; label: string; icon: typeof Home }[]
        ).map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleNavigate(item.id)}
              className={`flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium cursor-pointer ${
                active
                  ? 'text-slate-900 dark:text-blue-400'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              <Icon className="w-4 h-4" aria-hidden="true" />
              <span className="truncate max-w-full px-1">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Toast Notification */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-16 lg:bottom-6 right-4 left-4 sm:left-auto sm:max-w-sm z-50 px-4 py-3 rounded-lg text-sm font-medium border shadow-sm transition-opacity ${
            toast.kind === 'error'
              ? 'bg-red-50 text-red-900 border-red-200 dark:bg-red-950 dark:text-red-200 dark:border-red-800'
              : toast.kind === 'success'
                ? 'bg-slate-900 text-white border-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:border-slate-200'
                : 'bg-white text-slate-900 border-slate-200 dark:bg-slate-800 dark:text-slate-100 dark:border-slate-700'
          }`}
        >
          {toast.message}
        </div>
      )}
      <OfflineIndicator />
    </div>
  );
}
