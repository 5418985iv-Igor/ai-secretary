import { useState } from 'react';
import { CheckCircle2, Download, Share, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../lib/usePWAInstall';

interface PWAInstallButtonProps {
  variant?: 'sidebar' | 'login' | 'settings';
  onInstalled?: () => void;
}

export function PWAInstallButton({ variant = 'sidebar', onInstalled }: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  const handleInstallClick = async () => {
    const ok = await install();
    if (ok) onInstalled?.();
  };

  const renderGuideModal = () =>
    showGuide ? (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-install-guide-title"
          className="w-full max-w-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 shadow-xl space-y-4"
        >
          <div className="flex items-start justify-between gap-3">
            <h3
              id="pwa-install-guide-title"
              className="text-base font-semibold text-slate-900 dark:text-slate-100"
            >
              {isIOS ? 'Установка на iPhone / iPad' : 'Установка в Chrome на Android'}
            </h3>
            <button
              type="button"
              onClick={() => setShowGuide(false)}
              aria-label="Закрыть"
              className="p-1 -mr-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          {isIOS ? (
            <ol className="space-y-2 text-sm text-slate-600 dark:text-slate-300 list-decimal list-inside">
              <li>
                Откройте сайт в <strong>Safari</strong> и нажмите кнопку{' '}
                <strong className="inline-flex items-center gap-1">
                  «Поделиться» <Share className="w-3.5 h-3.5" aria-hidden="true" />
                </strong>
                .
              </li>
              <li>
                Прокрутите вниз и выберите <strong>«На экран „Домой“»</strong>.
              </li>
              <li>Нажмите <strong>«Добавить»</strong> в правом верхнем углу.</li>
            </ol>
          ) : (
            <ol className="space-y-2 text-sm text-slate-600 dark:text-slate-300 list-decimal list-inside">
              <li>Откройте приложение в браузере <strong>Google Chrome</strong>.</li>
              <li>Нажмите меню <strong>⋮</strong> (три точки) в правом верхнем углу.</li>
              <li>
                Выберите <strong>«Установить приложение»</strong> или{' '}
                <strong>«Добавить на главный экран»</strong>.
              </li>
            </ol>
          )}
          <button
            type="button"
            onClick={() => setShowGuide(false)}
            className="w-full rounded-lg bg-slate-900 text-white dark:bg-blue-600 py-2.5 text-sm font-medium cursor-pointer"
          >
            Понятно
          </button>
        </div>
      </div>
    ) : null;

  if (variant === 'settings') {
    if (isInstalled) {
      return (
        <div className="flex items-center gap-2.5 text-sm text-emerald-700 dark:text-emerald-400">
          <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>Приложение уже установлено и запущено в отдельном окне.</span>
        </div>
      );
    }

    if (isInstallable) {
      return (
        <button
          type="button"
          onClick={() => void handleInstallClick()}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium bg-slate-900 text-white dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-500 transition-colors cursor-pointer min-h-[44px]"
        >
          <Download className="w-4 h-4" aria-hidden="true" />
          <span>Установить приложение</span>
        </button>
      );
    }

    return (
      <>
        <button
          type="button"
          onClick={() => setShowGuide(true)}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer min-h-[44px]"
        >
          <Smartphone className="w-4 h-4" aria-hidden="true" />
          <span>{isIOS ? 'Как установить на iOS' : 'Как установить на телефон'}</span>
        </button>
        {renderGuideModal()}
      </>
    );
  }

  // Hide sidebar and login prompts when already installed
  if (isInstalled) return null;

  if (!isInstallable && !isIOS) return null;

  if (variant === 'login') {
    return (
      <>
        <button
          type="button"
          onClick={() => (isInstallable ? void handleInstallClick() : setShowGuide(true))}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer min-h-[44px]"
        >
          <Download className="w-4 h-4" aria-hidden="true" />
          <span>Установить приложение</span>
        </button>
        {renderGuideModal()}
      </>
    );
  }

  // Sidebar / mobile drawer variant
  return (
    <>
      <button
        type="button"
        onClick={() => (isInstallable ? void handleInstallClick() : setShowGuide(true))}
        className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-blue-700 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/40 hover:bg-blue-100 dark:hover:bg-blue-950/70 transition-colors cursor-pointer whitespace-nowrap"
      >
        <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
        <span className="truncate">Установить приложение</span>
      </button>
      {renderGuideModal()}
    </>
  );
}
