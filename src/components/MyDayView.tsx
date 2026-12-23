import { useState } from 'react';
import { Calendar, Check, FileText, Loader2 } from 'lucide-react';
import { api } from '../lib/api';
import { AIErrorNotice, extractAIError, type AIErrorState } from './AIErrorNotice';
import {
  addDaysIso,
  formatDateRu,
  formatDateTimeRu,
  formatFullDateTodayRu,
  getTodayIso,
  isTaskActive,
  isTaskOverdue,
} from '../lib/utils';
import {
  NOTE_TYPE_LABELS,
  TASK_PRIORITY_LABELS,
  type DailyReviewRecord,
  type NoteRecord,
  type TaskRecord,
} from '../shared/types';

interface MyDayViewProps {
  notes: NoteRecord[];
  tasks: TaskRecord[];
  dailyReviews: DailyReviewRecord[];
  onRefresh: () => Promise<void>;
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

export function MyDayView({
  notes,
  tasks,
  dailyReviews,
  onRefresh,
  onToast,
}: MyDayViewProps) {
  const [generating, setGenerating] = useState(false);
  const [reviewError, setReviewError] = useState<AIErrorState | null>(null);
  const [activeReview, setActiveReview] = useState<DailyReviewRecord | null>(
    dailyReviews[0] ?? null,
  );

  const today = getTodayIso();
  const weekEnd = addDaysIso(today, 7);

  const activeTasks = tasks.filter((t) => isTaskActive(t.status));
  const overdueTasks = activeTasks.filter((t) => isTaskOverdue(t.dueDate, t.status));
  const todayTasks = activeTasks.filter((t) => t.dueDate === today);
  const upcomingTasks = activeTasks.filter(
    (t) => t.dueDate && t.dueDate > today && t.dueDate <= weekEnd,
  );
  const undatedTasks = activeTasks.filter((t) => !t.dueDate).slice(0, 8);
  const activeNotes = notes.filter((n) => !n.isArchived);
  const reminders = activeNotes.filter((n) => n.type === 'reminder').slice(0, 6);
  const latestNotes = activeNotes.slice(0, 6);

  const handleGenerateReview = async () => {
    setGenerating(true);
    setReviewError(null);
    try {
      const res = await api.generateDailyReview();
      setActiveReview(res.review);
      await onRefresh();
      onToast('Итоги дня сформированы и сохранены.', 'success');
    } catch (err) {
      const parsed = extractAIError(err, 'Не удалось подвести итоги дня.');
      setReviewError(parsed);
      onToast(parsed.message, 'error');
    } finally {
      setGenerating(false);
    }
  };

  const handleToggleDone = async (task: TaskRecord) => {
    try {
      await api.updateTask(task.id, { status: task.status === 'done' ? 'new' : 'done' });
      await onRefresh();
      onToast(task.status === 'done' ? 'Задача возвращена.' : 'Задача выполнена.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Ошибка обновления.', 'error');
    }
  };

  const handleReschedule = async (taskId: number, suggestedDate?: string) => {
    const next = suggestedDate && /^\d{4}-\d{2}-\d{2}$/.test(suggestedDate)
      ? suggestedDate
      : addDaysIso(today, 1);
    try {
      await api.updateTask(taskId, { dueDate: next });
      await onRefresh();
      onToast(`Задача перенесена на ${formatDateRu(next)}.`, 'info');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Не удалось перенести задачу.', 'error');
    }
  };

  const renderTaskRows = (list: TaskRecord[], emptyText: string, highlightOverdue = false) => {
    if (list.length === 0) {
      return <p className="text-sm text-slate-500 dark:text-slate-400 py-3">{emptyText}</p>;
    }
    return (
      <div className="divide-y divide-slate-100 dark:divide-slate-800">
        {list.map((t) => (
          <div key={t.id} className="py-3 flex items-start gap-3">
            <button
              type="button"
              onClick={() => void handleToggleDone(t)}
              aria-label={`Выполнить: ${t.title}`}
              className="mt-0.5 w-5 h-5 rounded border border-slate-300 dark:border-slate-600 hover:border-slate-900 dark:hover:border-slate-300 shrink-0 cursor-pointer flex items-center justify-center"
            >
              {t.status === 'done' && <Check className="w-3.5 h-3.5" />}
            </button>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-slate-900 dark:text-slate-100">{t.title}</p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {TASK_PRIORITY_LABELS[t.priority]}
                {t.dueDate && (
                  <>
                    {' · '}
                    <span className={`font-mono tabular-nums ${highlightOverdue ? 'text-red-600 dark:text-red-400 font-medium' : ''}`}>
                      {formatDateRu(t.dueDate)}
                    </span>
                  </>
                )}
              </p>
            </div>
            {highlightOverdue && (
              <button
                type="button"
                onClick={() => void handleReschedule(t.id, addDaysIso(today, 1))}
                className="text-xs px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
              >
                На завтра
              </button>
            )}
          </div>
        ))}
      </div>
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Мой день
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1 capitalize">
            {formatFullDateTodayRu()}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleGenerateReview()}
          disabled={generating}
          className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg text-sm font-medium bg-slate-900 text-white dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-700 disabled:opacity-55 cursor-pointer min-h-[44px] whitespace-nowrap self-start sm:self-auto"
        >
          {generating ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              <span>Формирую отчёт…</span>
            </>
          ) : (
            <>
              <FileText className="w-4 h-4" aria-hidden="true" />
              <span>Подвести итоги дня</span>
            </>
          )}
        </button>
      </div>

      {reviewError && <AIErrorNotice error={reviewError} />}

      {/* Daily Summary Report */}
      {activeReview && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-slate-100 dark:border-slate-800">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Итоги дня · {formatDateRu(activeReview.reviewDate)}
              </h2>
              <p className="text-xs text-slate-400 font-mono tabular-nums mt-0.5">
                Сформировано {formatDateTimeRu(activeReview.createdAt)}
              </p>
            </div>
            {dailyReviews.length > 1 && (
              <select
                value={activeReview.id}
                onChange={(e) => {
                  const found = dailyReviews.find((r) => r.id === Number(e.target.value));
                  if (found) setActiveReview(found);
                }}
                className="px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              >
                {dailyReviews.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.reviewDate} ({formatDateTimeRu(r.createdAt)})
                  </option>
                ))}
              </select>
            )}
          </div>

          <p className="text-sm text-slate-800 dark:text-slate-200 leading-relaxed">
            {activeReview.summaryJson.narrative}
          </p>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-2">
            <div>
              <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-2">
                Что сделано
              </h3>
              {activeReview.summaryJson.done.length === 0 ? (
                <p className="text-xs text-slate-400">Завершённых задач за сегодня не отмечено.</p>
              ) : (
                <ul className="space-y-1.5 text-sm text-slate-700 dark:text-slate-300 list-disc pl-4">
                  {activeReview.summaryJson.done.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              )}
            </div>

            <div>
              <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-2">
                Что осталось
              </h3>
              {activeReview.summaryJson.remaining.length === 0 ? (
                <p className="text-xs text-slate-400">Все запланированные дела закрыты.</p>
              ) : (
                <ul className="space-y-1.5 text-sm text-slate-700 dark:text-slate-300 list-disc pl-4">
                  {activeReview.summaryJson.remaining.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              )}
            </div>

            <div>
              <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-2">
                Принятые решения
              </h3>
              {activeReview.summaryJson.decisions.length === 0 ? (
                <p className="text-xs text-slate-400">Новых решений сегодня не зафиксировано.</p>
              ) : (
                <ul className="space-y-1.5 text-sm text-slate-700 dark:text-slate-300 list-disc pl-4">
                  {activeReview.summaryJson.decisions.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              )}
            </div>

            <div>
              <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-2">
                На что обратить внимание завтра
              </h3>
              {activeReview.summaryJson.tomorrowFocus.length === 0 ? (
                <p className="text-xs text-slate-400">Нет отдельных рекомендаций.</p>
              ) : (
                <ul className="space-y-1.5 text-sm text-slate-700 dark:text-slate-300 list-disc pl-4">
                  {activeReview.summaryJson.tomorrowFocus.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {activeReview.summaryJson.rescheduleSuggestions.length > 0 && (
            <div className="pt-4 border-t border-slate-100 dark:border-slate-800">
              <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-3">
                Рекомендуется перенести
              </h3>
              <div className="space-y-2">
                {activeReview.summaryJson.rescheduleSuggestions.map((s, i) => (
                  <div
                    key={i}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm bg-slate-50 dark:bg-slate-950 rounded-lg px-4 py-3 border border-slate-200 dark:border-slate-800"
                  >
                    <div>
                      <p className="font-medium text-slate-900 dark:text-slate-100">{s.title}</p>
                      <p className="text-xs text-slate-500 mt-0.5">{s.reason}</p>
                    </div>
                    {s.taskId && (
                      <button
                        type="button"
                        onClick={() => void handleReschedule(s.taskId!, s.suggestedDate)}
                        className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-md border border-slate-300 dark:border-slate-700 hover:bg-white dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap shrink-0"
                      >
                        <Calendar className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>
                          Перенести {s.suggestedDate ? `на ${formatDateRu(s.suggestedDate)}` : 'на завтра'}
                        </span>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Daily Overview Grids */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 sm:p-6">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 mb-3">
            Просроченные задачи ({overdueTasks.length})
          </h2>
          {renderTaskRows(overdueTasks, 'Просроченных задач нет.', true)}
        </section>

        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 sm:p-6">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 mb-3">
            Задачи на сегодня ({todayTasks.length})
          </h2>
          {renderTaskRows(todayTasks, 'На сегодня задач со сроком нет.')}
        </section>

        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 sm:p-6">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 mb-3">
            Ближайшие сроки (7 дней)
          </h2>
          {renderTaskRows(upcomingTasks, 'На ближайшую неделю задач со сроком нет.')}
        </section>

        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 sm:p-6">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 mb-3">
            Важные напоминания
          </h2>
          {reminders.length === 0 ? (
            <p className="text-sm text-slate-500 dark:text-slate-400 py-3">
              Напоминаний пока нет.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {reminders.map((r) => (
                <div key={r.id} className="py-3">
                  <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                    {r.processedSummary}
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                    {formatDateTimeRu(r.createdAt)}
                  </p>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 sm:p-6">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 mb-3">
            Незавершённые дела без срока
          </h2>
          {renderTaskRows(undatedTasks, 'Нет незавершённых задач без срока.')}
        </section>

        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 sm:p-6">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 mb-3">
            Последние записанные мысли
          </h2>
          {latestNotes.length === 0 ? (
            <p className="text-sm text-slate-500 dark:text-slate-400 py-3">Записей пока нет.</p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {latestNotes.map((n) => (
                <div key={n.id} className="py-3">
                  <p className="text-sm text-slate-900 dark:text-slate-100">{n.processedSummary}</p>
                  <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                    {NOTE_TYPE_LABELS[n.type]} · {n.category} · {formatDateTimeRu(n.createdAt)}
                  </p>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
