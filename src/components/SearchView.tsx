import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Loader2, Mic, MicOff, Search } from 'lucide-react';
import { api } from '../lib/api';
import { AIErrorNotice, extractAIError, type AIErrorState } from './AIErrorNotice';
import {
  formatDateTimeRu,
  getSpeechRecognitionCtor,
  type BrowserSpeechRecognition,
} from '../lib/utils';
import type {
  AskCitation,
  AskResult,
  DecisionRecord,
  NoteRecord,
  ProjectRecord,
  TaskRecord,
} from '../shared/types';

interface SearchViewProps {
  notes: NoteRecord[];
  tasks: TaskRecord[];
  projects: ProjectRecord[];
  decisions: DecisionRecord[];
  onOpenCitation: (citation: AskCitation) => void;
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

const SAMPLE_QUESTIONS = [
  'Что я планировал сделать по проекту AI для 1С?',
  'Какие идеи по автоматизации продаж я записывал?',
  'Какие задачи у меня просрочены?',
  'Какие проекты сейчас находятся в работе?',
  'Какие решения я принимал по серверной инфраструктуре?',
];

const KIND_LABELS: Record<AskCitation['kind'], string> = {
  note: 'Запись',
  task: 'Задача',
  project: 'Проект',
  decision: 'Решение',
};

export function SearchView({
  notes,
  tasks,
  projects,
  decisions,
  onOpenCitation,
  onToast,
}: SearchViewProps) {
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [speechError, setSpeechError] = useState<string | null>(null);
  const [result, setResult] = useState<AskResult | null>(null);
  const [error, setError] = useState<AIErrorState | null>(null);

  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const baseTextRef = useRef('');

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
    baseTextRef.current = question ? `${question.trim()} ` : '';

    recognition.onresult = (event) => {
      let transcript = '';
      for (let i = 0; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript;
      }
      setQuestion(baseTextRef.current + transcript.trimStart());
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

  const handleAsk = async (qOverride?: string) => {
    const q = (qOverride ?? question).trim();
    if (q.length < 2) return;
    if (isListening) {
      recognitionRef.current?.stop();
      setIsListening(false);
    }
    setSpeechError(null);
    setQuestion(q);
    setBusy(true);
    setError(null);
    try {
      const res = await api.ask(q);
      setResult(res);
    } catch (err) {
      const parsed = extractAIError(err, 'Ошибка поиска по базе.');
      setError(parsed);
      onToast(parsed.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  // Instant local keyword matches alongside AI answer
  const localTerm = question.trim().toLowerCase();
  const localMatches =
    localTerm.length >= 2
      ? [
          ...notes
            .filter(
              (n) =>
                n.processedSummary.toLowerCase().includes(localTerm) ||
                n.originalText.toLowerCase().includes(localTerm) ||
                n.tags.some((t) => t.toLowerCase().includes(localTerm)),
            )
            .slice(0, 4)
            .map((n) => ({ kind: 'note' as const, id: n.id, title: n.processedSummary, excerpt: n.originalText })),
          ...tasks
            .filter((t) => t.title.toLowerCase().includes(localTerm))
            .slice(0, 4)
            .map((t) => ({ kind: 'task' as const, id: t.id, title: t.title, excerpt: t.description })),
          ...projects
            .filter((p) => p.name.toLowerCase().includes(localTerm))
            .slice(0, 3)
            .map((p) => ({ kind: 'project' as const, id: p.id, title: p.name, excerpt: p.goal || p.description })),
          ...decisions
            .filter((d) => d.title.toLowerCase().includes(localTerm))
            .slice(0, 3)
            .map((d) => ({ kind: 'decision' as const, id: d.id, title: d.title, excerpt: d.description })),
        ]
      : [];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          Интеллектуальный поиск
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
          Задайте вопрос обычным языком. Ответ строится строго по вашей базе со ссылками на источники.
        </p>
      </div>

      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 sm:p-6 space-y-4">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleAsk();
          }}
          className="flex flex-col sm:flex-row gap-3"
        >
          <div className="relative flex-1">
            <Search
              className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="text"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Спросите о своих задачах, идеях, проектах или решениях…"
              className="w-full pl-10 pr-4 py-3 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:border-blue-600 focus:outline-none focus:ring-1 focus:ring-blue-600"
            />
          </div>
          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={toggleVoice}
              title={speechSupported ? 'Диктовать голосом' : 'Голосовой ввод не поддерживается'}
              className={`inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-lg text-sm font-medium border transition-colors min-h-[44px] whitespace-nowrap cursor-pointer ${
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
              type="submit"
              disabled={busy || question.trim().length < 2}
              className="flex-1 sm:flex-none inline-flex items-center justify-center gap-2 px-5 py-3 rounded-lg text-sm font-medium bg-slate-900 text-white dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-700 disabled:opacity-50 cursor-pointer whitespace-nowrap min-h-[44px]"
            >
              {busy ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  <span>Ищу…</span>
                </>
              ) : (
                <span>Найти</span>
              )}
            </button>
          </div>
        </form>

        {speechError && (
          <p className="text-xs text-amber-700 dark:text-amber-400" role="alert">
            {speechError}
          </p>
        )}

        <div className="flex flex-wrap gap-2">
          {SAMPLE_QUESTIONS.map((q) => (
            <button
              key={q}
              type="button"
              onClick={() => void handleAsk(q)}
              className="text-xs px-3 py-1.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors cursor-pointer"
            >
              {q}
            </button>
          ))}
        </div>

        {error && <AIErrorNotice error={error} />}
      </section>

      {result && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
          <div>
            <div className="flex items-center justify-between mb-2">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Ответ по вашей базе знаний
              </h2>
              <span className="text-xs text-slate-500 font-mono tabular-nums">
                Источников: {result.citations.length}
              </span>
            </div>
            <div className="text-sm leading-relaxed text-slate-800 dark:text-slate-200 whitespace-pre-wrap">
              {result.answer}
            </div>
          </div>

          {result.citations.length > 0 && (
            <div className="pt-4 border-t border-slate-100 dark:border-slate-800">
              <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-3">
                Ссылки на исходные записи
              </h3>
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {result.citations.map((cit) => (
                  <button
                    key={`${cit.kind}-${cit.id}`}
                    type="button"
                    onClick={() => onOpenCitation(cit)}
                    className="w-full py-3 first:pt-0 last:pb-0 flex items-start justify-between gap-3 text-left hover:opacity-80 cursor-pointer"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                        {cit.title}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 line-clamp-2">
                        {cit.excerpt}
                      </p>
                      <p className="text-xs text-slate-400 mt-1 font-mono tabular-nums">
                        {KIND_LABELS[cit.kind]} #{cit.id}
                        {cit.createdAt ? ` · ${formatDateTimeRu(cit.createdAt)}` : ''}
                      </p>
                    </div>
                    <ArrowUpRight className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" aria-hidden="true" />
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {localMatches.length > 0 && !result && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-3">
            Быстрые совпадения ({localMatches.length})
          </h3>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {localMatches.map((m) => (
              <button
                key={`${m.kind}-${m.id}`}
                type="button"
                onClick={() => onOpenCitation(m)}
                className="w-full py-2.5 text-left flex items-center justify-between gap-3 hover:opacity-80 cursor-pointer"
              >
                <div className="min-w-0">
                  <p className="text-sm text-slate-900 dark:text-slate-100 truncate">{m.title}</p>
                  <p className="text-xs text-slate-500">{KIND_LABELS[m.kind]}</p>
                </div>
                <ArrowUpRight className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
