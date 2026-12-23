import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Edit3,
  FileSpreadsheet,
  FolderKanban,
  FolderPlus,
  ListChecks,
  MapPin,
  MoreVertical,
  Plus,
  Search,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { exportNotesToExcel } from '../lib/exportNotes';
import { formatDateTimeRu } from '../lib/utils';
import {
  NOTE_TYPE_LABELS,
  PROJECT_STATUS_LABELS,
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

function formatNotesCount(count: number): string {
  const mod100 = Math.abs(count) % 100;
  const mod10 = mod100 % 10;
  if (mod100 >= 11 && mod100 <= 19) return `${count} записей`;
  if (mod10 === 1) return `${count} запись`;
  if (mod10 >= 2 && mod10 <= 4) return `${count} записи`;
  return `${count} записей`;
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
  const [showArchived, setShowArchived] = useState(false);
  const [expandedId, setExpandedId] = useState<number | null>(highlightId ?? null);
  const [editingNote, setEditingNote] = useState<NoteRecord | null>(null);
  const [editSummary, setEditSummary] = useState('');
  const [editCategory, setEditCategory] = useState('');
  const [editType, setEditType] = useState<NoteType>('thought');
  const [editTags, setEditTags] = useState('');
  const [editProjectId, setEditProjectId] = useState<string>('');
  const [busyId, setBusyId] = useState<number | null>(null);

  // Multi-selection state
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const [selectionMode, setSelectionMode] = useState(false);

  // Mobile action sheet state
  const [mobileMenuNote, setMobileMenuNote] = useState<NoteRecord | null>(null);

  // Project assignment modal state
  const [projectModalNoteIds, setProjectModalNoteIds] = useState<number[] | null>(null);
  const [targetProjectId, setTargetProjectId] = useState<number | null>(null);
  const [projectSearch, setProjectSearch] = useState('');
  const [creatingProject, setCreatingProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [assignBusy, setAssignBusy] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);

  // Mobile long-press gesture refs
  const longPressTimerRef = useRef<number | null>(null);
  const touchStartPosRef = useRef<{ x: number; y: number } | null>(null);
  const suppressNextClickRef = useRef(false);

  const effectiveType = ideasOnly ? 'idea' : filterType;
  const isSelecting = selectionMode || selectedIds.size > 0;

  // Auto-reveal archived notes if a highlighted note is archived
  useEffect(() => {
    if (!highlightId) return;
    const target = notes.find((n) => n.id === highlightId);
    if (target?.isArchived) {
      setShowArchived(true);
    }
    setExpandedId(highlightId);
  }, [highlightId, notes]);

  // Prune deleted note IDs from selection
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const validIds = new Set(notes.map((n) => n.id));
      let changed = false;
      const next = new Set<number>();
      prev.forEach((id) => {
        if (validIds.has(id)) next.add(id);
        else changed = true;
      });
      return changed ? next : prev;
    });
  }, [notes]);

  useEffect(() => {
    return () => {
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current);
      }
    };
  }, []);

  const archivedCount = useMemo(
    () =>
      notes.filter((n) => {
        if (effectiveType !== 'all' && n.type !== effectiveType) return false;
        return n.isArchived;
      }).length,
    [notes, effectiveType],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return notes.filter((n) => {
      if (!showArchived && n.isArchived) return false;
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
  }, [notes, query, effectiveType, filterCategory, filterProject, showArchived]);

  const selectedNotes = useMemo(
    () => notes.filter((n) => selectedIds.has(n.id)),
    [notes, selectedIds],
  );
  const selectedActiveCount = selectedNotes.filter((n) => !n.isArchived).length;
  const shouldRestoreSelection = selectedNotes.length > 0 && selectedActiveCount === 0;

  const filteredProjects = useMemo(() => {
    const q = projectSearch.trim().toLowerCase();
    if (!q) return projects;
    return projects.filter((p) => p.name.toLowerCase().includes(q));
  }, [projects, projectSearch]);

  const allFilteredSelected =
    filtered.length > 0 && filtered.every((note) => selectedIds.has(note.id));

  const projectName = (id: number | null) =>
    id ? projects.find((p) => p.id === id)?.name ?? null : null;

  const clearSelection = () => {
    setSelectedIds(new Set());
    setSelectionMode(false);
  };

  const toggleSelectNote = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const toggleSelectAllFiltered = () => {
    if (allFilteredSelected) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        filtered.forEach((n) => next.delete(n.id));
        return next;
      });
    } else {
      setSelectionMode(true);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        filtered.forEach((n) => next.add(n.id));
        return next;
      });
    }
  };

  const startSelectionWithNote = (noteId: number) => {
    setSelectionMode(true);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.add(noteId);
      return next;
    });
  };

  const cancelLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    touchStartPosRef.current = null;
  };

  const handleTouchStart = (noteId: number, e: React.TouchEvent) => {
    // Only trigger long-press on touchscreens when not already selecting
    if (isSelecting || e.touches.length !== 1) return;
    const touch = e.touches[0];
    touchStartPosRef.current = { x: touch.clientX, y: touch.clientY };
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTimerRef.current = null;
      suppressNextClickRef.current = true;
      startSelectionWithNote(noteId);
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(15);
      }
    }, 450);
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (!touchStartPosRef.current || e.touches.length !== 1) {
      cancelLongPress();
      return;
    }
    const touch = e.touches[0];
    const dx = Math.abs(touch.clientX - touchStartPosRef.current.x);
    const dy = Math.abs(touch.clientY - touchStartPosRef.current.y);
    if (dx > 10 || dy > 10) {
      cancelLongPress();
    }
  };

  const handleCardClick = (note: NoteRecord) => {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    if (isSelecting) {
      toggleSelectNote(note.id);
      return;
    }
    // On mobile, tapping the note expands/collapses the original text
    if (typeof window !== 'undefined' && window.innerWidth < 640) {
      setExpandedId((prev) => (prev === note.id ? null : note.id));
    }
  };

  const openProjectModal = (noteIds: number[]) => {
    if (noteIds.length === 0) return;
    setProjectModalNoteIds(noteIds);
    setProjectSearch('');
    setNewProjectName('');
    setCreatingProject(projects.length === 0);
    // Pre-select project if all target notes already share the same project
    const matchingNotes = notes.filter((n) => noteIds.includes(n.id));
    const uniqueProjectIds = Array.from(
      new Set(matchingNotes.map((n) => n.projectId).filter((id): id is number => id !== null)),
    );
    if (uniqueProjectIds.length === 1 && matchingNotes.every((n) => n.projectId === uniqueProjectIds[0])) {
      setTargetProjectId(uniqueProjectIds[0]);
    } else {
      setTargetProjectId(projects[0]?.id ?? null);
    }
  };

  const closeProjectModal = () => {
    if (assignBusy) return;
    setProjectModalNoteIds(null);
    setTargetProjectId(null);
    setProjectSearch('');
    setNewProjectName('');
    setCreatingProject(false);
  };

  const handleAssignToProject = async () => {
    if (!projectModalNoteIds || projectModalNoteIds.length === 0) return;
    setAssignBusy(true);
    try {
      let destinationProjectId = targetProjectId;
      let destinationProjectName =
        projects.find((p) => p.id === targetProjectId)?.name ?? '';

      if (creatingProject) {
        const trimmedName = newProjectName.trim();
        if (!trimmedName) {
          onToast('Укажите название нового проекта.', 'error');
          setAssignBusy(false);
          return;
        }
        const created = await api.createProject({ name: trimmedName, status: 'active' });
        destinationProjectId = created.project.id;
        destinationProjectName = created.project.name;
      }

      if (!destinationProjectId) {
        onToast('Выберите проект.', 'error');
        setAssignBusy(false);
        return;
      }

      const res = await api.linkNotesToProject(destinationProjectId, projectModalNoteIds);
      const addedCount = res.updatedCount;
      const wasBulkSelection = selectedIds.size > 0;
      setProjectModalNoteIds(null);
      setTargetProjectId(null);
      setProjectSearch('');
      setNewProjectName('');
      setCreatingProject(false);
      if (wasBulkSelection) {
        clearSelection();
      }
      await onRefresh();
      onToast(
        addedCount === 1
          ? `Запись добавлена в проект «${destinationProjectName}».`
          : `В проект «${destinationProjectName}» добавлено ${formatNotesCount(addedCount)}.`,
        'success',
      );
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : 'Не удалось добавить записи в проект.',
        'error',
      );
    } finally {
      setAssignBusy(false);
    }
  };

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

  const handleToggleArchive = async (note: NoteRecord) => {
    const nextArchived = !note.isArchived;
    setBusyId(note.id);
    try {
      await api.updateNote(note.id, { isArchived: nextArchived });
      if (editingNote?.id === note.id) {
        setEditingNote(null);
      }
      if (nextArchived && !showArchived) {
        setSelectedIds((prev) => {
          if (!prev.has(note.id)) return prev;
          const next = new Set(prev);
          next.delete(note.id);
          return next;
        });
      }
      await onRefresh();
      onToast(
        nextArchived ? 'Запись отправлена в архив.' : 'Запись восстановлена из архива.',
        'info',
      );
    } catch (err) {
      onToast(
        err instanceof Error
          ? err.message
          : nextArchived
            ? 'Не удалось отправить запись в архив.'
            : 'Не удалось восстановить запись из архива.',
        'error',
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleBulkArchive = async (isArchived: boolean) => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setAssignBusy(true);
    try {
      const res = await api.setNotesArchived(ids, isArchived);
      clearSelection();
      await onRefresh();
      onToast(
        isArchived
          ? res.updatedCount === 1
            ? 'Запись отправлена в архив.'
            : `В архив отправлено ${formatNotesCount(res.updatedCount)}.`
          : res.updatedCount === 1
            ? 'Запись восстановлена из архива.'
            : `Из архива восстановлено ${formatNotesCount(res.updatedCount)}.`,
        'info',
      );
    } catch (err) {
      onToast(
        err instanceof Error
          ? err.message
          : isArchived
            ? 'Не удалось отправить записи в архив.'
            : 'Не удалось восстановить записи из архива.',
        'error',
      );
    } finally {
      setAssignBusy(false);
    }
  };

  const handleExportSelected = async () => {
    if (selectedNotes.length === 0 || exportBusy) return;
    setExportBusy(true);
    try {
      await exportNotesToExcel(selectedNotes, projects, {
        filePrefix: ideasOnly ? 'Идеи' : 'Мои_записи',
        sheetName: ideasOnly ? 'Идеи' : 'Мои записи',
      });
      onToast(
        selectedNotes.length === 1
          ? 'Запись экспортирована в Excel.'
          : `Экспортировано в Excel: ${formatNotesCount(selectedNotes.length)}.`,
        'success',
      );
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : 'Не удалось экспортировать записи в Excel.',
        'error',
      );
    } finally {
      setExportBusy(false);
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
    <div className={`space-y-5 sm:space-y-6 ${isSelecting ? 'pb-28 sm:pb-0' : ''}`}>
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

      {/* Results count, archive toggle & selection controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            Найдено записей: {filtered.length}
          </p>

          <button
            type="button"
            aria-pressed={showArchived}
            onClick={() => setShowArchived((prev) => !prev)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
              showArchived
                ? 'bg-amber-50 border-amber-200 text-amber-800 dark:bg-amber-950/40 dark:border-amber-800/70 dark:text-amber-300'
                : 'bg-white border-slate-200 text-slate-600 hover:text-slate-900 hover:border-slate-300 dark:bg-slate-900 dark:border-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            <Archive className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{showArchived ? 'Скрыть архивные' : 'Показать архивные'}</span>
            <span className="font-mono tabular-nums opacity-75">{archivedCount}</span>
          </button>
        </div>

        {filtered.length > 0 && !isSelecting && (
          <button
            type="button"
            onClick={toggleSelectAllFiltered}
            className="hidden sm:inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer"
          >
            <ListChecks className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Выбрать все</span>
          </button>
        )}

        {/* Mobile hint only while actively selecting */}
        {isSelecting && (
          <button
            type="button"
            onClick={toggleSelectAllFiltered}
            className="sm:hidden text-xs font-medium text-blue-600 dark:text-blue-400 cursor-pointer"
          >
            {allFilteredSelected ? 'Снять все' : 'Выбрать все'}
          </button>
        )}
      </div>

      {/* Desktop inline selection bar (appears only when selecting) */}
      {isSelecting && (
        <div className="hidden sm:flex items-center justify-between gap-3 px-4 py-3 rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/80 dark:bg-blue-950/40">
          <div className="flex items-center gap-3 min-w-0">
            <span className="text-sm font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
              Выбрано: {selectedIds.size}
            </span>
            {filtered.length > 0 && (
              <button
                type="button"
                onClick={toggleSelectAllFiltered}
                className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap"
              >
                {allFilteredSelected ? 'Снять выделение со списка' : 'Выбрать все найденные'}
              </button>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleExportSelected()}
              disabled={selectedIds.size === 0 || exportBusy}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-emerald-300 dark:border-emerald-800/80 bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 cursor-pointer disabled:opacity-40 whitespace-nowrap"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{exportBusy ? 'Экспорт…' : 'Экспорт в Excel'}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleBulkArchive(!shouldRestoreSelection)}
              disabled={selectedIds.size === 0 || assignBusy}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-40 whitespace-nowrap"
            >
              {shouldRestoreSelection ? (
                <ArchiveRestore className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <Archive className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>{shouldRestoreSelection ? 'Вернуть из архива' : 'В архив'}</span>
            </button>
            <button
              type="button"
              onClick={() => openProjectModal(Array.from(selectedIds))}
              disabled={selectedIds.size === 0 || assignBusy}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-700 cursor-pointer disabled:opacity-40 whitespace-nowrap"
            >
              <FolderPlus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Добавить в проект</span>
            </button>
            <button
              type="button"
              onClick={clearSelection}
              className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-white/60 dark:hover:bg-slate-800/60 cursor-pointer"
              aria-label="Отменить выбор"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Notes list */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-100 dark:divide-slate-800 overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400 space-y-2">
            <p>
              {!showArchived && archivedCount > 0
                ? `Активных записей по выбранным фильтрам нет. В архиве: ${archivedCount}.`
                : ideasOnly
                  ? 'Идей пока нет. Запишите на главной любую идею — секретарь автоматически сохранит её сюда.'
                  : 'Записи по выбранным фильтрам не найдены.'}
            </p>
            {!showArchived && archivedCount > 0 && (
              <button
                type="button"
                onClick={() => setShowArchived(true)}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
              >
                <Archive className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Показать архивные</span>
              </button>
            )}
          </div>
        ) : (
          filtered.map((note) => {
            const isExpanded = expandedId === note.id;
            const isHighlighted = highlightId === note.id;
            const isSelected = selectedIds.has(note.id);
            const proj = projectName(note.projectId);
            return (
              <article
                key={note.id}
                onClick={() => handleCardClick(note)}
                onTouchStart={(e) => handleTouchStart(note.id, e)}
                onTouchMove={handleTouchMove}
                onTouchEnd={cancelLongPress}
                onTouchCancel={cancelLongPress}
                className={`p-4 sm:p-5 transition-colors select-none sm:select-auto ${
                  isSelected
                    ? 'bg-blue-50/70 dark:bg-blue-950/35'
                    : isHighlighted
                      ? 'bg-blue-50/50 dark:bg-blue-950/25'
                      : note.isArchived
                        ? 'bg-slate-50/80 dark:bg-slate-900/50'
                        : ''
                } ${isSelecting ? 'cursor-pointer' : ''}`}
              >
                <div className="flex items-start gap-3">
                  {/* Selection checkbox: always accessible on desktop; shown on mobile only while selecting */}
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={isSelected}
                    aria-label={isSelected ? 'Снять выбор с записи' : 'Выбрать запись'}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleSelectNote(note.id);
                    }}
                    className={`mt-0.5 w-5 h-5 rounded-md border shrink-0 items-center justify-center transition-colors cursor-pointer ${
                      isSelecting ? 'flex' : 'hidden sm:flex'
                    } ${
                      isSelected
                        ? 'bg-slate-900 border-slate-900 text-white dark:bg-blue-600 dark:border-blue-600'
                        : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 hover:border-slate-500 dark:hover:border-slate-400'
                    }`}
                  >
                    {isSelected && <Check className="w-3.5 h-3.5 stroke-[2.5]" aria-hidden="true" />}
                  </button>

                  <div className="min-w-0 flex-1">
                    <h3
                      className={`text-sm sm:text-base font-medium leading-snug ${
                        note.isArchived
                          ? 'text-slate-600 dark:text-slate-400'
                          : 'text-slate-900 dark:text-slate-100'
                      }`}
                    >
                      {note.processedSummary}
                    </h3>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                      {note.isArchived && (
                        <>
                          <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400 font-medium">
                            <Archive className="w-3 h-3" aria-hidden="true" />
                            В архиве
                          </span>
                          <span aria-hidden="true">·</span>
                        </>
                      )}
                      <span>{NOTE_TYPE_LABELS[note.type]}</span>
                      <span aria-hidden="true">·</span>
                      <span>{note.category}</span>
                      {proj && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-slate-700 dark:text-slate-300 font-medium">{proj}</span>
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

                  {/* Mobile: single compact menu button (hidden while selecting) */}
                  {!isSelecting && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setMobileMenuNote(note);
                      }}
                      className="sm:hidden p-1.5 -mr-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0 cursor-pointer"
                      aria-label="Действия с записью"
                    >
                      <MoreVertical className="w-5 h-5" />
                    </button>
                  )}

                  {/* Desktop: full row actions */}
                  <div
                    className="hidden sm:flex items-center gap-1 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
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
                      onClick={() => void handleToggleArchive(note)}
                      disabled={busyId === note.id}
                      title={note.isArchived ? 'Вернуть из архива' : 'Отправить в архив'}
                      className={`p-2 rounded-lg cursor-pointer ${
                        note.isArchived
                          ? 'text-amber-600 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/40'
                          : 'text-slate-400 hover:text-amber-700 dark:hover:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/40'
                      }`}
                      aria-label={note.isArchived ? 'Вернуть из архива' : 'Отправить в архив'}
                    >
                      {note.isArchived ? (
                        <ArchiveRestore className="w-4 h-4" />
                      ) : (
                        <Archive className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                {isExpanded && (
                  <div
                    className={`mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2 text-sm ${
                      isSelecting ? 'pl-8' : 'sm:pl-8'
                    }`}
                    onClick={(e) => e.stopPropagation()}
                  >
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

      {/* Mobile sticky selection bar (only appears when user activates selection mode) */}
      {isSelecting && (
        <div className="sm:hidden fixed bottom-14 inset-x-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-t border-slate-200 dark:border-slate-800 px-4 py-2.5 shadow-lg">
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  onClick={clearSelection}
                  className="p-1.5 -ml-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  aria-label="Отменить выбор"
                >
                  <X className="w-5 h-5" />
                </button>
                <span className="text-sm font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                  Выбрано: {selectedIds.size}
                </span>
              </div>
              {filtered.length > 0 && (
                <button
                  type="button"
                  onClick={toggleSelectAllFiltered}
                  className="text-xs font-medium text-blue-600 dark:text-blue-400 cursor-pointer whitespace-nowrap"
                >
                  {allFilteredSelected ? 'Снять все' : 'Выбрать все'}
                </button>
              )}
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() => void handleExportSelected()}
                disabled={selectedIds.size === 0 || exportBusy}
                className="inline-flex items-center justify-center gap-1.5 px-2.5 py-2 text-xs font-medium rounded-lg border border-emerald-300 dark:border-emerald-800/80 bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-400 cursor-pointer disabled:opacity-40 whitespace-nowrap min-h-[38px]"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{exportBusy ? 'Экспорт…' : 'В Excel'}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleBulkArchive(!shouldRestoreSelection)}
                disabled={selectedIds.size === 0 || assignBusy}
                className="inline-flex items-center justify-center gap-1.5 px-2.5 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 cursor-pointer disabled:opacity-40 whitespace-nowrap min-h-[38px]"
              >
                {shouldRestoreSelection ? (
                  <ArchiveRestore className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <Archive className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                )}
                <span>{shouldRestoreSelection ? 'Из архива' : 'В архив'}</span>
              </button>
              <button
                type="button"
                onClick={() => openProjectModal(Array.from(selectedIds))}
                disabled={selectedIds.size === 0 || assignBusy}
                className="inline-flex items-center justify-center gap-1.5 px-2.5 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white dark:bg-blue-600 cursor-pointer disabled:opacity-40 whitespace-nowrap min-h-[38px]"
              >
                <FolderPlus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>В проект</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mobile Action Sheet for Note */}
      {mobileMenuNote && (
        <div
          className="sm:hidden fixed inset-0 z-50 flex items-end bg-slate-950/40"
          role="dialog"
          aria-modal="true"
          onClick={() => setMobileMenuNote(null)}
        >
          <div
            className="w-full bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 rounded-t-2xl p-4 space-y-1 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 pb-3 mb-1 border-b border-slate-100 dark:border-slate-800">
              <p className="text-sm font-medium text-slate-900 dark:text-slate-100 line-clamp-2 leading-snug">
                {mobileMenuNote.processedSummary}
              </p>
              <button
                type="button"
                onClick={() => setMobileMenuNote(null)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 shrink-0 cursor-pointer"
                aria-label="Закрыть меню"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                const target = mobileMenuNote;
                setMobileMenuNote(null);
                startSelectionWithNote(target.id);
              }}
              className="w-full flex items-center gap-3 px-3 py-3 rounded-xl text-sm font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <ListChecks className="w-4 h-4 text-slate-500 dark:text-slate-400" aria-hidden="true" />
              <span>Выбрать несколько записей</span>
            </button>

            <button
              type="button"
              onClick={() => {
                const target = mobileMenuNote;
                setMobileMenuNote(null);
                openProjectModal([target.id]);
              }}
              className="w-full flex items-center gap-3 px-3 py-3 rounded-xl text-sm font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <FolderPlus className="w-4 h-4 text-slate-500 dark:text-slate-400" aria-hidden="true" />
              <span>Добавить в проект</span>
            </button>

            <button
              type="button"
              onClick={() => {
                const target = mobileMenuNote;
                setMobileMenuNote(null);
                setExpandedId((prev) => (prev === target.id ? null : target.id));
              }}
              className="w-full flex items-center gap-3 px-3 py-3 rounded-xl text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              {expandedId === mobileMenuNote.id ? (
                <ChevronUp className="w-4 h-4 text-slate-500 dark:text-slate-400" aria-hidden="true" />
              ) : (
                <ChevronDown className="w-4 h-4 text-slate-500 dark:text-slate-400" aria-hidden="true" />
              )}
              <span>
                {expandedId === mobileMenuNote.id ? 'Свернуть исходный текст' : 'Показать исходный текст'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                const target = mobileMenuNote;
                setMobileMenuNote(null);
                openEdit(target);
              }}
              className="w-full flex items-center gap-3 px-3 py-3 rounded-xl text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Edit3 className="w-4 h-4 text-slate-500 dark:text-slate-400" aria-hidden="true" />
              <span>Редактировать</span>
            </button>

            <button
              type="button"
              onClick={() => {
                const target = mobileMenuNote;
                setMobileMenuNote(null);
                void handleCreateTaskFromNote(target);
              }}
              disabled={busyId === mobileMenuNote.id}
              className="w-full flex items-center gap-3 px-3 py-3 rounded-xl text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
            >
              <CheckSquare className="w-4 h-4 text-slate-500 dark:text-slate-400" aria-hidden="true" />
              <span>Создать задачу</span>
            </button>

            <button
              type="button"
              onClick={() => {
                const target = mobileMenuNote;
                setMobileMenuNote(null);
                void handleToggleArchive(target);
              }}
              disabled={busyId === mobileMenuNote.id}
              className="w-full flex items-center gap-3 px-3 py-3 rounded-xl text-sm text-amber-700 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/40 cursor-pointer disabled:opacity-50"
            >
              {mobileMenuNote.isArchived ? (
                <ArchiveRestore className="w-4 h-4" aria-hidden="true" />
              ) : (
                <Archive className="w-4 h-4" aria-hidden="true" />
              )}
              <span>
                {mobileMenuNote.isArchived ? 'Вернуть из архива' : 'Отправить в архив'}
              </span>
            </button>
          </div>
        </div>
      )}

      {/* Add to Project Modal */}
      {projectModalNoteIds && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          onClick={closeProjectModal}
        >
          <div
            className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 sm:p-6 space-y-4 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Добавить в проект
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Выбрано: {formatNotesCount(projectModalNoteIds.length)}
                </p>
              </div>
              <button
                type="button"
                onClick={closeProjectModal}
                className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                aria-label="Закрыть"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {projects.length > 0 && (
              <div className="flex gap-1 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-lg">
                <button
                  type="button"
                  onClick={() => setCreatingProject(false)}
                  className={`flex-1 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                    !creatingProject
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Существующий
                </button>
                <button
                  type="button"
                  onClick={() => setCreatingProject(true)}
                  className={`flex-1 inline-flex items-center justify-center gap-1 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                    creatingProject
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Новый проект</span>
                </button>
              </div>
            )}

            {creatingProject ? (
              <div className="space-y-2">
                <label className="block text-xs text-slate-500 dark:text-slate-400">
                  Название нового проекта
                </label>
                <input
                  type="text"
                  autoFocus
                  value={newProjectName}
                  onChange={(e) => setNewProjectName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleAssignToProject();
                    }
                  }}
                  placeholder="Например: Ремонт кухни"
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2.5 text-sm text-slate-900 dark:text-slate-100"
                />
              </div>
            ) : (
              <div className="space-y-2.5">
                {projects.length > 6 && (
                  <div className="relative">
                    <Search
                      className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                      aria-hidden="true"
                    />
                    <input
                      type="text"
                      value={projectSearch}
                      onChange={(e) => setProjectSearch(e.target.value)}
                      placeholder="Поиск проекта…"
                      className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                  </div>
                )}

                <div className="max-h-60 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded-lg divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredProjects.length === 0 ? (
                    <p className="p-4 text-center text-xs text-slate-500 dark:text-slate-400">
                      Проекты не найдены.
                    </p>
                  ) : (
                    filteredProjects.map((project) => {
                      const active = targetProjectId === project.id;
                      return (
                        <button
                          key={project.id}
                          type="button"
                          onClick={() => setTargetProjectId(project.id)}
                          className={`w-full flex items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors cursor-pointer ${
                            active
                              ? 'bg-blue-50 dark:bg-blue-950/40'
                              : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <FolderKanban
                              className={`w-4 h-4 shrink-0 ${
                                active
                                  ? 'text-blue-600 dark:text-blue-400'
                                  : 'text-slate-400 dark:text-slate-500'
                              }`}
                              aria-hidden="true"
                            />
                            <div className="min-w-0">
                              <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                                {project.name}
                              </p>
                              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                                {PROJECT_STATUS_LABELS[project.status]}
                              </p>
                            </div>
                          </div>
                          {active && (
                            <Check className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                          )}
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={closeProjectModal}
                disabled={assignBusy}
                className="px-4 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 cursor-pointer"
              >
                Отмена
              </button>
              <button
                type="button"
                onClick={() => void handleAssignToProject()}
                disabled={
                  assignBusy ||
                  (creatingProject ? !newProjectName.trim() : !targetProjectId)
                }
                className="px-4 py-2 text-sm font-medium rounded-lg bg-slate-900 text-white dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-700 cursor-pointer disabled:opacity-50"
              >
                {assignBusy
                  ? 'Сохранение…'
                  : creatingProject
                    ? 'Создать и добавить'
                    : 'Добавить'}
              </button>
            </div>
          </div>
        </div>
      )}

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
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              <button
                type="button"
                onClick={() => void handleToggleArchive(editingNote)}
                disabled={busyId === editingNote.id}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-sm rounded-lg border border-amber-200 dark:border-amber-800/70 text-amber-700 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/40 cursor-pointer disabled:opacity-50"
              >
                {editingNote.isArchived ? (
                  <ArchiveRestore className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <Archive className="w-4 h-4" aria-hidden="true" />
                )}
                <span>{editingNote.isArchived ? 'Вернуть из архива' : 'В архив'}</span>
              </button>
              <div className="flex items-center gap-2">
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
        </div>
      )}
    </div>
  );
}
