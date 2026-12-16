import { useMemo, useState } from 'react';
import { Calendar, Check, Edit3, Plus, Trash2, X } from 'lucide-react';
import { api } from '../lib/api';
import { addDaysIso, formatDateRu, getTodayIso, isTaskActive, isTaskOverdue } from '../lib/utils';
import {
  TASK_PRIORITY_LABELS,
  TASK_STATUS_LABELS,
  type CategoryRecord,
  type NoteRecord,
  type ProjectRecord,
  type TaskPriority,
  type TaskRecord,
  type TaskStatus,
} from '../shared/types';

interface TasksViewProps {
  tasks: TaskRecord[];
  categories: CategoryRecord[];
  projects: ProjectRecord[];
  notes: NoteRecord[];
  onRefresh: () => Promise<void>;
  onOpenNote: (noteId: number) => void;
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

type TaskFilter = 'active' | 'today' | 'week' | 'overdue' | 'done' | 'all';

export function TasksView({
  tasks,
  categories,
  projects,
  notes,
  onRefresh,
  onOpenNote,
  onToast,
}: TasksViewProps) {
  const [filter, setFilter] = useState<TaskFilter>('active');
  const [projectFilter, setProjectFilter] = useState<string>('all');
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<TaskRecord | null>(null);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('normal');
  const [status, setStatus] = useState<TaskStatus>('new');
  const [dueDate, setDueDate] = useState('');
  const [category, setCategory] = useState('Задачи');
  const [projectId, setProjectId] = useState('');
  const [busy, setBusy] = useState(false);

  const today = getTodayIso();
  const weekEnd = addDaysIso(today, 7);

  const counts = useMemo(() => {
    const active = tasks.filter((t) => isTaskActive(t.status));
    return {
      active: active.length,
      today: active.filter((t) => t.dueDate === today).length,
      week: active.filter((t) => t.dueDate && t.dueDate >= today && t.dueDate <= weekEnd).length,
      overdue: active.filter((t) => isTaskOverdue(t.dueDate, t.status)).length,
      done: tasks.filter((t) => t.status === 'done').length,
      all: tasks.length,
    };
  }, [tasks, today, weekEnd]);

  const filtered = useMemo(() => {
    return tasks
      .filter((t) => {
        if (projectFilter !== 'all') {
          if (projectFilter === 'none' && t.projectId !== null) return false;
          if (projectFilter !== 'none' && String(t.projectId) !== projectFilter) return false;
        }
        switch (filter) {
          case 'active':
            return isTaskActive(t.status);
          case 'today':
            return isTaskActive(t.status) && t.dueDate === today;
          case 'week':
            return isTaskActive(t.status) && Boolean(t.dueDate && t.dueDate >= today && t.dueDate <= weekEnd);
          case 'overdue':
            return isTaskOverdue(t.dueDate, t.status);
          case 'done':
            return t.status === 'done';
          default:
            return true;
        }
      })
      .sort((a, b) => {
        const prioOrder: Record<TaskPriority, number> = { critical: 0, high: 1, normal: 2, low: 3 };
        if (a.dueDate && b.dueDate && a.dueDate !== b.dueDate) return a.dueDate.localeCompare(b.dueDate);
        if (a.dueDate && !b.dueDate) return -1;
        if (!a.dueDate && b.dueDate) return 1;
        return prioOrder[a.priority] - prioOrder[b.priority];
      });
  }, [tasks, filter, projectFilter, today, weekEnd]);

  const openCreateForm = () => {
    setEditing(null);
    setTitle('');
    setDescription('');
    setPriority('normal');
    setStatus('new');
    setDueDate('');
    setCategory(categories.some((c) => c.name === 'Задачи') ? 'Задачи' : categories[0]?.name || 'Работа');
    setProjectId('');
    setShowCreate(true);
  };

  const openEditForm = (task: TaskRecord) => {
    setEditing(task);
    setTitle(task.title);
    setDescription(task.description);
    setPriority(task.priority);
    setStatus(task.status);
    setDueDate(task.dueDate ?? '');
    setCategory(task.category);
    setProjectId(task.projectId ? String(task.projectId) : '');
    setShowCreate(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    try {
      if (editing) {
        await api.updateTask(editing.id, {
          title: title.trim(),
          description: description.trim(),
          priority,
          status,
          dueDate: dueDate || null,
          category,
          projectId: projectId ? Number(projectId) : null,
        });
        onToast('Задача обновлена.', 'success');
      } else {
        await api.createTask({
          title: title.trim(),
          description: description.trim(),
          priority,
          status,
          dueDate: dueDate || null,
          category,
          projectId: projectId ? Number(projectId) : null,
        });
        onToast('Задача создана.', 'success');
      }
      setShowCreate(false);
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Ошибка сохранения задачи.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleDone = async (task: TaskRecord) => {
    try {
      const next: TaskStatus = task.status === 'done' ? 'new' : 'done';
      await api.updateTask(task.id, { status: next });
      await onRefresh();
      onToast(next === 'done' ? 'Задача выполнена.' : 'Задача открыта снова.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Ошибка обновления статуса.', 'error');
    }
  };

  const handlePostpone = async (task: TaskRecord, days: number) => {
    try {
      const base = task.dueDate && task.dueDate >= today ? task.dueDate : today;
      const nextDate = addDaysIso(base, days);
      await api.updateTask(task.id, { dueDate: nextDate });
      await onRefresh();
      onToast(`Срок перенесён на ${formatDateRu(nextDate)}.`, 'info');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Не удалось перенести срок.', 'error');
    }
  };

  const handleDelete = async (id: number) => {
    try {
      await api.deleteTask(id);
      await onRefresh();
      onToast('Задача удалена.', 'info');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Не удалось удалить задачу.', 'error');
    }
  };

  const tabs: { id: TaskFilter; label: string; count: number }[] = [
    { id: 'active', label: 'Активные', count: counts.active },
    { id: 'today', label: 'Сегодня', count: counts.today },
    { id: 'week', label: 'Неделя', count: counts.week },
    { id: 'overdue', label: 'Просроченные', count: counts.overdue },
    { id: 'done', label: 'Выполненные', count: counts.done },
    { id: 'all', label: 'Все', count: counts.all },
  ];

  const priorityTone: Record<TaskPriority, string> = {
    critical: 'text-red-700 dark:text-red-400 font-semibold',
    high: 'text-amber-700 dark:text-amber-400 font-medium',
    normal: 'text-slate-500 dark:text-slate-400',
    low: 'text-slate-400 dark:text-slate-500',
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Задачи
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Сроки задаются только явно — AI никогда не придумывает дедлайны.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreateForm}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium bg-slate-900 text-white dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-700 transition-colors cursor-pointer min-h-[44px] whitespace-nowrap self-start sm:self-auto"
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
          <span>Новая задача</span>
        </button>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-800">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                filter === tab.id
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {tab.label}{' '}
              <span className="font-mono tabular-nums opacity-70">{tab.count}</span>
            </button>
          ))}
        </div>

        <select
          value={projectFilter}
          onChange={(e) => setProjectFilter(e.target.value)}
          className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
        >
          <option value="all">Все проекты</option>
          <option value="none">Без проекта</option>
          {projects.map((p) => (
            <option key={p.id} value={String(p.id)}>
              {p.name}
            </option>
          ))}
        </select>
      </div>

      {/* Task List */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-100 dark:divide-slate-800">
        {filtered.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
            В этом разделе пока нет задач.
          </div>
        ) : (
          filtered.map((task) => {
            const overdue = isTaskOverdue(task.dueDate, task.status);
            const proj = task.projectId ? projects.find((p) => p.id === task.projectId) : null;
            const sourceNote = task.sourceNoteId ? notes.find((n) => n.id === task.sourceNoteId) : null;
            const isDone = task.status === 'done';

            return (
              <div key={task.id} className="p-4 sm:p-5 flex items-start gap-3.5 hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors">
                <button
                  type="button"
                  onClick={() => void handleToggleDone(task)}
                  aria-label={isDone ? 'Вернуть в работу' : 'Отметить выполненной'}
                  className={`mt-0.5 w-5 h-5 rounded border flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                    isDone
                      ? 'bg-emerald-600 border-emerald-600 text-white'
                      : 'border-slate-300 dark:border-slate-600 hover:border-slate-900 dark:hover:border-slate-300'
                  }`}
                >
                  {isDone && <Check className="w-3.5 h-3.5" aria-hidden="true" />}
                </button>

                <div className="min-w-0 flex-1">
                  <p
                    className={`text-sm sm:text-base font-medium leading-snug ${
                      isDone
                        ? 'line-through text-slate-400 dark:text-slate-500'
                        : 'text-slate-900 dark:text-slate-100'
                    }`}
                  >
                    {task.title}
                  </p>
                  {task.description && (
                    <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 line-clamp-2">
                      {task.description}
                    </p>
                  )}
                  <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                    <span className={priorityTone[task.priority]}>
                      {TASK_PRIORITY_LABELS[task.priority]}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{TASK_STATUS_LABELS[task.status]}</span>
                    <span aria-hidden="true">·</span>
                    <span>{task.category}</span>
                    {proj && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-slate-700 dark:text-slate-300">{proj.name}</span>
                      </>
                    )}
                    {task.dueDate && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span
                          className={`inline-flex items-center gap-1 font-mono tabular-nums ${
                            overdue ? 'text-red-600 dark:text-red-400 font-medium' : ''
                          }`}
                        >
                          <Calendar className="w-3 h-3" aria-hidden="true" />
                          {overdue ? `Просрочено (${formatDateRu(task.dueDate)})` : formatDateRu(task.dueDate)}
                        </span>
                      </>
                    )}
                    {sourceNote && (
                      <>
                        <span aria-hidden="true">·</span>
                        <button
                          type="button"
                          onClick={() => onOpenNote(sourceNote.id)}
                          className="underline decoration-slate-300 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
                        >
                          Исходная мысль
                        </button>
                      </>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {!isDone && (
                    <button
                      type="button"
                      onClick={() => void handlePostpone(task, 1)}
                      title="Перенести на +1 день"
                      className="hidden sm:inline-flex px-2.5 py-1.5 rounded-md text-xs text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                    >
                      +1 д.
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => openEditForm(task)}
                    className="p-2 rounded-lg text-slate-400 hover:text-slate-800 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    aria-label="Редактировать задачу"
                  >
                    <Edit3 className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete(task.id)}
                    className="p-2 rounded-lg text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                    aria-label="Удалить задачу"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Create / Edit Modal */}
      {showCreate && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleSave}
            className="w-full max-w-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {editing ? 'Редактировать задачу' : 'Новая задача'}
              </h2>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="p-1.5 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs text-slate-500 mb-1">Название *</label>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-500 mb-1">Описание</label>
                <textarea
                  rows={3}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-slate-500 mb-1">Приоритет</label>
                  <select
                    value={priority}
                    onChange={(e) => setPriority(e.target.value as TaskPriority)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                  >
                    {Object.entries(TASK_PRIORITY_LABELS).map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-slate-500 mb-1">Статус</label>
                  <select
                    value={status}
                    onChange={(e) => setStatus(e.target.value as TaskStatus)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                  >
                    {Object.entries(TASK_STATUS_LABELS).map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-slate-500 mb-1">Срок (опционально)</label>
                  <input
                    type="date"
                    value={dueDate}
                    onChange={(e) => setDueDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-500 mb-1">Категория</label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                  >
                    {categories.map((c) => (
                      <option key={c.id} value={c.name}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs text-slate-500 mb-1">Проект</label>
                <select
                  value={projectId}
                  onChange={(e) => setProjectId(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                >
                  <option value="">Без проекта</option>
                  {projects.map((p) => (
                    <option key={p.id} value={String(p.id)}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="px-4 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 cursor-pointer"
              >
                Отмена
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 text-sm font-medium rounded-lg bg-slate-900 text-white dark:bg-blue-600 cursor-pointer disabled:opacity-50"
              >
                {busy ? 'Сохранение…' : 'Сохранить'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
