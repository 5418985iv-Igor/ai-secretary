import OpenAI from 'openai';
import type { AskResult, DailyReviewData, NoteType, TaskPriority } from '../shared/types.ts';

const MODEL = 'gpt-6-luna';

function getClient(): OpenAI {
  const apiKey = process.env['OPENAI_API_KEY'];
  if (!apiKey) {
    throw new Error('Ключ OPENAI_API_KEY не настроен на сервере. Добавьте его в Settings → Secrets.');
  }
  return new OpenAI({ apiKey });
}

function handleOpenAIError(error: unknown): never {
  console.error('OpenAI API error:', error);
  const status =
    typeof error === 'object' && error !== null && 'status' in error
      ? Number((error as { status?: unknown }).status)
      : undefined;
  const msg = error instanceof Error ? error.message : String(error);

  if (status === 401 || status === 403 || msg.includes('Incorrect API key') || msg.includes('invalid_api_key')) {
    throw new Error('Проверьте ключ OPENAI_API_KEY в разделе Settings → Secrets.');
  }
  if (status === 429 || msg.includes('rate_limit') || msg.includes('insufficient_quota')) {
    throw new Error('Превышена квота или лимит запросов OpenAI API. Попробуйте повторить позже.');
  }
  if (status === 404 || msg.includes('model_not_found')) {
    throw new Error(`Модель ${MODEL} недоступна для указанного ключа OpenAI API.`);
  }
  throw new Error('Не удалось обработать запрос через OpenAI API. Попробуйте ещё раз.');
}

function parseContentJson<T>(raw: string | null | undefined): T {
  const trimmed = raw?.trim();
  if (!trimmed) {
    throw new Error('Пустой ответ от OpenAI API.');
  }
  return JSON.parse(trimmed) as T;
}

export interface AICaptureAnalysisItem {
  originalExcerpt: string;
  processedSummary: string;
  type: NoteType;
  category: string;
  tags: string[];
  hasConcreteAction: boolean;
  taskProposal: {
    title: string;
    description: string;
    priority: TaskPriority;
    dueDate: string | null;
  } | null;
  isDecision: boolean;
  decisionTitle: string | null;
  decisionDescription: string | null;
  projectSuggestion: {
    existingProjectId: number | null;
    newProjectName: string | null;
    reason: string;
  } | null;
}

export interface AICaptureAnalysisResponse {
  items: AICaptureAnalysisItem[];
  clarificationQuestion: string | null;
  secretaryComment: string;
}

