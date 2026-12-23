import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Download,
  KeyRound,
  LogOut,
  MonitorSmartphone,
  Moon,
  Plus,
  RefreshCw,
  Sun,
  Trash2,
  Upload,
} from 'lucide-react';
import { ApiError, api } from '../lib/api';
import { PWAInstallButton } from './PWAInstallButton';
import type { CategoryRecord, UserProfile, UserSessionRecord } from '../shared/types';

interface SettingsViewProps {
  user: UserProfile;
  categories: CategoryRecord[];
  theme: 'light' | 'dark';
  onThemeChange: (next: 'light' | 'dark') => Promise<void>;
  onRefresh: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onAccessLost: (reason?: string) => void;
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function SettingsView({
  user,
  categories,
  theme,
  onThemeChange,
  onRefresh,
  onSignOut,
  onAccessLost,
  onToast,
}: SettingsViewProps) {
  const [newCategory, setNewCategory] = useState('');
  const [busy, setBusy] = useState(false);
  const [importSummary, setImportSummary] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // Active Sessions State
  const [sessions, setSessions] = useState<UserSessionRecord[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [sessionBusyId, setSessionBusyId] = useState<number | 'others' | 'all' | null>(null);

  // Change Password State
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [revokeOthersOnPasswordChange, setRevokeOthersOnPasswordChange] = useState(true);
  const [changingPassword, setChangingPassword] = useState(false);

  const loadSessions = useCallback(async () => {
    setSessionsLoading(true);
    try {
      const res = await api.getMySessions();
      setSessions(res.sessions);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.code === 'USER_BLOCKED' || err.code === 'ACCESS_REVOKED')) {
        onAccessLost(err.code);
        return;
      }
      onToast(err instanceof Error ? err.message : 'Не удалось загрузить активные сессии.', 'error');
    } finally {
      setSessionsLoading(false);
    }
  }, [onAccessLost, onToast]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const handleRevokeSession = async (session: UserSessionRecord) => {
    setSessionBusyId(session.id);
    try {
      const res = await api.revokeMySession(session.id);
      if (res.loggedOutCurrent) {
        onAccessLost('SESSION_EXPIRED');
        return;
      }
      onToast(`Сессия «${session.deviceLabel}» завершена.`, 'info');
      await loadSessions();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Не удалось завершить сессию.', 'error');
    } finally {
      setSessionBusyId(null);
    }
  };

  const handleRevokeOtherSessions = async () => {
    setSessionBusyId('others');
    try {
      const res = await api.revokeOtherSessions();
      onToast(
        res.revokedCount > 0
          ? `Завершено других сессий: ${res.revokedCount}.`
          : 'Других активных сессий нет.',
        'success',
      );
      await loadSessions();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Не удалось завершить другие сессии.', 'error');
    } finally {
      setSessionBusyId(null);
    }
  };

  const handleRevokeAllSessions = async () => {
    setSessionBusyId('all');
    try {
      await api.revokeAllMySessions();
      onToast('Выход выполнен на всех устройствах.', 'info');
      onAccessLost('SESSION_EXPIRED');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Не удалось завершить все сессии.', 'error');
    } finally {
      setSessionBusyId(null);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 8) {
      onToast('Новый пароль должен содержать минимум 8 символов.', 'error');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      onToast('Новый пароль и подтверждение не совпадают.', 'error');
      return;
    }
    setChangingPassword(true);
    try {
      await api.changePassword({
        currentPassword,
        newPassword,
        revokeOtherSessions: revokeOthersOnPasswordChange,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      onToast(
        revokeOthersOnPasswordChange
          ? 'Пароль обновлён, остальные сессии завершены.'
          : 'Пароль успешно обновлён.',
        'success',
      );
      await loadSessions();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Не удалось сменить пароль.', 'error');
    } finally {
      setChangingPassword(false);
    }
  };

  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newCategory.trim();
    if (clean.length < 2) return;
    setBusy(true);
    try {
      await api.addCategory(clean);
      setNewCategory('');
      await onRefresh();
      onToast(`Категория «${clean}» добавлена.`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Ошибка добавления категории.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteCategory = async (cat: CategoryRecord) => {
    try {
      await api.deleteCategory(cat.id);
      await onRefresh();
      onToast(`Категория «${cat.name}» удалена.`, 'info');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Не удалось удалить категорию.', 'error');
    }
  };

  const handleToggleGeo = async () => {
    try {
      await api.updateSettings({ autoGeolocation: !user.settings.autoGeolocation });
      await onRefresh();
      onToast('Настройка геолокации сохранена.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Ошибка сохранения настроек.', 'error');
    }
  };

  const handleDefaultCategory = async (val: string) => {
    try {
      await api.updateSettings({ defaultCategory: val });
      await onRefresh();
      onToast('Категория по умолчанию обновлена.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Ошибка сохранения настроек.', 'error');
    }
  };

  const handleExport = async () => {
    setBusy(true);
    try {
      await api.downloadExport();
      onToast('Резервная копия JSON скачана.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Ошибка экспорта.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setImportSummary(null);
    try {
      const text = await file.text();
      const parsed: unknown = JSON.parse(text);
      const res = await api.importBackup(parsed);
      const s = res.stats;
      const msg = `Импорт завершён: категорий ${s.categories}, проектов ${s.projects}, записей ${s.notes}, задач ${s.tasks}, решений ${s.decisions}. Пропущено дубликатов: ${s.skipped}.`;
      setImportSummary(msg);
      await onRefresh();
      onToast('База данных восстановлена из JSON.', 'success');
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : 'Не удалось импортировать файл резервной копии.',
        'error',
      );
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const otherSessionsCount = sessions.filter((s) => !s.isCurrent).length;

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          Настройки
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
          Категории, геолокация, оформление, безопасность, сессии и резервное копирование.
        </p>
      </div>

      {/* Preferences */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          Параметры работы
        </h2>

        <div className="flex items-center justify-between gap-4 py-2 border-b border-slate-100 dark:border-slate-800">
          <div>
            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">Тема оформления</p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Переключение между светлой и тёмной темой
            </p>
          </div>
          <button
            type="button"
            onClick={() => void onThemeChange(theme === 'dark' ? 'light' : 'dark')}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
          >
            {theme === 'dark' ? (
              <>
                <Sun className="w-4 h-4" aria-hidden="true" />
                <span>Светлая</span>
              </>
            ) : (
              <>
                <Moon className="w-4 h-4" aria-hidden="true" />
                <span>Тёмная</span>
              </>
            )}
          </button>
        </div>

        <div className="flex items-center justify-between gap-4 py-2 border-b border-slate-100 dark:border-slate-800">
          <div>
            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
              Сохранять геолокацию записей
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Если браузер разрешает доступ, координаты прикрепляются к новой мысли
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleToggleGeo()}
            className={`px-4 py-2 rounded-lg text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
              user.settings.autoGeolocation
                ? 'bg-slate-900 text-white border-slate-900 dark:bg-blue-600 dark:border-blue-600'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
            }`}
          >
            {user.settings.autoGeolocation ? 'Включено' : 'Выключено'}
          </button>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-2">
          <div>
            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
              Категория по умолчанию
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Используется для быстрого сохранения без AI-обработки
            </p>
          </div>
          <select
            value={user.settings.defaultCategory}
            onChange={(e) => void handleDefaultCategory(e.target.value)}
            className="px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          >
            {categories.map((c) => (
              <option key={c.id} value={c.name}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
      </section>

      {/* Active Sessions Management */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <MonitorSmartphone className="w-5 h-5 text-slate-500 dark:text-slate-400 mt-0.5 shrink-0" aria-hidden="true" />
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Активные сессии
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Устройства и браузеры, с которых выполнен вход в ваш аккаунт.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void loadSessions()}
            disabled={sessionsLoading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50 self-start sm:self-auto"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${sessionsLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Обновить</span>
          </button>
        </div>

        <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          {sessionsLoading && sessions.length === 0 ? (
            <div className="p-4 text-sm text-slate-400 text-center">Загрузка сессий…</div>
          ) : sessions.length === 0 ? (
            <div className="p-4 text-sm text-slate-500 dark:text-slate-400 text-center">
              Активных сессий не найдено.
            </div>
          ) : (
            sessions.map((s) => (
              <div
                key={s.id}
                className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white dark:bg-slate-900"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                      {s.deviceLabel}
                    </p>
                    {s.isCurrent && (
                      <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-900 px-2 py-0.5 rounded">
                        Текущая
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                    {s.ipAddress ? `IP: ${s.ipAddress} · ` : ''}
                    Активность: {formatDateTime(s.lastUsedAt)}
                  </p>
                  <p className="text-[11px] text-slate-400 dark:text-slate-500 font-mono tabular-nums">
                    Вход: {formatDateTime(s.createdAt)} · Истекает: {formatDateTime(s.expiresAt)}
                  </p>
                </div>

                {!s.isCurrent && (
                  <button
                    type="button"
                    onClick={() => void handleRevokeSession(s)}
                    disabled={sessionBusyId === s.id}
                    className="inline-flex items-center justify-center px-3 py-1.5 rounded-lg text-xs font-medium text-red-700 dark:text-red-400 border border-red-200 dark:border-red-900/70 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer disabled:opacity-50 self-start sm:self-auto whitespace-nowrap"
                  >
                    {sessionBusyId === s.id ? 'Завершение…' : 'Завершить'}
                  </button>
                )}
              </div>
            ))
          )}
        </div>

        <div className="flex flex-wrap gap-2.5 pt-1">
          {otherSessionsCount > 0 && (
            <button
              type="button"
              onClick={() => void handleRevokeOtherSessions()}
              disabled={sessionBusyId === 'others'}
              className="px-4 py-2 rounded-lg text-xs font-medium border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
            >
              {sessionBusyId === 'others'
                ? 'Завершение…'
                : `Завершить все остальные (${otherSessionsCount})`}
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleRevokeAllSessions()}
            disabled={sessionBusyId === 'all'}
            className="px-4 py-2 rounded-lg text-xs font-medium border border-red-200 dark:border-red-900/70 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer disabled:opacity-50"
          >
            {sessionBusyId === 'all' ? 'Выход…' : 'Выйти со всех устройств'}
          </button>
        </div>
      </section>

      {/* Change Password */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
        <div className="flex items-start gap-2.5">
          <KeyRound className="w-5 h-5 text-slate-500 dark:text-slate-400 mt-0.5 shrink-0" aria-hidden="true" />
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Смена пароля
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Пароль должен содержать минимум 8 символов.
            </p>
          </div>
        </div>
        <form onSubmit={handleChangePassword} className="space-y-3 max-w-md">
          <input
            type="password"
            autoComplete="current-password"
            required
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            placeholder="Текущий пароль"
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100"
          />
          <input
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder="Новый пароль (минимум 8 символов)"
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100"
          />
          <input
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            value={confirmNewPassword}
            onChange={(e) => setConfirmNewPassword(e.target.value)}
            placeholder="Повторите новый пароль"
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100"
          />
          <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={revokeOthersOnPasswordChange}
              onChange={(e) => setRevokeOthersOnPasswordChange(e.target.checked)}
              className="rounded border-slate-300 dark:border-slate-600"
            />
            <span>Завершить остальные активные сессии после смены пароля</span>
          </label>
          <button
            type="submit"
            disabled={changingPassword || !currentPassword || !newPassword || !confirmNewPassword}
            className="px-4 py-2 rounded-lg text-sm font-medium bg-slate-900 text-white dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-500 disabled:opacity-50 cursor-pointer"
          >
            {changingPassword ? 'Сохранение…' : 'Обновить пароль'}
          </button>
        </form>
      </section>

      {/* Expandable Categories */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          Категории
        </h2>
        <form onSubmit={handleAddCategory} className="flex gap-2">
          <input
            type="text"
            value={newCategory}
            onChange={(e) => setNewCategory(e.target.value)}
            placeholder="Новая категория (например: Здоровье)"
            className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
          />
          <button
            type="submit"
            disabled={busy || newCategory.trim().length < 2}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium bg-slate-900 text-white dark:bg-blue-600 disabled:opacity-45 cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>Добавить</span>
          </button>
        </form>
        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {categories.map((cat) => (
            <div key={cat.id} className="py-2.5 flex items-center justify-between text-sm">
              <span className="text-slate-800 dark:text-slate-200">{cat.name}</span>
              {cat.isDefault ? (
                <span className="text-xs text-slate-400">Основная</span>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleDeleteCategory(cat)}
                  className="p-1.5 text-slate-400 hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
                  aria-label={`Удалить категорию ${cat.name}`}
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* Backup & Export / Import */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Резервное копирование
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Экспортируйте всю базу в JSON или восстановите данные из ранее сохранённого файла. Дубликаты пропускаются автоматически.
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => void handleExport()}
            disabled={busy}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer min-h-[44px]"
          >
            <Download className="w-4 h-4" aria-hidden="true" />
            <span>Экспорт в JSON</span>
          </button>

          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={busy}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer min-h-[44px]"
          >
            <Upload className="w-4 h-4" aria-hidden="true" />
            <span>Импорт из JSON</span>
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            onChange={(e) => void handleImportFile(e)}
            className="hidden"
          />
        </div>
        {importSummary && (
          <p className="text-xs text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-3 rounded-lg">
            {importSummary}
          </p>
        )}
      </section>

      {/* App Installation (PWA) */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Приложение на устройство
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Установите «Мой AI-секретарь» на телефон или компьютер — приложение будет открываться в отдельном окне без строки браузера.
          </p>
        </div>
        <PWAInstallButton
          variant="settings"
          onInstalled={() => onToast('Приложение установлено.', 'success')}
        />
      </section>

      {/* Account */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          {user.photoUrl && (
            <img
              src={user.photoUrl}
              alt={user.displayName || user.email}
              referrerPolicy="no-referrer"
              className="w-10 h-10 rounded-full object-cover shrink-0"
            />
          )}
          <div className="min-w-0">
            <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
              {user.displayName || 'Пользователь'}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
              {user.email} · {user.role === 'admin' ? 'Администратор' : 'Пользователь'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void onSignOut()}
          className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-sm font-medium text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
        >
          <LogOut className="w-4 h-4" aria-hidden="true" />
          <span>Выйти</span>
        </button>
      </section>
    </div>
  );
}
