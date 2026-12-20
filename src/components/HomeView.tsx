import { useEffect, useRef, useState } from 'react';
import {
  Check,
  FolderPlus,
  Loader2,
  MapPin,
  Mic,
  MicOff,
  Save,
  Send,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { AIErrorNotice, extractAIError, type AIErrorState } from './AIErrorNotice';
import {
  formatDateRu,
  formatDateTimeRu,
  formatFullDateTodayRu,
  getGreetingRu,
  getSpeechRecognitionCtor,
  isTaskActive,
  isTaskOverdue,
  requestBrowserGeolocation,
  type BrowserSpeechRecognition,
  type GeoSnapshot,
} from '../lib/utils';
import {
  NOTE_TYPE_LABELS,
  TASK_PRIORITY_LABELS,
  type CaptureResult,
  type CategoryRecord,
  type NoteRecord,
  type ProjectRecord,
  type ProposedProjectLink,
  type ProposedTask,
  type TaskPriority,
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

const EXAMPLE_PROMPTS = [
  'Нужно подумать над внедрением AI в отдел продаж',
  'Есть идея сделать Telegram-бота для контроля остатков. Не забыть в пятницу позвонить поставщику.',
  'Сегодня обсуждали с директором переход на новую систему складского учёта',
  'Нужно изучить возможности интеграции 1С с Asterisk',
];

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
  const [inputText, setInputText] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [isSavingRaw, setIsSavingRaw] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [speechError, setSpeechError] = useState<string | null>(null);
  const [useLocation, setUseLocation] = useState(user.settings.autoGeolocation);
  const [geoSnapshot, setGeoSnapshot] = useState<GeoSnapshot | null>(null);
  const [captureResult, setCaptureResult] = useState<CaptureResult | null>(null);
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [clarificationReply, setClarificationReply] = useState('');
  const [captureError, setCaptureError] = useState<AIErrorState | null>(null);

  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const baseTextRef = useRef('');

  useEffect(() => {
    setUseLocation(user.settings.autoGeolocation);
  }, [user.settings.autoGeolocation]);

  useEffect(() => {
    return () => {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          // ignore
        }
      }
    };
  }, []);

  const speechSupported = Boolean(getSpeechRecognitionCtor());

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

  const recentNotes = notes.slice(0, 5);

  const toggleVoice = () => {
    setSpeechError(null);
    if (isListening) {
      recognitionRef.current?.stop();
      setIsListening(false);
      return;
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setSpeechError('Голосовой ввод не поддерживается в этом браузере. Используйте ввод с клавиатуры.');
      return;
    }

    const recognition = new Ctor();
    recognition.lang = 'ru-RU';
    recognition.continuous = true;
    recognition.interimResults = true;
    baseTextRef.current = inputText ? `${inputText.trim()} ` : '';

    recognition.onresult = (event) => {
      let transcript = '';
      for (let i = 0; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript;
      }
      setInputText(baseTextRef.current + transcript.trimStart());
    };

    recognition.onerror = (event) => {
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        setSpeechError('Доступ к микрофону запрещён. Разрешите его в настройках браузера.');
      } else if (event.error !== 'no-speech') {
        setSpeechError('Не удалось распознать речь. Попробуйте ещё раз.');
      }
      setIsListening(false);
    };

    recognition.onend = () => {
      setIsListening(false);
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
      setIsListening(true);
    } catch {
      setSpeechError('Не удалось запустить микрофон.');
      setIsListening(false);
    }
  };

  const resolveGeoIfEnabled = async (): Promise<GeoSnapshot | null> => {
    if (!useLocation) return null;
    if (geoSnapshot) return geoSnapshot;
    const snap = await requestBrowserGeolocation(4500);
    if (snap) setGeoSnapshot(snap);
    return snap;
  };

  const handleProcess = async (textOverride?: string) => {
    const textToSend = (textOverride ?? inputText).trim();
    if (textToSend.length < 2) {
      setCaptureError({ message: 'Введите или продиктуйте хотя бы пару слов.' });
      return;
    }
    if (isListening) {
      recognitionRef.current?.stop();
      setIsListening(false);
    }
    setCaptureError(null);
    setIsProcessing(true);
    try {
      const geo = await resolveGeoIfEnabled();
      const result = await api.captureThought({
        text: textToSend,
        latitude: geo?.latitude ?? null,
        longitude: geo?.longitude ?? null,
        locationLabel: geo?.locationLabel ?? null,
      });
      setCaptureResult(result);
      setInputText('');
      setClarificationReply('');
      await onRefresh();
      if (result.savedNotes.length > 0) {
        onToast(`Сохранено записей в базу: ${result.savedNotes.length}`, 'success');
      } else if (result.skippedDuplicates.length > 0) {
        onToast('Похожая запись уже есть в базе — дубликат не создан.', 'info');
      }
    } catch (err) {
      const parsed = extractAIError(err, 'Ошибка обработки.');
      setCaptureError(parsed);
      onToast(parsed.message, 'error');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleSaveRaw = async () => {
    const textToSend = inputText.trim();
    if (!textToSend) return;
    if (isListening) {
      recognitionRef.current?.stop();
      setIsListening(false);
    }
    setCaptureError(null);
    setIsSavingRaw(true);
    try {
      const geo = await resolveGeoIfEnabled();
      const created = await api.createNote({
        originalText: textToSend,
        processedSummary: textToSend.slice(0, 180),
        type: 'thought',
        category: user.settings.defaultCategory || 'Работа',
        latitude: geo?.latitude ?? null,
        longitude: geo?.longitude ?? null,
        locationLabel: geo?.locationLabel ?? null,
      });
      setInputText('');
      await onRefresh();
      if (created.matchedProjectName) {
        onToast(`Сохранено в проект «${created.matchedProjectName}».`, 'success');
      } else if (created.unmatchedDirective) {
        onToast(
          created.unmatchedProjectHint
            ? `Проект «${created.unmatchedProjectHint}» не найден — заметка сохранена без проекта.`
            : 'Указанный проект не найден — заметка сохранена без проекта.',
          'info',
        );
      } else {
        onToast('Мысль сохранена в базу данных.', 'success');
      }
    } catch (err) {
      const parsed = extractAIError(err, 'Не удалось сохранить запись.');
      setCaptureError(parsed);
      onToast(parsed.message, 'error');
    } finally {
      setIsSavingRaw(false);
    }
  };

  const handleConfirmTask = async (task: ProposedTask) => {
    try {
      await api.createTask({
        title: task.title,
        description: task.description,
        priority: task.priority,
        dueDate: task.dueDate,
        category: task.category,
        projectId: task.projectId,
        sourceNoteId: task.sourceNoteId,
        skipDuplicateCheck: Boolean(task.duplicateWarning),
      });
      setCaptureResult((prev) =>
        prev ? { ...prev, proposedTasks: prev.proposedTasks.filter((t) => t.tempId !== task.tempId) } : null,
      );
      setEditingTaskId(null);
      await onRefresh();
      onToast(`Задача «${task.title}» сохранена в базу.`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Ошибка сохранения задачи.', 'error');
    }
  };

  const handleDismissTask = (tempId: string) => {
    setCaptureResult((prev) =>
      prev ? { ...prev, proposedTasks: prev.proposedTasks.filter((t) => t.tempId !== tempId) } : null,
    );
  };

  const handleUpdateProposedTask = (tempId: string, patch: Partial<ProposedTask>) => {
    setCaptureResult((prev) =>
      prev
        ? {
            ...prev,
            proposedTasks: prev.proposedTasks.map((t) => (t.tempId === tempId ? { ...t, ...patch } : t)),
          }
        : null,
    );
  };

  const handleApplyProjectLink = async (link: ProposedProjectLink) => {
    try {
      const targetProjectId = link.existingProjectId;
      if (!targetProjectId) {
        return;
      }
      await api.linkNoteToProject(targetProjectId, link.noteId);
      // Also pre-assign project to any proposed tasks from this note
      setCaptureResult((prev) =>
        prev
          ? {
              ...prev,
              proposedProjectLinks: prev.proposedProjectLinks.filter((l) => l.noteId !== link.noteId),
              proposedTasks: prev.proposedTasks.map((t) =>
                t.sourceNoteId === link.noteId ? { ...t, projectId: targetProjectId } : t,
              ),
            }
          : null,
      );
      await onRefresh();
      onToast('Запись связана с проектом.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Не удалось связать с проектом.', 'error');
    }
  };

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

  const handleClarificationSubmit = async () => {
    if (!clarificationReply.trim()) return;
    await handleProcess(clarificationReply.trim());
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
        {geoSnapshot && useLocation && (
          <div className="inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            <MapPin className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{geoSnapshot.locationLabel}</span>
          </div>
        )}
      </div>

      {/* Primary Capture Area */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 sm:p-6">
        <label htmlFor="thought-capture" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-3">
          Запишите мысль, идею, задачу или несколько дел сразу
        </label>
        <textarea
          id="thought-capture"
          value={inputText}
          onChange={(e) => {
            setInputText(e.target.value);
            if (captureError) setCaptureError(null);
          }}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              void handleProcess();
            }
          }}
          rows={4}
          placeholder="Например: «Есть идея сделать Telegram-бота для контроля остатков. Не забыть в пятницу позвонить поставщику.»"
          className="w-full resize-y min-h-[120px] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-4 py-3 text-base leading-relaxed text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-blue-600 focus:outline-none focus:ring-1 focus:ring-blue-600"
        />

        {speechError && (
          <p className="mt-2 text-xs text-amber-700 dark:text-amber-400" role="alert">
            {speechError}
          </p>
        )}
        {captureError && (
          <AIErrorNotice error={captureError} className="mt-2.5" />
        )}

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={toggleVoice}
              title={speechSupported ? 'Диктовать голосом' : 'Голосовой ввод не поддерживается'}
              className={`inline-flex items-center gap-2 px-3.5 py-2.5 rounded-lg text-sm font-medium border transition-colors min-h-[44px] whitespace-nowrap cursor-pointer ${
                isListening
                  ? 'bg-red-50 border-red-300 text-red-700 dark:bg-red-950/60 dark:border-red-800 dark:text-red-300'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50 dark:bg-slate-900 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800'
              }`}
            >
              {isListening ? (
                <>
                  <MicOff className="w-4 h-4" aria-hidden="true" />
                  <span>Остановить диктовку</span>
                </>
              ) : (
                <>
                  <Mic className="w-4 h-4" aria-hidden="true" />
                  <span>Диктовать</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => setUseLocation((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-2.5 rounded-lg text-xs font-medium border transition-colors min-h-[44px] whitespace-nowrap cursor-pointer ${
                useLocation
                  ? 'bg-slate-100 border-slate-300 text-slate-800 dark:bg-slate-800 dark:border-slate-600 dark:text-slate-200'
                  : 'bg-transparent border-slate-200 text-slate-500 hover:text-slate-700 dark:border-slate-700 dark:text-slate-400'
              }`}
            >
              <MapPin className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{useLocation ? 'Гео: вкл' : 'Гео: выкл'}</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 ml-auto">
            <button
              type="button"
              onClick={handleSaveRaw}
              disabled={!inputText.trim() || isProcessing || isSavingRaw}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-45 transition-colors min-h-[44px] whitespace-nowrap cursor-pointer"
            >
              <Save className="w-4 h-4" aria-hidden="true" />
              <span>{isSavingRaw ? 'Сохранение…' : 'Сохранить как есть'}</span>
            </button>

            <button
              type="button"
              onClick={() => void handleProcess()}
              disabled={isProcessing || isSavingRaw}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg text-sm font-medium text-white bg-slate-900 dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-700 disabled:opacity-55 transition-colors min-h-[44px] whitespace-nowrap cursor-pointer"
            >
              {isProcessing ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  <span>Обрабатываю…</span>
                </>
              ) : (
                <>
                  <Send className="w-4 h-4" aria-hidden="true" />
                  <span>Обработать</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Quick example prompts */}
        {!captureResult && notes.length < 3 && (
          <div className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-wrap gap-2">
            <span className="text-xs text-slate-400 dark:text-slate-500 self-center mr-1">Примеры:</span>
            {EXAMPLE_PROMPTS.map((sample) => (
              <button
                key={sample}
                type="button"
                onClick={() => setInputText(sample)}
                className="text-xs text-left px-2.5 py-1.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors cursor-pointer"
              >
                {sample.length > 52 ? `${sample.slice(0, 52)}…` : sample}
              </button>
            ))}
          </div>
        )}
      </section>

      {/* AI Processing Result Panel */}
      {captureResult && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 sm:p-6 space-y-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Результат обработки
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">
                {captureResult.secretaryComment}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setCaptureResult(null)}
              className="p-2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 rounded-lg cursor-pointer"
              aria-label="Скрыть результат"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {captureResult.skippedDuplicates.length > 0 && (
            <div className="text-sm text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 px-4 py-3 rounded-lg">
              Пропущено дубликатов: {captureResult.skippedDuplicates.length}. Повторная запись не создана.
            </div>
          )}

          {/* Saved Notes */}
          {captureResult.savedNotes.length > 0 && (
            <div>
              <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-3">
                Сохранено в базу данных ({captureResult.savedNotes.length})
              </h3>
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {captureResult.savedNotes.map((n) => (
                  <div key={n.id} className="py-3 first:pt-0 last:pb-0">
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                      {n.processedSummary}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                      Исходник: «{n.originalText}»
                    </p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                      <span>{NOTE_TYPE_LABELS[n.type]}</span>
                      <span aria-hidden="true">·</span>
                      <span>{n.category}</span>
                      {projectNameById(n.projectId) && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-medium text-blue-700 dark:text-blue-400">
                            Проект: {projectNameById(n.projectId)}
                          </span>
                        </>
                      )}
                      {n.tags.length > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{n.tags.map((t) => `#${t}`).join(' ')}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{formatDateTimeRu(n.createdAt)}</span>
                      {n.locationLabel && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">{n.locationLabel}</span>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Proposed Tasks requiring confirmation / edit */}
          {captureResult.proposedTasks.length > 0 && (
            <div className="pt-4 border-t border-slate-100 dark:border-slate-800">
              <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-3">
                Предложенные задачи — подтвердите или отредактируйте
              </h3>
              <div className="space-y-3">
                {captureResult.proposedTasks.map((pt) => {
                  const isEditing = editingTaskId === pt.tempId;
                  return (
                    <div
                      key={pt.tempId}
                      className="rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-4 space-y-3"
                    >
                      {pt.duplicateWarning && (
                        <p className="text-xs text-amber-700 dark:text-amber-400">
                          {pt.duplicateWarning}
                        </p>
                      )}
                      {isEditing ? (
                        <div className="space-y-3">
                          <input
                            type="text"
                            value={pt.title}
                            onChange={(e) => handleUpdateProposedTask(pt.tempId, { title: e.target.value })}
                            className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                          />
                          <textarea
                            rows={2}
                            value={pt.description}
                            onChange={(e) =>
                              handleUpdateProposedTask(pt.tempId, { description: e.target.value })
                            }
                            className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                          />
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                            <select
                              value={pt.priority}
                              onChange={(e) =>
                                handleUpdateProposedTask(pt.tempId, {
                                  priority: e.target.value as TaskPriority,
                                })
                              }
                              className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                            >
                              {Object.entries(TASK_PRIORITY_LABELS).map(([k, label]) => (
                                <option key={k} value={k}>
                                  {label}
                                </option>
                              ))}
                            </select>
                            <input
                              type="date"
                              value={pt.dueDate ?? ''}
                              onChange={(e) =>
                                handleUpdateProposedTask(pt.tempId, { dueDate: e.target.value || null })
                              }
                              className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                            />
                            <select
                              value={pt.category}
                              onChange={(e) =>
                                handleUpdateProposedTask(pt.tempId, { category: e.target.value })
                              }
                              className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
                            >
                              {categories.map((c) => (
                                <option key={c.id} value={c.name}>
                                  {c.name}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                      ) : (
                        <div>
                          <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                            {pt.title}
                          </p>
                          {pt.description && (
                            <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                              {pt.description}
                            </p>
                          )}
                          <div className="mt-2 flex flex-wrap gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                            <span>Приоритет: {TASK_PRIORITY_LABELS[pt.priority]}</span>
                            <span aria-hidden="true">·</span>
                            <span>
                              Срок: {pt.dueDate ? formatDateRu(pt.dueDate) : 'не указан'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{pt.category}</span>
                            {projectNameById(pt.projectId) && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>Проект: {projectNameById(pt.projectId)}</span>
                              </>
                            )}
                          </div>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleConfirmTask(pt)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-slate-900 text-white dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-700 transition-colors cursor-pointer min-h-[36px]"
                        >
                          <Check className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Создать задачу</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingTaskId(isEditing ? null : pt.tempId)}
                          className="px-3.5 py-2 rounded-lg text-xs font-medium border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800 transition-colors cursor-pointer min-h-[36px]"
                        >
                          {isEditing ? 'Готово' : 'Редактировать'}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDismissTask(pt.tempId)}
                          className="px-3 py-2 rounded-lg text-xs font-medium text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 transition-colors cursor-pointer min-h-[36px]"
                        >
                          Пропустить
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Proposed Project Links (existing projects only) */}
          {captureResult.proposedProjectLinks.some((l) => l.existingProjectId && l.existingProjectName) && (
            <div className="pt-4 border-t border-slate-100 dark:border-slate-800">
              <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-3">
                Предложение связать с существующим проектом
              </h3>
              <div className="space-y-2.5">
                {captureResult.proposedProjectLinks
                  .filter((link) => link.existingProjectId && link.existingProjectName)
                  .map((link) => (
                    <div
                      key={`${link.noteId}-${link.existingProjectId}`}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 px-4 py-3"
                    >
                      <div className="text-sm">
                        <p className="font-medium text-slate-900 dark:text-slate-100">
                          {`Связать с проектом «${link.existingProjectName}»`}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          {link.reason}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleApplyProjectLink(link)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <FolderPlus className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Связать</span>
                      </button>
                    </div>
                  ))}
              </div>
            </div>
          )}

          {/* At most one clarifying question */}
          {captureResult.clarificationQuestion && (
            <div className="pt-4 border-t border-slate-100 dark:border-slate-800">
              <p className="text-sm font-medium text-slate-900 dark:text-slate-100 mb-2">
                Уточняющий вопрос: {captureResult.clarificationQuestion}
              </p>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={clarificationReply}
                  onChange={(e) => setClarificationReply(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleClarificationSubmit();
                    }
                  }}
                  placeholder="Ваш ответ…"
                  className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                />
                <button
                  type="button"
                  onClick={() => void handleClarificationSubmit()}
                  disabled={!clarificationReply.trim() || isProcessing}
                  className="px-4 py-2 rounded-lg text-xs font-medium bg-slate-900 text-white dark:bg-blue-600 hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                >
                  Уточнить
                </button>
              </div>
            </div>
          )}
        </section>
      )}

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
            {notes.length}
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