export async function analyzeCaptureText(params: {
  rawText: string;
  todayIso: string;
  weekdayRu: string;
  categories: string[];
  existingProjects: { id: number; name: string; status: string; goal: string }[];
  recentNotes: { id: number; summary: string; category: string; type: string; projectId: number | null }[];
  activeTasks: { id: number; title: string; status: string; dueDate: string | null }[];
  locationLabel?: string | null;
}): Promise<AICaptureAnalysisResponse> {
  const client = getClient();

  const systemInstruction = `Ты — внимательный, точный персональный AI-секретарь («Мой AI-секретарь», система Second Brain).
Твоя задача: разобрать произвольное сообщение пользователя на русском языке и аккуратно структурировать его.

ЖЕЛЕЗНЫЕ ПРАВИЛА ПОВЕДЕНИЯ:
1. НИКОГДА не теряй исходный смысл и детали. В поле originalExcerpt сохраняй точную относящуюся к пункту часть исходного текста.
2. Если пользователь записал несколько разных мыслей в одном сообщении, выдели каждую как отдельный элемент в массиве items.
3. Определи type каждого элемента строго из списка: "thought", "idea", "task", "reminder", "decision", "fact", "event", "question".
4. Выбери category строго из переданного списка категорий (если ни одна не подходит, выбери ближайшую). Добавь 1–4 релевантных тега (строчными буквами, без #).
5. НЕ превращай каждую мысль в задачу! Ставь hasConcreteAction=true и заполняй taskProposal ТОЛЬКО если есть конкретное действие, которое нужно выполнить (позвонить, купить, изучить, подготовить, написать, проверить, внедрить). Например, «Интересная статья про AI» или «Обсуждали с директором складской учёт» без действия — это НЕ задача.
6. НИКОГДА не придумывай сроки! Если дата или день недели явно НЕ указаны в тексте пользователя, dueDate ОБЯЗАТЕЛЬНО должен быть null. Если указаны относительно (сегодня, завтра, в пятницу, на следующей неделе и т.п.), вычисли точную дату в формате YYYY-MM-DD относительно сегодняшней даты (${params.todayIso}, ${params.weekdayRu}).
7. Не предлагай дубликаты задач, уже присутствующих в activeTasks, если смысл явно совпадает — лучше отметь это в secretaryComment.
8. Связь с проектами: проверяй список existingProjects. Если запись явно относится к существующему проекту, укажи existingProjectId и объясни reason. Если 2+ мысли или новая идея тянут на новый проект, укажи existingProjectId=null и newProjectName с коротким ясным названием. НЕ выдумывай связи без оснований.
9. Если формулировка действительно неоднозначна (например, неясно кого именно набрать или какой конкретный шаг имеется в виду), задай ОДИН короткий уточняющий вопрос в clarificationQuestion. Если всё понятно — верни null. Не перегружай пользователя вопросами!
10. secretaryComment — одна спокойная, деловая фраза на русском языке о том, что ты выделил и организовал (без воды, восклицаний и канцелярита).`;

  const contextPayload = {
    today: params.todayIso,
    weekday: params.weekdayRu,
    location: params.locationLabel || null,
    availableCategories: params.categories,
    existingProjects: params.existingProjects.slice(0, 30),
    recentNotes: params.recentNotes.slice(0, 20),
    activeTasks: params.activeTasks.slice(0, 30),
    userMessage: params.rawText,
  };

  try {
    const completion = await client.chat.completions.create({
      model: MODEL,
      reasoning_effort: 'low',
      store: false,
      messages: [
        { role: 'developer', content: systemInstruction },
        { role: 'user', content: JSON.stringify(contextPayload, null, 2) },
      ],
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'capture_analysis',
          strict: true,
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              secretaryComment: { type: 'string' },
              clarificationQuestion: { type: ['string', 'null'] },
              items: {
                type: 'array',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    originalExcerpt: { type: 'string' },
                    processedSummary: { type: 'string' },
                    type: {
                      type: 'string',
                      enum: ['thought', 'idea', 'task', 'reminder', 'decision', 'fact', 'event', 'question'],
                    },
                    category: { type: 'string' },
                    tags: { type: 'array', items: { type: 'string' } },
                    hasConcreteAction: { type: 'boolean' },
                    taskProposal: {
                      anyOf: [
                        {
                          type: 'object',
                          additionalProperties: false,
                          properties: {
                            title: { type: 'string' },
                            description: { type: 'string' },
                            priority: { type: 'string', enum: ['low', 'normal', 'high', 'critical'] },
                            dueDate: { type: ['string', 'null'] },
                          },
                          required: ['title', 'description', 'priority', 'dueDate'],
                        },
                        { type: 'null' },
                      ],
                    },
                    isDecision: { type: 'boolean' },
                    decisionTitle: { type: ['string', 'null'] },
                    decisionDescription: { type: ['string', 'null'] },
                    projectSuggestion: {
                      anyOf: [
                        {
                          type: 'object',
                          additionalProperties: false,
                          properties: {
                            existingProjectId: { type: ['integer', 'null'] },
                            newProjectName: { type: ['string', 'null'] },
                            reason: { type: 'string' },
                          },
                          required: ['existingProjectId', 'newProjectName', 'reason'],
                        },
                        { type: 'null' },
                      ],
                    },
                  },
                  required: [
                    'originalExcerpt',
                    'processedSummary',
                    'type',
                    'category',
                    'tags',
                    'hasConcreteAction',
                    'taskProposal',
                    'isDecision',
                    'decisionTitle',
                    'decisionDescription',
                    'projectSuggestion',
                  ],
                },
              },
            },
            required: ['secretaryComment', 'clarificationQuestion', 'items'],
          },
        },
      },
    });

    return parseContentJson<AICaptureAnalysisResponse>(completion.choices[0]?.message?.content);
  } catch (error) {
    handleOpenAIError(error);
  }
}

