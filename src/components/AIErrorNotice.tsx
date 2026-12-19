import { useState } from 'react';
import { AlertCircle, ChevronDown, ChevronUp } from 'lucide-react';
import type { AIErrorDetails } from '../shared/types';

export interface AIErrorState {
  message: string;
  code?: string;
  details?: AIErrorDetails;
}

export function extractAIError(err: unknown, fallback: string): AIErrorState {
  if (err && typeof err === 'object') {
    const rec = err as { message?: unknown; code?: unknown; details?: unknown };
    return {
      message: typeof rec.message === 'string' && rec.message.trim() ? rec.message : fallback,
      code: typeof rec.code === 'string' ? rec.code : undefined,
      details:
        rec.details && typeof rec.details === 'object'
          ? (rec.details as AIErrorDetails)
          : undefined,
    };
  }
  return { message: fallback };
}

interface AIErrorNoticeProps {
  error: AIErrorState;
  className?: string;
}

export function AIErrorNotice({ error, className = '' }: AIErrorNoticeProps) {
  const [expanded, setExpanded] = useState(false);
  const d = error.details;
  const hasTechDetails = Boolean(
    error.code ||
      d?.upstreamStatus ||
      d?.upstreamCode ||
      d?.upstreamType ||
      d?.networkCode ||
      d?.requestId ||
      d?.rawMessage,
  );

  return (
    <div
      role="alert"
      className={`rounded-lg border border-red-200 bg-red-50/80 dark:border-red-900/60 dark:bg-red-950/35 px-3.5 py-3 text-sm text-red-800 dark:text-red-200 ${className}`}
    >
      <div className="flex items-start gap-2.5">
        <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-1">
          {d?.category && (
            <p className="text-xs font-semibold uppercase tracking-wide text-red-700 dark:text-red-300">
              {d.category}
            </p>
          )}
          <p className="font-medium text-red-900 dark:text-red-100">{error.message}</p>
          {d?.hint && (
            <p className="text-xs leading-relaxed text-red-800/90 dark:text-red-200/90">
              {d.hint}
            </p>
          )}

          {hasTechDetails && (
            <div className="pt-1">
              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                className="inline-flex items-center gap-1 text-xs font-medium text-red-700 hover:text-red-900 dark:text-red-300 dark:hover:text-red-100 cursor-pointer"
              >
                {expanded ? (
                  <>
                    <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                    Скрыть технические детали
                  </>
                ) : (
                  <>
                    <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                    Технические детали
                  </>
                )}
              </button>

              {expanded && (
                <dl className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 rounded-md border border-red-200/80 dark:border-red-900/50 bg-white/70 dark:bg-slate-950/50 p-2.5 text-xs font-mono text-slate-700 dark:text-slate-300">
                  {d?.provider && (
                    <div>
                      <dt className="inline text-slate-500 dark:text-slate-400">Провайдер: </dt>
                      <dd className="inline break-all">{d.provider}</dd>
                    </div>
                  )}
                  {d?.model && (
                    <div>
                      <dt className="inline text-slate-500 dark:text-slate-400">Модель: </dt>
                      <dd className="inline break-all">{d.model}</dd>
                    </div>
                  )}
                  {d?.upstreamStatus !== undefined && (
                    <div>
                      <dt className="inline text-slate-500 dark:text-slate-400">HTTP: </dt>
                      <dd className="inline">{d.upstreamStatus}</dd>
                    </div>
                  )}
                  {(error.code || d?.upstreamCode) && (
                    <div>
                      <dt className="inline text-slate-500 dark:text-slate-400">Код: </dt>
                      <dd className="inline break-all">
                        {[d?.upstreamCode, error.code].filter(Boolean).join(' / ')}
                      </dd>
                    </div>
                  )}
                  {d?.upstreamType && (
                    <div>
                      <dt className="inline text-slate-500 dark:text-slate-400">Тип: </dt>
                      <dd className="inline break-all">{d.upstreamType}</dd>
                    </div>
                  )}
                  {d?.networkCode && (
                    <div>
                      <dt className="inline text-slate-500 dark:text-slate-400">Сетевой код: </dt>
                      <dd className="inline break-all">{d.networkCode}</dd>
                    </div>
                  )}
                  {d?.requestId && (
                    <div className="sm:col-span-2">
                      <dt className="inline text-slate-500 dark:text-slate-400">Request ID: </dt>
                      <dd className="inline break-all">{d.requestId}</dd>
                    </div>
                  )}
                  {d?.rawMessage && (
                    <div className="sm:col-span-2">
                      <dt className="inline text-slate-500 dark:text-slate-400">Ответ провайдера: </dt>
                      <dd className="inline break-words">{d.rawMessage}</dd>
                    </div>
                  )}
                </dl>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
