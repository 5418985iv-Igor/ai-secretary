import { useRef, useState } from 'react';
import { Download, LogOut, Moon, Plus, Sun, Trash2, Upload } from 'lucide-react';
import { api } from '../lib/api';
import { PWAInstallButton } from './PWAInstallButton';
import type { CategoryRecord, UserProfile } from '../shared/types';

interface SettingsViewProps {
  user: UserProfile;
  categories: CategoryRecord[];
  theme: 'light' | 'dark';
  onThemeChange: (next: 'light' | 'dark') => Promise<void>;
  onRefresh: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

export function SettingsView({
  user,
  categories,
  theme,
  onThemeChange,
  onRefresh,
  onSignOut,
  onToast,
}: SettingsViewProps) {
  const [newCategory, setNewCategory] = useState('');
  const [busy, setBusy] = useState(false);
  const [importSummary, setImportSummary] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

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

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          Настройки
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
          Категории, геолокация, оформление, резервное копирование и аккаунт.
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
