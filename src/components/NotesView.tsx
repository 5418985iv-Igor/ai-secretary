import { useMemo, useState } from 'react';
import {
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Edit3,
  MapPin,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { formatDateTimeRu } from '../lib/utils';
import {
  NOTE_TYPE_LABELS,
  type CategoryRecord,
  type NoteRecord,
  type NoteType,
  type ProjectRecord,
} from '../shared/types';

interface NotesViewProps {
  notes: NoteRecord[];
  categories: CategoryRecord[];
  projects: ProjectRecord[];
  ideasOnly?: boolean;
  highlightId?: number | null;
  onRefresh: () => Promise<void>;
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

export function NotesView({
  notes,
  categories,
  projects,
  ideasOnly = false,
  highlightId,
  onRefresh,
  onToast,
}: NotesViewProps) {
  const [query, setQuery] = useState('');
  const [filterType, setFilterType] = useState<string>(ideasOnly ? 'idea' : 'all');
  const [filterCategory, setFilterCategory] = useState<string>('all');
  const [filterProject, setFilterProject] = useState<string>('all');
  const [expandedId, setExpandedId] = useState<number | null>(highlightId ?? null);
  const [editingNote, setEditingNote] = useState<NoteRecord | null>(null);
  const [editSummary, setEditSummary] = useState('');
  const [editCategory, setEditCategory] = useState('');
  const [editType, setEditType] = useState<NoteType>('thought');
  const [editTags, setEditTags] = useState('');
  const [editProjectId, setEditProjectId] = useState<string>('');
  const [busyId, setBusyId] = useState<number | null>(null);

  const effectiveType = ideasOnly ? 'idea' : filterType;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return notes.filter((n) => {
      if (effectiveType !== 'all' && n.type !== effectiveType) return false;
      if (filterCategory !== 'all' && n.category !== filterCategory) return false;
      if (filterProject !== 'all') {
        if (filterProject === 'none' && n.projectId !== null) return false;
        if (filterProject !== 'none' && String(n.projectId) !== filterProject) return false;
      }
      if (!q) return true;
      return (
        n.processedSummary.toLowerCase().includes(q) ||
        n.originalText.toLowerCase().includes(q) ||
        n.category.toLowerCase().includes(q) ||
        n.tags.some((t) => t.toLowerCase().includes(q)) ||
        (n.locationLabel?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [notes, query, effectiveType, filterCategory, filterProject]);

  const projectName = (id: number | null) =>
    id ? projects.find((p) => p.id === id)?.name ?? null : null;

  const openEdit = (note: NoteRecord) => {
    setEditingNote(note);
    setEditSummary(note.processedSummary);
    setEditCategory(note.category);
    setEditType(note.type);
    setEditTags(note.tags.join(', '));
    setEditProjectId(note.projectId ? String(note.projectId) : '');
  };

  const handleSaveEdit = async () => {
    if (!editingNote) return;
    setBusyId(editingNote.id);
    try {
      const tags = editTags
        .split(',')
        .map((t) => t.replace(/^#/, '').trim().toLowerCase())
        .filter(Boolean);
      await api.updateNote(editingNote.id, {
        processedSummary: editSummary.trim() || editingNote.processedSummary,
        category: editCategory,
        type: editType,
        tags,
        projectId: editProjectId ? Number(editProjectId) : null,
      });
      setEditingNote(null);
      await onRefresh();
      onToast('Запись обновлена.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Ошибка обновления.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: number) => {
    setBusyId(id);
    try {
      await api.deleteNote(id);
      await onRefresh();
      onToast('Запись удалена.', 'info');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Ошибка удаления.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleCreateTaskFromNote = async (note: NoteRecord) => {
    setBusyId(note.id);
    try {
      await api.createTask({
        title: note.processedSummary,
        description: note.originalText,
        priority: 'normal',
        dueDate: null,
        category: note.category,
        projectId: note.projectId,
        sourceNoteId: note.id,
      });
      await onRefresh();
      onToast('Из записи создана задача (без срока).', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Не удалось создать задачу.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          {ideasOnly ? 'Идеи' : 'Мои записи'}
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
          {ideasOnly
            ? 'Все сохранённые идеи с исходными формулировками, датой и геолокацией.'
            : 'Полный архив мыслей, идей, решений, событий и фактов с сохранением исходного текста.'}
        </p>
      </div>

      {/* Filters */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
        <div className="relative md:col-span-5">
          <Search
            className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Поиск по тексту, тегам, категориям…"
            className="w-full pl-9 pr-3 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
          />
        </div>
        {!ideasOnly && (
          <select
            value={filterType}
            onChange={(e) => setFilterType(e.target.value)}
            className="md:col-span-2 px-3 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
          >
            <option value="all">Все типы</option>
            {Object.entries(NOTE_TYPE_LABELS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        )}
        <select
          value={filterCategory}
          onChange={(e) => setFilterCategory(e.target.value)}
          className={`${ideasOnly ? 'md:col-span-4' : 'md:col-span-3'} px-3 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100`}
        >
          <option value="all">Все категории</option>
          {categories.map((c) => (
            <option key={c.id} value={c.name}>
              {c.name}
            </option>
          ))}
        </select>
        <select
          value={filterProject}
          onChange={(e) => setFilterProject(e.target.value)}
          className={`${ideasOnly ? 'md:col-span-3' : 'md:col-span-2'} px-3 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100`}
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

      {/* Results count */}
      <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
        Найдено записей: {filtered.length}
      </p>

      {/* Notes list */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-100 dark:divide-slate-800">
        {filtered.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
            {ideasOnly
              ? 'Идей пока нет. Запишите на главной любую идею — секретарь автоматически сохранит её сюда.'
              : 'Записи по выбранным фильтрам не найдены.'}
          </div>
        ) : (
          filtered.map((note) => {
            const isExpanded = expandedId === note.id;
            const isHighlighted = highlightId === note.id;
            const proj = projectName(note.projectId);
            return (
              <article
                key={note.id}
                className={`p-5 transition-colors ${
                  isHighlighted ? 'bg-blue-50/60 dark:bg-blue-950/30' : ''
                }`}
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <h3 className="text-sm sm:text-base font-medium text-slate-900 dark:text-slate-100 leading-snug">
                      {note.processedSummary}
                    </h3>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                      <span>{NOTE_TYPE_LABELS[note.type]}</span>
                      <span aria-hidden="true">·</span>
                      <span>{note.category}</span>
                      {proj && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-slate-700 dark:text-slate-300">{proj}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{formatDateTimeRu(note.createdAt)}</span>
                      {note.locationLabel && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                            <MapPin className="w-3 h-3" aria-hidden="true" />
                            {note.locationLabel}
                          </span>
                        </>
                      )}
                    </div>
                    {note.tags.length > 0 && (
                      <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
                        {note.tags.map((t) => `#${t}`).join('  ')}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => setExpandedId(isExpanded ? null : note.id)}
                      className="p-2 rounded-lg text-slate-400 hover:text-slate-800 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      aria-label={isExpanded ? 'Свернуть исходный текст' : 'Показать исходный текст'}
                    >
                      {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => openEdit(note)}
                      className="p-2 rounded-lg text-slate-400 hover:text-slate-800 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      aria-label="Редактировать запись"
                    >
                      <Edit3 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCreateTaskFromNote(note)}
                      disabled={busyId === note.id}
                      title="Создать задачу из записи"
                      className="p-2 rounded-lg text-slate-400 hover:text-slate-800 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      aria-label="Создать задачу из записи"
                    >
                      <CheckSquare className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(note.id)}
                      disabled={busyId === note.id}
                      className="p-2 rounded-lg text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                      aria-label="Удалить запись"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {isExpanded && (
                  <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2 text-sm">
                    <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                      Исходный текст
                    </p>
                    <p className="text-slate-700 dark:text-slate-300 whitespace-pre-wrap leading-relaxed">
                      {note.originalText}
                    </p>
                    {note.latitude !== null && note.longitude !== null && (
                      <p className="text-xs text-slate-400 dark:text-slate-500 font-mono tabular-nums">
                        Координаты: {note.latitude}, {note.longitude}
                      </p>
                    )}
                    {note.clarificationQuestion && (
                      <p className="text-xs text-slate-500 dark:text-slate-400 italic">
                        Уточнение секретаря: {note.clarificationQuestion}
                      </p>
                    )}
                  </div>
                )}
              </article>
            );
          })
        )}
      </div>

      {/* Edit Modal */}
      {editingNote && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Редактирование записи
              </h2>
              <button
                type="button"
                onClick={() => setEditingNote(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs text-slate-500 mb-1">Краткое содержание</label>
                <textarea
                  rows={3}
                  value={editSummary}
                  onChange={(e) => setEditSummary(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-slate-500 mb-1">Тип</label>
                  <select
                    value={editType}
                    onChange={(e) => setEditType(e.target.value as NoteType)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                  >
                    {Object.entries(NOTE_TYPE_LABELS).map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-slate-500 mb-1">Категория</label>
                  <select
                    value={editCategory}
                    onChange={(e) => setEditCategory(e.target.value)}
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
                  value={editProjectId}
                  onChange={(e) => setEditProjectId(e.target.value)}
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
              <div>
                <label className="block text-xs text-slate-500 mb-1">Теги (через запятую)</label>
                <input
                  type="text"
                  value={editTags}
                  onChange={(e) => setEditTags(e.target.value)}
                  placeholder="автоматизация, 1с, идеи"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingNote(null)}
                className="px-4 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 cursor-pointer"
              >
                Отмена
              </button>
              <button
                type="button"
                onClick={() => void handleSaveEdit()}
                disabled={busyId === editingNote.id}
                className="px-4 py-2 text-sm font-medium rounded-lg bg-slate-900 text-white dark:bg-blue-600 cursor-pointer disabled:opacity-50"
              >
                Сохранить
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
