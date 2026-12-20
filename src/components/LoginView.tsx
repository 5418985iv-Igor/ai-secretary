import { useState } from 'react';
import { AlertCircle, ArrowRight, BookOpenCheck, ShieldAlert } from 'lucide-react';
import type { AuthConfigStatus } from '../shared/types';
import { PWAInstallButton } from './PWAInstallButton';

interface LoginViewProps {
  onSignIn: () => Promise<void>;
  error: string | null;
  busy: boolean;
  config?: AuthConfigStatus | null;
}

export function LoginView({ onSignIn, error, busy, config }: LoginViewProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const googleMissing = config && !config.googleConfigured;
  const adminUnset = config && !config.initialAdminConfigured && !config.hasActiveAdmin;

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 grid lg:grid-cols-12 items-stretch">
      <div className="lg:col-span-6 flex flex-col justify-between p-8 sm:p-12 lg:p-16">
        <div>
          <span className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Мой AI-секретарь
          </span>
        </div>

        <div className="max-w-lg py-12 lg:py-0">
          <p className="text-sm text-slate-500 dark:text-slate-400 mb-4">
            Second Brain · Корпоративный доступ по Google OAuth
          </p>
          <h1 className="text-3xl sm:text-4xl lg:text-[42px] font-semibold leading-[1.15] tracking-tight text-slate-900 dark:text-slate-100 mb-6">
            Записывайте мысли обычным языком. Остальное организует секретарь.
          </h1>
          <p className="text-base leading-relaxed text-slate-600 dark:text-slate-300 mb-8 max-w-md">
            Голос или текст — без папок и сложных форм. Идеи, задачи, решения и проекты сохраняются в вашем личном пространстве PostgreSQL и доступны только вам.
          </p>

          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={onSignIn}
                disabled={busy || Boolean(googleMissing)}
                className="inline-flex items-center justify-center gap-3 px-6 py-3.5 text-sm font-medium text-white bg-slate-900 dark:bg-slate-100 dark:text-slate-900 rounded-lg hover:bg-slate-800 dark:hover:bg-slate-200 transition-colors disabled:opacity-60 cursor-pointer min-h-[44px]"
              >
                <span>{busy ? 'Выполняется вход…' : 'Войти через Google'}</span>
                {!busy && <ArrowRight className="w-4 h-4" aria-hidden="true" />}
              </button>
              <PWAInstallButton variant="login" />
            </div>

            <p className="text-xs text-slate-500 dark:text-slate-400">
              Вход разрешён только для Gmail-адресов, добавленных администратором в белый список.
            </p>

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/50 px-4 py-3 text-sm text-red-800 dark:text-red-300"
              >
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{error}</span>
              </div>
            )}

            {googleMissing && (
              <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/40 px-4 py-3 text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <p className="font-medium">Google OAuth не настроен на сервере.</p>
                  <p className="mt-1">
                    Укажите переменные окружения{' '}
                    <span className="font-mono">{config.missing.join(', ')}</span> и добавьте Redirect URI{' '}
                    <span className="font-mono break-all">{config.redirectUri}</span>.
                  </p>
                </div>
              </div>
            )}

            {adminUnset && !googleMissing && (
              <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/40 px-4 py-3 text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <p className="font-medium">Не задан первоначальный администратор.</p>
                  <p className="mt-1">
                    Укажите <span className="font-mono">INITIAL_ADMIN_EMAIL</span> в серверных переменных окружения и перезапустите приложение, чтобы назначить владельца системы.
                  </p>
                </div>
              </div>
            )}
          </div>

          <div className="mt-12 pt-8 border-t border-slate-200 dark:border-slate-800 grid grid-cols-3 gap-6 text-sm">
            <div>
              <p className="font-semibold text-slate-900 dark:text-slate-100">Без форм</p>
              <p className="text-slate-500 dark:text-slate-400 mt-1 text-xs leading-relaxed">
                Несколько мыслей одним сообщением или диктовкой
              </p>
            </div>
            <div>
              <p className="font-semibold text-slate-900 dark:text-slate-100">Только факты</p>
              <p className="text-slate-500 dark:text-slate-400 mt-1 text-xs leading-relaxed">
                Поиск со ссылками на ваши исходные записи
              </p>
            </div>
            <div>
              <p className="font-semibold text-slate-900 dark:text-slate-100">Ваши данные</p>
              <p className="text-slate-500 dark:text-slate-400 mt-1 text-xs leading-relaxed">
                Постоянная БД, экспорт и импорт JSON
              </p>
            </div>
          </div>
        </div>

        <p className="text-xs text-slate-400 dark:text-slate-500">
          Каждая запись хранит дату, время создания и при разрешении — геолокацию.
        </p>
      </div>

      <div className="hidden lg:block lg:col-span-6 relative bg-slate-200 dark:bg-slate-900 overflow-hidden">
        {!imgFailed ? (
          <img
            src="/src/assets/images/secretary_workspace_minimal_1797350834807.jpg"
            alt="Минималистичный рабочий стол с блокнотом и ручкой в утреннем свете"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="w-full h-full object-cover"
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center p-12 bg-gradient-to-br from-slate-100 to-slate-200 dark:from-slate-900 dark:to-slate-950 text-slate-500">
            <BookOpenCheck className="w-12 h-12 mb-4 opacity-50" aria-hidden="true" />
            <p className="text-sm font-medium">Мой AI-секретарь</p>
          </div>
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-slate-950/60 via-slate-950/10 to-transparent flex items-end p-12">
          <div className="max-w-md text-white">
            <p className="text-lg font-medium leading-snug">
              «Есть идея сделать Telegram-бота для контроля остатков. Не забыть в пятницу позвонить поставщику.»
            </p>
            <p className="text-xs text-white/80 mt-3">
              Автоматически разделяется на идею и задачу с точным сроком.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
