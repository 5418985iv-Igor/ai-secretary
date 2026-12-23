import { useState } from 'react';
import { Check, Link2, Plus, Trash2, X } from 'lucide-react';
import { api } from '../lib/api';
import { formatDateRu, formatDateTimeRu, isTaskActive } from '../lib/utils';
import { ThoughtCapture } from './ThoughtCapture';
import {
  NOTE_TYPE_LABELS,
  PROJECT_STATUS_LABELS,
  TASK_STATUS_LABELS,
  type CategoryRecord,
  type DecisionRecord,
  type NoteRecord,
  type ProjectRecord,
  type ProjectStatus,
  type TaskRecord,
  type UserProfile,
} from '../shared/types';

interface ProjectsViewProps {
  user: UserProfile;
  categories: CategoryRecord[];
  projects: ProjectRecord[];
  notes: NoteRecord[];
  tasks: TaskRecord[];
  decisions: DecisionRecord[];
  initialProjectId?: number | null;
  onRefresh: () => Promise<void>;
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

export function ProjectsView({
  user,
  categories,
  projects,
  notes,
  tasks,
  decisions,
  initialProjectId,
  onRefresh,
  onToast,
}: ProjectsViewProps) {
  const [selectedId, setSelectedId] = useState<number | null>(
    initialProjectId ?? projects[0]?.id ?? null,
  );
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newGoal, setNewGoal] = useState('');
  const [newDecisionTitle, setNewDecisionTitle] = useState('');
  const [newDecisionDesc, setNewDecisionDesc] = useState('');
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [linkNoteId, setLinkNoteId] = useState('');
  const [busy, setBusy] = useState(false);

  const selectedProject = projects.find((p) => p.id === selectedId) ?? projects[0] ?? null;