export async function answerKnowledgeQuery(params: {
  question: string;
  todayIso: string;
  projects: { id: number; name: string; status: string; goal: string; description: string }[];
  notes: { id: number; originalText: string; summary: string; type: string; category: string; tags: string[]; projectId: number | null; createdAt: string }[];
  tasks: { id: number; title: string; description: string; status: string; priority: string; dueDate: string | null; projectId: number | null; createdAt: string }[];
  decisions: { id: number; title: string; description: string; projectId: number | null; createdAt: string }[];
}): Promise<AskResult> {
  const client = getClient();

  const systemInstruction = `Ты — интеллектуальный поиск по личной базе знаний пользователя «Мой AI-секретарь».
Сегодняшняя дата: ${params.todayIso}.
Отвечай на русском языке, строго опираясь ТОЛЬКО на предоставленные данные из базы пользователя.
ЗАПРЕЩЕНО выдумывать факты, даты, задачи, решения или детали, которых нет в переданных записях.
Если информации по вопросу недостаточно или ничего не найдено — честно так и скажи и укажи, что именно отсутствует.
В поле citations укажи точные id и kind ("note" | "task" | "project" | "decision") тех записей, на которые ты ссылаешься.
В ответе answer давай структурированный, понятный, краткий и полезный разбор с датами, статусами и сроками, если они есть.`;

  const contextPayload = {
    today: params.todayIso,
    question: params.question,
    database: {
      projects: params.projects.slice(0, 60),
      notes: params.notes.slice(0, 120),
      tasks: params.tasks.slice(0, 120),
      decisions: params.decisions.slice(0, 80),
    },
  };

  try {
    const completion = await client.chat.completions.create({
      model: MODEL,
      reasoning_effort: 'low',
      store: false,
      messages: [
        { role: 'developer', content: systemInstruction },
        { role: 'user', content: JSON.stringify(contextPayload) },
      ],
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'knowledge_query_answer',
          strict: true,
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              answer: { type: 'string' },
              foundCount: { type: 'integer' },
              citations: {
                type: 'array',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    kind: { type: 'string', enum: ['note', 'task', 'project', 'decision'] },
                    id: { type: 'integer' },
                    title: { type: 'string' },
                    excerpt: { type: 'string' },
                    createdAt: { type: ['string', 'null'] },
                  },
                  required: ['kind', 'id', 'title', 'excerpt', 'createdAt'],
                },
              },
            },
            required: ['answer', 'foundCount', 'citations'],
          },
        },
      },
    });

    const parsed = parseContentJson<{
      answer: string;
      foundCount: number;
      citations: {
        kind: 'note' | 'task' | 'project' | 'decision';
        id: number;
        title: string;
        excerpt: string;
        createdAt: string | null;
      }[];
    }>(completion.choices[0]?.message?.content);

    return {
      answer: parsed.answer,
      foundCount: parsed.foundCount,
      citations: parsed.citations.map((c) => ({
        kind: c.kind,
        id: c.id,
        title: c.title,
        excerpt: c.excerpt,
        createdAt: c.createdAt ?? undefined,
      })),
    };
  } catch (error) {
    handleOpenAIError(error);
  }
}

export async function generateDailySummary(params: {
  todayIso: string;
  completedToday: { id: number; title: string; category: string }[];
  dueToday: { id: number; title: string; status: string; priority: string; dueDate: string | null }[];
  overdueTasks: { id: number; title: string; status: string; priority: string; dueDate: string | null }[];
  openTasks: { id: number; title: string; status: string; priority: string; dueDate: string | null }[];
  todayNotes: { id: number; summary: string; type: string; category: string }[];
  todayDecisions: { id: number; title: string; description: string }[];
}): Promise<DailyReviewData> {
  const client = getClient();

  const systemInstruction = `Ты — персональный AI-секретарь, подводящий спокойные и практичные итоги дня (${params.todayIso}) на русском языке.
Опирайся строго на переданные данные, ничего не выдумывай.
Если каких-то данных за сегодня нет (например, нет завершённых задач), так и напиши коротко, не придумывай достижения.
Сформируй:
- narrative: краткое резюме дня (2–3 предложения).
- done: что сделано.
- remaining: что осталось незавершённым.
- decisions: какие решения приняты.
- rescheduleSuggestions: какие просроченные или перегруженные задачи стоит перенести и почему (с опциональной suggestedDate YYYY-MM-DD).
- tomorrowFocus: 2–4 конкретных приоритета, на что обратить внимание завтра.`;

  try {
    const completion = await client.chat.completions.create({
      model: MODEL,
      reasoning_effort: 'low',
      store: false,
      messages: [
        { role: 'developer', content: systemInstruction },
        { role: 'user', content: JSON.stringify(params) },
      ],
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'daily_summary',
          strict: true,
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              narrative: { type: 'string' },
              done: { type: 'array', items: { type: 'string' } },
              remaining: { type: 'array', items: { type: 'string' } },
              decisions: { type: 'array', items: { type: 'string' } },
              rescheduleSuggestions: {
                type: 'array',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    taskId: { type: ['integer', 'null'] },
                    title: { type: 'string' },
                    reason: { type: 'string' },
                    suggestedDate: { type: ['string', 'null'] },
                  },
                  required: ['taskId', 'title', 'reason', 'suggestedDate'],
                },
              },
              tomorrowFocus: { type: 'array', items: { type: 'string' } },
            },
            required: ['narrative', 'done', 'remaining', 'decisions', 'rescheduleSuggestions', 'tomorrowFocus'],
          },
        },
      },
    });

    const parsed = parseContentJson<{
      narrative: string;
      done: string[];
      remaining: string[];
      decisions: string[];
      rescheduleSuggestions: {
        taskId: number | null;
        title: string;
        reason: string;
        suggestedDate: string | null;
      }[];
      tomorrowFocus: string[];
    }>(completion.choices[0]?.message?.content);

    return {
      narrative: parsed.narrative,
      done: parsed.done,
      remaining: parsed.remaining,
      decisions: parsed.decisions,
      rescheduleSuggestions: parsed.rescheduleSuggestions.map((s) => ({
        taskId: s.taskId ?? undefined,
        title: s.title,
        reason: s.reason,
        suggestedDate: s.suggestedDate ?? undefined,
      })),
      tomorrowFocus: parsed.tomorrowFocus,
    };
  } catch (error) {
    handleOpenAIError(error);
  }
}
