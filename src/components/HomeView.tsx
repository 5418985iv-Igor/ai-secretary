import { useCallback, useState } from 'react';
import { MapPin } from 'lucide-react';
import { api } from '../lib/api';
import { ThoughtCapture } from './ThoughtCapture';
import {
  formatDateRu,
  formatDateTimeRu,
  formatFullDateTodayRu,
  getGreetingRu,
  isTaskActive,
  isTaskOverdue,
  type GeoSnapshot,
} from '../lib/utils';
import {
  NOTE_TYPE_LABELS,
  TASK_PRIORITY_LABELS,
  type CategoryRecord,
  type NoteRecord,
  type ProjectRecord,
  type TaskRecord,
  type UserProfile,
} from '../shared/types';

interface HomeViewProps {
  user: UserProfile;
  categories: CategoryRecord[];
  notes: NoteRecord[];
  tasks: TaskRecord[];
  projects: ProjectRecord[];
  onRefresh: () => Promise<void>;
  onNavigate: (tab: string) => void;
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

export function HomeView({
  user,
  categories,
  notes,
  tasks,
  projects,
  onRefresh,
  onNavigate,
  onToast,
}: HomeViewProps) {
  const [geoInfo, setGeoInfo] = useState<{ snap: GeoSnapshot | null; enabled: boolean }>({
    snap: null,
    enabled: user.settings.autoGeolocation,
  });

  const handleGeoChange = useCallback((snap: GeoSnapshot | null, enabled: boolean) => {
    setGeoInfo({ snap, enabled });
  }, []);

  const activeTasks = tasks.filter((t) => isTaskActive(t.status));
  const overdueTasks = activeTasks.filter((t) => isTaskOverdue(t.dueDate, t.status));
  const activeProjects = projects.filter((p) => p.status === 'active');

  const upcomingTasks = [...activeTasks]
    .sort((a, b) => {
      if (a.dueDate && b.dueDate) return a.dueDate.localeCompare(b.dueDate);
      if (a.dueDate) return -1;
      if (b.dueDate) return 1;
      return b.createdAt.localeCompare(a.createdAt);
    })
    .slice(0, 5);

  const activeNotes = notes.filter((n) => !n.isArchived);
  const recentNotes = activeNotes.slice(0, 5);

  const handleToggleTaskDone = async (task: TaskRecord) => {
    try {
      const nextStatus = task.status === 'done' ? 'new' : 'done';
      await api.updateTask(task.id, { status: nextStatus });
      await onRefresh();
      onToast(nextStatus === 'done' ? 'Задача выполнена.' : 'Задача возвращена в работу.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Ошибка обновления задачи.', 'error');
    }
  };

  const projectNameById = (id: number | null) =>
    id ? projects.find((p) => p.id === id)?.name ?? null : null;

  return (
    <div className="space-y-8">
      {/* Greeting & Date */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            {getGreetingRu(user.displayName)}
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1 capitalize">
            {formatFullDateTodayRu()}
          </p>
        </div>
        {geoInfo.snap && geoInfo.enabled && (
          <div className="inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            <MapPin className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{geoInfo.snap.locationLabel}</span>
          </div>
        )}
      </div>

      {/* Primary Capture Area + Result Panel */}
      <ThoughtCapture
        user={user}
        categories={categories}
        projects={projects}
        showProjectSelector
        showExamples={activeNotes.length < 3}
        variant="home"
        onGeoChange={handleGeoChange}
        onRefresh={onRefresh}
        onToast={onToast}
      />

      {/* Key Metrics Row */}
      <section className="grid grid-cols-2 lg:grid-cols-4 border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 divide-x divide-y lg:divide-y-0 divide-slate-200 dark:divide-slate-800 overflow-hidden">
        <button
          type="button"
          onClick={() => onNavigate('tasks')}
          className="p-5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors cursor-pointer"
        >
          <p className="text-xs text-slate-500 dark:text-slate-400">Активных задач</p>
          <p className="text-2xl font-semibold text-slate-900 dark:text-slate-100 mt-1 font-mono tabular-nums">
            {activeTasks.length}
          </p>
        </button>
        <button
          type="button"
          onClick={() => onNavigate('tasks')}
          className="p-5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors cursor-pointer"
        >
          <p className="text-xs text-slate-500 dark:text-slate-400">Просрочено</p>
          <p
            className={`text-2xl font-semibold mt-1 font-mono tabular-nums ${
              overdueTasks.length > 0 ? 'text-red-600 dark:text-red-400' : 'text-slate-900 dark:text-slate-100'
            }`}
          >
            {overdueTasks.length}
          </p>
        </button>
        <button
          type="button"
          onClick={() => onNavigate('notes')}
          className="p-5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors cursor-pointer"
        >
          <p className="text-xs text-slate-500 dark:text-slate-400">Всего записей</p>
          <p className="text-2xl font-semibold text-slate-900 dark:text-slate-100 mt-1 font-mono tabular-nums">
            {activeNotes.length}
          </p>
        </button>
        <button
          type="button"
          onClick={() => onNavigate('projects')}
          className="p-5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors cursor-pointer"
        >
          <p className="text-xs text-slate-500 dark:text-slate-400">Проектов в работе</p>
          <p className="text-2xl font-semibold text-slate-900 dark:text-slate-100 mt-1 font-mono tabular-nums">
            {activeProjects.length}
          </p>
        </button>
      </section>

      {/* Two-Column Overview */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* Recent Notes */}
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 sm:p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Последние записи
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('notes')}
              className="text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 cursor-pointer"
            >
              Все записи
            </button>
          </div>
          {recentNotes.length === 0 ? (
            <p className="text-sm text-slate-500 dark:text-slate-400 py-6">
              Записей пока нет. Напишите или продиктуйте первую мысль выше — секретарь всё разберёт.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {recentNotes.map((note) => (
                <div key={note.id} className="py-3 first:pt-0 last:pb-0">
                  <p className="text-sm text-slate-900 dark:text-slate-100 font-medium leading-snug">
                    {note.processedSummary}
                  </p>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
                    <span>{NOTE_TYPE_LABELS[note.type]}</span>
                    <span aria-hidden="true">·</span>
                    <span>{note.category}</span>
                    {projectNameById(note.projectId) && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-medium text-blue-700 dark:text-blue-400">
                          Проект: {projectNameById(note.projectId)}
                        </span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{formatDateTimeRu(note.createdAt)}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Upcoming Tasks */}
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 sm:p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Ближайшие задачи
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('tasks')}
              className="text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 cursor-pointer"
            >
              Все задачи
            </button>
          </div>
          {upcomingTasks.length === 0 ? (
            <p className="text-sm text-slate-500 dark:text-slate-400 py-6">
              Активных задач нет. Когда в ваших мыслях появится конкретное действие, секретарь предложит создать задачу.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {upcomingTasks.map((task) => {
                const overdue = isTaskOverdue(task.dueDate, task.status);
                return (
                  <div key={task.id} className="py-3 first:pt-0 last:pb-0 flex items-start gap-3">
                    <button
                      type="button"
                      onClick={() => void handleToggleTaskDone(task)}
                      aria-label={`Отметить выполненной: ${task.title}`}
                      className="mt-0.5 w-5 h-5 rounded border border-slate-300 dark:border-slate-600 hover:border-slate-900 dark:hover:border-slate-300 flex items-center justify-center shrink-0 cursor-pointer"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-slate-900 dark:text-slate-100 leading-snug">
                        {task.title}
                      </p>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
                        {task.dueDate && (
                          <>
                            <span
                              className={`font-mono tabular-nums ${
                                overdue ? 'text-red-600 dark:text-red-400 font-medium' : ''
                              }`}
                            >
                              {overdue ? `Просрочено: ${formatDateRu(task.dueDate)}` : formatDateRu(task.dueDate)}
                            </span>
                            <span aria-hidden="true">·</span>
                          </>
                        )}
                        <span>{TASK_PRIORITY_LABELS[task.priority]}</span>
                        <span aria-hidden="true">·</span>
                        <span>{task.category}</span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