  const activeNotes = notes.filter((n) => !n.isArchived);
  const projectNotes = selectedProject ? activeNotes.filter((n) => n.projectId === selectedProject.id) : [];
  const projectTasks = selectedProject ? tasks.filter((t) => t.projectId === selectedProject.id) : [];
  const projectDecisions = selectedProject
    ? decisions.filter((d) => d.projectId === selectedProject.id)
    : [];
  const unlinkedNotes = activeNotes.filter((n) => n.projectId === null).slice(0, 30);

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setBusy(true);
    try {
      const res = await api.createProject({
        name: newName.trim(),
        description: newDesc.trim(),
        goal: newGoal.trim(),
        status: 'active',
      });
      setNewName('');
      setNewDesc('');
      setNewGoal('');
      setShowCreate(false);
      await onRefresh();
      setSelectedId(res.project.id);
      onToast('Проект создан.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Ошибка создания проекта.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleStatusChange = async (project: ProjectRecord, status: ProjectStatus) => {
    try {
      await api.updateProject(project.id, { status });
      await onRefresh();
      onToast('Статус проекта обновлён.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Ошибка обновления статуса.', 'error');
    }
  };

  const handleDeleteProject = async (id: number) => {
    try {
      await api.deleteProject(id);
      if (selectedId === id) setSelectedId(null);
      await onRefresh();
      onToast('Проект удалён. Связанные записи сохранены без проекта.', 'info');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Ошибка удаления проекта.', 'error');
    }
  };

  const handleAddDecision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProject || !newDecisionTitle.trim()) return;
    try {
      await api.createDecision({
        title: newDecisionTitle.trim(),
        description: newDecisionDesc.trim(),
        projectId: selectedProject.id,
      });
      setNewDecisionTitle('');
      setNewDecisionDesc('');
      await onRefresh();
      onToast('Решение зафиксировано в проекте.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Ошибка добавления решения.', 'error');
    }
  };

  const handleAddProjectTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProject || !newTaskTitle.trim()) return;
    try {
      await api.createTask({
        title: newTaskTitle.trim(),
        projectId: selectedProject.id,
        category: 'Проекты',
      });
      setNewTaskTitle('');
      await onRefresh();
      onToast('Задача добавлена в проект.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Ошибка добавления задачи.', 'error');
    }
  };

  const handleLinkNote = async () => {
    if (!selectedProject || !linkNoteId) return;
    try {
      await api.linkNoteToProject(selectedProject.id, Number(linkNoteId));
      setLinkNoteId('');
      await onRefresh();
      onToast('Запись привязана к проекту.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Ошибка привязки.', 'error');
    }
  };

  const handleToggleTask = async (task: TaskRecord) => {
    try {
      await api.updateTask(task.id, { status: task.status === 'done' ? 'new' : 'done' });
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Ошибка обновления.', 'error');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Проекты
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Связанные идеи, задачи, принятые решения и история изменений.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowCreate(true)}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium bg-slate-900 text-white dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-700 cursor-pointer min-h-[44px] whitespace-nowrap self-start sm:self-auto"
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
          <span>Новый проект</span>
        </button>
      </div>

      {projects.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center space-y-3">
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Проектов пока нет. Создайте первый проект вручную — или просто записывайте мысли на главной, и секретарь предложит объединить связанные записи.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Project List */}
          <div className="lg:col-span-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-100 dark:divide-slate-800">
            {projects.map((p) => {
              const pTasks = tasks.filter((t) => t.projectId === p.id && isTaskActive(t.status)).length;
              const pNotes = activeNotes.filter((n) => n.projectId === p.id).length;
              const isSelected = selectedProject?.id === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setSelectedId(p.id)}
                  className={`w-full text-left p-4 transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-slate-100 dark:bg-slate-800/80'
                      : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                  }`}
                >
                  <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {p.name}
                  </p>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                    {PROJECT_STATUS_LABELS[p.status]} · {pNotes} зап. · {pTasks} акт. зад.
                  </p>
                </button>
              );
            })}
          </div>

          {/* Project Detail */}
          {selectedProject && (
            <div className="lg:col-span-8 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 pb-5 border-b border-slate-100 dark:border-slate-800">
                <div className="min-w-0 flex-1">
                  <h2 className="text-xl font-semibold text-slate-900 dark:text-slate-100">
                    {selectedProject.name}
                  </h2>
                  {selectedProject.description && (
                    <p className="text-sm text-slate-600 dark:text-slate-300 mt-1.5 leading-relaxed">
                      {selectedProject.description}
                    </p>
                  )}
                  {selectedProject.goal && (
                    <p className="text-sm text-slate-700 dark:text-slate-200 mt-2">
                      <span className="text-slate-500 dark:text-slate-400">Цель: </span>
                      {selectedProject.goal}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <select
                    value={selectedProject.status}
                    onChange={(e) =>
                      void handleStatusChange(selectedProject, e.target.value as ProjectStatus)
                    }
                    className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  >
                    {Object.entries(PROJECT_STATUS_LABELS).map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => void handleDeleteProject(selectedProject.id)}
                    className="p-2 rounded-lg text-slate-400 hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
                    aria-label="Удалить проект"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Dictate & Process directly into this project */}
              <ThoughtCapture
                user={user}
                categories={categories}
                projects={projects}
                fixedProject={selectedProject}
                variant="project"
                onRefresh={onRefresh}
                onToast={onToast}
              />

              {/* Tasks */}
              <div className="pt-2">
                <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-3">
                  Связанные задачи ({projectTasks.length})
                </h3>
                {projectTasks.length > 0 && (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 mb-3">
                    {projectTasks.map((t) => (
                      <div key={t.id} className="py-2.5 flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => void handleToggleTask(t)}
                          className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 cursor-pointer ${
                            t.status === 'done'
                              ? 'bg-emerald-600 border-emerald-600 text-white'
                              : 'border-slate-300 dark:border-slate-600'
                          }`}
                        >
                          {t.status === 'done' && <Check className="w-3 h-3" />}
                        </button>
                        <span
                          className={`text-sm flex-1 ${
                            t.status === 'done' ? 'line-through text-slate-400' : 'text-slate-900 dark:text-slate-100'
                          }`}
                        >
                          {t.title}
                        </span>
                        <span className="text-xs text-slate-500 font-mono tabular-nums">
                          {t.dueDate ? formatDateRu(t.dueDate) : TASK_STATUS_LABELS[t.status]}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                <form onSubmit={handleAddProjectTask} className="flex gap-2">
                  <input
                    type="text"
                    value={newTaskTitle}
                    onChange={(e) => setNewTaskTitle(e.target.value)}
                    placeholder="Добавить задачу в проект…"
                    className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                  />
                  <button
                    type="submit"
                    className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                  >
                    Добавить
                  </button>
                </form>
              </div>

              {/* Notes & Ideas */}
              <div className="pt-5 border-t border-slate-100 dark:border-slate-800">
                <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-3">
                  Связанные идеи и записи ({projectNotes.length})
                </h3>
                {projectNotes.length > 0 && (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 mb-3">
                    {projectNotes.map((n) => (
                      <div key={n.id} className="py-2.5">
                        <p className="text-sm text-slate-900 dark:text-slate-100">
                          {n.processedSummary}
                        </p>
                        <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                          {NOTE_TYPE_LABELS[n.type]} · {formatDateTimeRu(n.createdAt)}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
                {unlinkedNotes.length > 0 && (
                  <div className="flex gap-2">
                    <select
                      value={linkNoteId}
                      onChange={(e) => setLinkNoteId(e.target.value)}
                      className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                    >
                      <option value="">Привязать существующую запись…</option>
                      {unlinkedNotes.map((n) => (
                        <option key={n.id} value={String(n.id)}>
                          {n.processedSummary.slice(0, 70)}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => void handleLinkNote()}
                      disabled={!linkNoteId}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-45 cursor-pointer whitespace-nowrap"
                    >
                      <Link2 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Связать</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Decisions */}
              <div className="pt-5 border-t border-slate-100 dark:border-slate-800">
                <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-3">
                  Принятые решения ({projectDecisions.length})
                </h3>
                {projectDecisions.length > 0 && (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 mb-3">
                    {projectDecisions.map((d) => (
                      <div key={d.id} className="py-2.5">
                        <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                          {d.title}
                        </p>
                        {d.description && (
                          <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                            {d.description}
                          </p>
                        )}
                        <p className="text-xs text-slate-400 mt-0.5 font-mono tabular-nums">
                          {formatDateTimeRu(d.createdAt)}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
                <form onSubmit={handleAddDecision} className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    value={newDecisionTitle}
                    onChange={(e) => setNewDecisionTitle(e.target.value)}
                    placeholder="Зафиксировать решение…"
                    className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                  />
                  <input
                    type="text"
                    value={newDecisionDesc}
                    onChange={(e) => setNewDecisionDesc(e.target.value)}
                    placeholder="Комментарий (опционально)"
                    className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                  />
                  <button
                    type="submit"
                    className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                  >
                    Сохранить
                  </button>
                </form>
              </div>

              {/* History */}
              <div className="pt-5 border-t border-slate-100 dark:border-slate-800">
                <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-3">
                  История изменений
                </h3>
                {selectedProject.historyJson.length === 0 ? (
                  <p className="text-xs text-slate-400">История пуста.</p>
                ) : (
                  <div className="space-y-2">
                    {selectedProject.historyJson.slice(0, 12).map((entry, idx) => (
                      <div key={`${entry.date}-${idx}`} className="flex items-baseline gap-3 text-xs">
                        <span className="font-mono tabular-nums text-slate-400 shrink-0">
                          {formatDateTimeRu(entry.date)}
                        </span>
                        <span className="text-slate-700 dark:text-slate-300">{entry.summary}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Create Project Modal */}
      {showCreate && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleCreateProject}
            className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Новый проект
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
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Например: AI-помощник для 1С"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-500 mb-1">Цель</label>
                <input
                  type="text"
                  value={newGoal}
                  onChange={(e) => setNewGoal(e.target.value)}
                  placeholder="Какой результат нужен"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-500 mb-1">Описание</label>
                <textarea
                  rows={3}
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                />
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
                Создать
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
