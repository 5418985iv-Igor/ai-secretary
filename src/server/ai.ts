import OpenAI, {
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
  APIUserAbortError,
} from 'openai';
import { z } from 'zod';
import type { AIErrorDetails, AskResult, DailyReviewData, NoteType, TaskPriority } from '../shared/types.ts';

const DEFAULT_LITELLM_BASE_URL = 'https://ai-gateway.vivonline.ru/v1';
const DEFAULT_LITELLM_MODEL = 'deepseek-chat';

export class AIServiceError extends Error {
  code: string;
  details: AIErrorDetails;

  constructor(message: string, code: string, details: AIErrorDetails) {
    super(message);
    this.name = 'AIServiceError';
    this.code = code;
    this.details = details;
  }
}

function getLiteLLMBaseUrl(): string {
  const raw = process.env['LITELLM_BASE_URL']?.trim();
  if (!raw) return DEFAULT_LITELLM_BASE_URL;
  return raw.replace(/\/+$/, '') || DEFAULT_LITELLM_BASE_URL;
}

function getModelName(): string {
  return process.env['LITELLM_MODEL']?.trim() || DEFAULT_LITELLM_MODEL;
}

function getProviderHost(): string {
  const baseUrl = getLiteLLMBaseUrl();
  try {
    return new URL(baseUrl).host;
  } catch {
    return sanitizeErrorText(baseUrl, 80) || 'ai-gateway.vivonline.ru';
  }
}

function sanitizeErrorText(raw: string | null | undefined, maxLen = 240): string | undefined {
  if (!raw) return undefined;
  let cleaned = String(raw);
  // Never leak API keys or bearer tokens
  cleaned = cleaned.replace(/sk-[a-zA-Z0-9_-]{8,}/g, 'sk-***');
  cleaned = cleaned.replace(/Bearer\s+[^\s"']+/gi, 'Bearer ***');
  // Detect HTML pages (Cloudflare / Nginx / proxy blocks) and strip tags
  if (/<html|<head|<body|<title|<!doctype/i.test(cleaned)) {
    const titleMatch = cleaned.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    cleaned = titleMatch ? titleMatch[1] : cleaned.replace(/<[^>]+>/g, ' ');
  }
  cleaned = cleaned.replace(/\s+/g, ' ').trim();
  if (!cleaned) return undefined;
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}…` : cleaned;
}

function extractNetworkCode(error: unknown): string | undefined {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const rec = current as { code?: unknown; cause?: unknown };
    if (typeof rec.code === 'string' && rec.code.trim()) {
      return rec.code.trim();
    }
    current = rec.cause;
  }
  return undefined;
}

function collectErrorText(error: unknown): string {
  const parts: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const rec = current as { message?: unknown; cause?: unknown };
    if (typeof rec.message === 'string' && rec.message.trim()) {
      parts.push(rec.message);
    }
    current = rec.cause;
  }
  if (parts.length === 0 && error !== undefined) {
    parts.push(String(error));
  }
  return parts.join(' | ');
}

function isHtmlErrorResponse(error: unknown, rawText: string): boolean {
  if (/<html|<!doctype|cloudflare|cf-ray/i.test(rawText)) return true;
  if (error instanceof APIError && error.headers) {
    const contentType = error.headers.get('content-type') || '';
    const server = error.headers.get('server') || '';
    if (/text\/html/i.test(contentType) || /cloudflare/i.test(server)) return true;
  }
  return false;
}

function getClient(): OpenAI {
  const apiKey = process.env['LITELLM_API_KEY']?.trim();
  const baseURL = getLiteLLMBaseUrl();

  return new OpenAI({
    apiKey: apiKey || 'not-needed',
    baseURL,
    ...(apiKey ? {} : { defaultHeaders: { Authorization: null } }),
  });
}

function buildAIError(
  code: string,
  message: string,
  base: AIErrorDetails,
  hint: string,
  category: string,
): AIServiceError {
  return new AIServiceError(message, code, {
    ...base,
    category,
    hint,
  });
}

function handleAIError(error: unknown): never {
  if (error instanceof AIServiceError) {
    throw error;
  }

  const provider = getProviderHost();
  const model = getModelName();
  const isApiErr = error instanceof APIError;
  const status =
    isApiErr && typeof error.status === 'number'
      ? error.status
      : typeof error === 'object' && error !== null && 'status' in error && Number.isFinite(Number((error as { status?: unknown }).status))
        ? Number((error as { status?: unknown }).status)
        : undefined;
  const upstreamCode =
    isApiErr && typeof error.code === 'string' && error.code.trim()
      ? error.code.trim()
      : undefined;
  const upstreamType =
    isApiErr && typeof error.type === 'string' && error.type.trim()
      ? error.type.trim()
      : undefined;
  const requestId =
    isApiErr && typeof error.requestID === 'string' && error.requestID.trim()
      ? error.requestID.trim()
      : undefined;
  const networkCode = extractNetworkCode(error);
  const fullText = collectErrorText(error);
  const rawMessage = sanitizeErrorText(
    error instanceof Error ? error.message : String(error),
  );
  const combined = `${upstreamCode ?? ''} ${upstreamType ?? ''} ${networkCode ?? ''} ${fullText}`.toLowerCase();
  const isHtmlBlock = isHtmlErrorResponse(error, fullText);

  const baseDetails: AIErrorDetails = {
    category: 'Ошибка AI-шлюза',
    provider,
    model,
    upstreamStatus: status,
    upstreamCode,
    upstreamType,
    networkCode,
    requestId,
    rawMessage,
  };

  console.error('LiteLLM Gateway API error:', {
    provider,
    model,
    status,
    upstreamCode,
    upstreamType,
    networkCode,
    requestId,
    message: rawMessage,
  });

  // 1. Content filter / length limits from SDK
  if (error instanceof Error && error.name === 'ContentFilterFinishReasonError') {
    throw buildAIError(
      'litellm_content_filter',
      'Модель отклонила запрос из-за фильтра безопасности.',
      baseDetails,
      'Переформулируйте текст и повторите попытку.',
      'Фильтр безопасности',
    );
  }
  if (error instanceof Error && error.name === 'LengthFinishReasonError') {
    throw buildAIError(
      'litellm_length_limit',
      'Ответ модели был обрезан из-за превышения лимита длины.',
      baseDetails,
      'Разбейте сообщение на несколько частей или сократите объём текста.',
      'Превышен лимит ответа',
    );
  }

  // 2. Timeouts & aborts
  if (
    error instanceof APIConnectionTimeoutError ||
    error instanceof APIUserAbortError ||
    /etimedout|und_err_connect_timeout|und_err_headers_timeout|und_err_body_timeout|timeout|timed out|aborted/.test(combined)
  ) {
    throw buildAIError(
      'litellm_timeout',
      `Превышено время ожидания ответа от LiteLLM Gateway (${provider}).`,
      baseDetails,
      'Шлюз или целевая модель отвечают слишком долго. Проверьте состояние LiteLLM и Nginx на сервере шлюза и повторите попытку.',
      'Таймаут соединения',
    );
  }

  // 3. DNS / TLS / network errors
  if (/enotfound|eai_again|getaddrinfo/.test(combined)) {
    throw buildAIError(
      'litellm_dns_error',
      `Не удалось разрешить адрес LiteLLM Gateway ${provider} (ошибка DNS).`,
      baseDetails,
      'Проверьте DNS-настройки на сервере приложения и корректность переменной LITELLM_BASE_URL.',
      'Ошибка DNS',
    );
  }
  if (/cert_|self_signed|unable_to_verify|tls|ssl|handshake/.test(combined)) {
    throw buildAIError(
      'litellm_tls_error',
      `Ошибка защищённого TLS/SSL-соединения с ${provider}.`,
      baseDetails,
      'Проверьте SSL-сертификат Nginx на шлюзе, системную дату/время и корневые сертификаты CA.',
      'Ошибка TLS/SSL',
    );
  }
  if (
    error instanceof APIConnectionError ||
    /econnrefused|econnreset|enetunreach|ehostunreach|epipe|socket hang up|fetch failed|connection error/.test(combined)
  ) {
    throw buildAIError(
      'litellm_connection_error',
      `Шлюз LiteLLM (${provider}) недоступен с сервера (сетевое соединение не установлено).`,
      baseDetails,
      'Проверьте, что LiteLLM и Nginx работают на сервере шлюза и доступны по HTTPS.',
      'Шлюз недоступен',
    );
  }

  // 4. HTTP 403
  if (status === 403) {
    if (isHtmlBlock || /cloudflare|attention required|access denied|waf|captcha|just a moment/.test(combined)) {
      throw buildAIError(
        'litellm_waf_blocked',
        `Запрос к ${provider} заблокирован Nginx/WAF (HTTP 403).`,
        baseDetails,
        'Проверьте правила доступа Nginx и WAF на сервере LiteLLM Gateway.',
        'Доступ заблокирован (403)',
      );
    }
    if (/model_not_found|does not have access to model|model .* not available|not authorized to access|team|budget/.test(combined)) {
      throw buildAIError(
        'litellm_model_access_denied',
        `Нет доступа к модели «${model}» для ключа LiteLLM (HTTP 403).`,
        baseDetails,
        `Проверьте права виртуального ключа LiteLLM и список разрешённых моделей (переменная LITELLM_MODEL).`,
        'Нет доступа к модели',
      );
    }
    throw buildAIError(
      'litellm_permission_denied',
      `Шлюз ${provider} отклонил доступ к запросу (HTTP 403).`,
      baseDetails,
      'Проверьте права ключа LITELLM_API_KEY и конфигурацию Nginx/LiteLLM.',
      'Доступ запрещён (403)',
    );
  }

  // 5. HTTP 401 — gateway auth problems
  if (status === 401 || /incorrect api key|invalid_api_key|invalid authentication|no api key|auth_error/.test(combined)) {
    const hasConfiguredKey = Boolean(process.env['LITELLM_API_KEY']?.trim());
    if (!hasConfiguredKey) {
      throw buildAIError(
        'litellm_key_missing',
        `Шлюз ${provider} требует ключ доступа (HTTP ${status ?? 401}).`,
        baseDetails,
        'Ключ OpenAI не нужен — он задаётся на стороне вашего LLM-шлюза. Если сам шлюз защищён ключом доступа (Virtual Key / Master Key), укажите его в LITELLM_API_KEY в файле .env на сервере и перезапустите контейнер.',
        'Требуется ключ шлюза',
      );
    }
    throw buildAIError(
      'litellm_invalid_key',
      `Шлюз ${provider} отклонил ключ LITELLM_API_KEY (HTTP ${status ?? 401}).`,
      baseDetails,
      'Ключ OpenAI не требуется. Проверьте значение ключа шлюза LITELLM_API_KEY в файле .env на сервере (нет ли лишних пробелов или кавычек) и перезапустите сервис.',
      'Проблема с ключом шлюза',
    );
  }

  // 6. HTTP 429 — quota vs rate limit
  if (status === 429 || /insufficient_quota|rate_limit|budget_exceeded/.test(combined)) {
    if (/insufficient_quota|exceeded your current quota|billing|hard_limit|quota|budget/.test(combined)) {
      throw buildAIError(
        'litellm_quota_exceeded',
        'Исчерпан бюджет/квота ключа LiteLLM или баланс подключённого провайдера (HTTP 429).',
        baseDetails,
        'Проверьте бюджет виртуального ключа в LiteLLM и баланс провайдера (например, DeepSeek).',
        'Исчерпан баланс / бюджет',
      );
    }
    throw buildAIError(
      'litellm_rate_limit',
      `Превышен лимит частоты запросов на LiteLLM Gateway ${provider} (HTTP 429).`,
      baseDetails,
      'Подождите 10–30 секунд и повторите запрос. При необходимости увеличьте RPM/TPM лимиты в LiteLLM.',
      'Превышен лимит запросов',
    );
  }

  // 7. HTTP 404 — model not found vs wrong endpoint
  if (status === 404 || /model_not_found|the model .* does not exist|invalid model/.test(combined)) {
    if (/model_not_found|model/.test(combined)) {
      throw buildAIError(
        'litellm_model_not_found',
        `Модель «${model}» не зарегистрирована на LiteLLM Gateway ${provider} (HTTP 404).`,
        baseDetails,
        `Проверьте фактический model_name в конфигурации LiteLLM (/v1/models) и задайте его в переменной окружения LITELLM_MODEL.`,
        'Модель не найдена',
      );
    }
    throw buildAIError(
      'litellm_endpoint_not_found',
      `Эндпоинт API не найден на ${provider} (HTTP 404).`,
      baseDetails,
      'Проверьте переменную LITELLM_BASE_URL — она должна указывать на https://ai-gateway.vivonline.ru/v1.',
      'Эндпоинт не найден',
    );
  }

  // 8. HTTP 400 / 422 — invalid request / unsupported parameter / context too large
  if (status === 400 || status === 422) {
    if (/context_length_exceeded|maximum context length|too many tokens/.test(combined)) {
      throw buildAIError(
        'litellm_context_length',
        'Запрос превышает максимальный размер контекста модели.',
        baseDetails,
        'Сократите объём текста или количество записей, передаваемых в одном запросе.',
        'Слишком большой запрос',
      );
    }
    if (/unsupported_value|unsupported_parameter|unrecognized request argument|response_format|json_schema|developer|reasoning_effort/.test(combined)) {
      throw buildAIError(
        'litellm_unsupported_param',
        `Модель «${model}» на шлюзе ${provider} отклонила один из параметров запроса (HTTP ${status}).`,
        baseDetails,
        'Проверьте настройки модели и параметр drop_params в конфигурации LiteLLM.',
        'Неподдерживаемый параметр',
      );
    }
    if (/model_not_found|invalid model|model .* not found/.test(combined)) {
      throw buildAIError(
        'litellm_model_not_found',
        `Модель «${model}» не найдена на LiteLLM Gateway ${provider} (HTTP ${status}).`,
        baseDetails,
        'Проверьте фактическое имя модели в конфигурации LiteLLM и обновите переменную LITELLM_MODEL.',
        'Модель не найдена',
      );
    }
    throw buildAIError(
      'litellm_bad_request',
      `Некорректный запрос к LiteLLM Gateway ${provider} (HTTP ${status}).`,
      baseDetails,
      'Проверьте код ошибки и ответ шлюза ниже.',
      'Ошибка запроса (400)',
    );
  }

  // 9. HTTP 5xx — gateway or upstream provider unavailable
  if (status && status >= 500) {
    if (status === 502 || status === 503 || status === 504 || /overloaded|service_unavailable|server_overloaded/.test(combined)) {
      throw buildAIError(
        'litellm_provider_unavailable',
        `LiteLLM Gateway ${provider} или апстрим-модель временно недоступны (HTTP ${status}).`,
        baseDetails,
        'Повторите запрос через 1–2 минуты и проверьте логи LiteLLM/Nginx на сервере шлюза.',
        'Шлюз временно недоступен',
      );
    }
    throw buildAIError(
      'litellm_server_error',
      `Внутренняя ошибка на стороне LiteLLM Gateway ${provider} (HTTP ${status}).`,
      baseDetails,
      'Повторите запрос чуть позже и проверьте логи контейнера/сервиса LiteLLM.',
      'Ошибка сервера шлюза',
    );
  }

  // 10. Generic fallback with diagnostic info
  throw buildAIError(
    'litellm_unknown_error',
    `Не удалось выполнить запрос через LiteLLM Gateway ${provider}${status ? ` (HTTP ${status})` : ''}.`,
    baseDetails,
    'Проверьте технические детали ошибки ниже (код, статус и сообщение шлюза) и логи сервера.',
    'Неизвестная ошибка AI',
  );
}

function stripMarkdownCodeFences(text: string): string {
  const trimmed = text.trim();
  const fenceMatch = trimmed.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i);
  if (fenceMatch && fenceMatch[1]) {
    return fenceMatch[1].trim();
  }
  return trimmed;
}

function parseContentJson<T>(
  raw: string | null | undefined,
  refusal?: string | null,
  schema?: z.ZodType<T>,
): T {
  const provider = getProviderHost();
  const model = getModelName();

  if (refusal && refusal.trim()) {
    throw buildAIError(
      'litellm_refusal',
      'Модель отказалась выполнять этот запрос.',
      {
        category: 'Отказ модели',
        provider,
        model,
        rawMessage: sanitizeErrorText(refusal),
      },
      'Переформулируйте текст и попробуйте снова.',
      'Отказ модели',
    );
  }

  const trimmed = raw?.trim();
  if (!trimmed) {
    throw buildAIError(
      'litellm_empty_response',
      `Шлюз ${provider} вернул пустой ответ от модели «${model}».`,
      {
        category: 'Пустой ответ',
        provider,
        model,
      },
      'Повторите попытку. Проверьте логи LiteLLM и ответ целевой модели.',
      'Пустой ответ',
    );
  }

  const jsonCandidate = stripMarkdownCodeFences(trimmed);
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(jsonCandidate);
  } catch (err) {
    throw buildAIError(
      'litellm_invalid_json',
      `Модель «${model}» вернула некорректный JSON вместо ожидаемой структуры.`,
      {
        category: 'Ошибка формата ответа',
        provider,
        model,
        rawMessage: sanitizeErrorText(err instanceof Error ? err.message : String(err)),
      },
      'Повторите попытку. Убедитесь, что выбранная на LiteLLM модель поддерживает response_format: json_object.',
      'Ошибка формата ответа',
    );
  }

  if (!schema) {
    return parsedJson as T;
  }

  const validated = schema.safeParse(parsedJson);
  if (!validated.success) {
    throw buildAIError(
      'litellm_invalid_json',
      `Ответ модели «${model}» не соответствует ожидаемой JSON-структуре.`,
      {
        category: 'Ошибка структуры ответа',
        provider,
        model,
        rawMessage: sanitizeErrorText(validated.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')),
      },
      'Повторите попытку. Если ошибка повторяется, проверьте настройки модели на LiteLLM.',
      'Ошибка формата ответа',
    );
  }

  return validated.data;
}

const noteTypeSchema = z
  .enum(['thought', 'idea', 'task', 'reminder', 'decision', 'fact', 'event', 'question'])
  .catch('thought');

const taskPrioritySchema = z
  .enum(['low', 'normal', 'high', 'critical'])
  .catch('normal');

const captureAnalysisSchema = z.object({
  secretaryComment: z.string().nullable().optional().transform((v) => (v && v.trim() ? v.trim() : 'Мысль обработана и сохранена.')),
  clarificationQuestion: z.string().nullable().optional().transform((v) => (v && v.trim() ? v.trim() : null)),
  items: z
    .array(
      z.object({
        originalExcerpt: z.string().nullable().optional().transform((v) => v ?? ''),
        processedSummary: z.string().nullable().optional().transform((v) => v ?? ''),
        type: noteTypeSchema,
        category: z.string().nullable().optional().transform((v) => (v && v.trim() ? v.trim() : 'Работа')),
        tags: z.array(z.string()).nullable().optional().transform((v) => v ?? []),
        hasConcreteAction: z.boolean().nullable().optional().transform((v) => Boolean(v)),
        taskProposal: z
          .object({
            title: z.string().nullable().optional().transform((v) => (v ?? '').trim()),
            description: z.string().nullable().optional().transform((v) => v ?? ''),
            priority: taskPrioritySchema,
            dueDate: z.string().nullable().optional().transform((v) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v.trim()) ? v.trim() : null)),
          })
          .nullable()
          .optional()
          .transform((v) => (v && v.title ? v : null)),
        isDecision: z.boolean().nullable().optional().transform((v) => Boolean(v)),
        decisionTitle: z.string().nullable().optional().transform((v) => (v && v.trim() ? v.trim() : null)),
        decisionDescription: z.string().nullable().optional().transform((v) => (v && v.trim() ? v.trim() : null)),
        projectSuggestion: z
          .object({
            existingProjectId: z.number().int().nullable().optional().transform((v) => v ?? null),
            reason: z.string().nullable().optional().transform((v) => v ?? ''),
          })
          .nullable()
          .optional()
          .transform((v) => {
            if (!v || !v.existingProjectId) return null;
            return v;
          }),
      }),
    )
    .default([]),
});

const knowledgeQuerySchema = z.object({
  answer: z.string().nullable().optional().transform((v) => (v && v.trim() ? v.trim() : 'Не удалось сформировать ответ по базе знаний.')),
  foundCount: z.number().int().nonnegative().nullable().optional(),
  citations: z
    .array(
      z.object({
        kind: z.enum(['note', 'task', 'project', 'decision']),
        id: z.number().int(),
        title: z.string().nullable().optional().transform((v) => v ?? ''),
        excerpt: z.string().nullable().optional().transform((v) => v ?? ''),
        createdAt: z.string().nullable().optional().transform((v) => v ?? null),
      }),
    )
    .nullable()
    .optional()
    .transform((v) => v ?? []),
});

const dailySummarySchema = z.object({
  narrative: z.string().nullable().optional().transform((v) => (v && v.trim() ? v.trim() : 'Итоги дня сформированы.')),
  done: z.array(z.string()).nullable().optional().transform((v) => v ?? []),
  remaining: z.array(z.string()).nullable().optional().transform((v) => v ?? []),
  decisions: z.array(z.string()).nullable().optional().transform((v) => v ?? []),
  rescheduleSuggestions: z
    .array(
      z.object({
        taskId: z.number().int().nullable().optional().transform((v) => v ?? null),
        title: z.string().nullable().optional().transform((v) => v ?? ''),
        reason: z.string().nullable().optional().transform((v) => v ?? ''),
        suggestedDate: z.string().nullable().optional().transform((v) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v.trim()) ? v.trim() : null)),
      }),
    )
    .nullable()
    .optional()
    .transform((v) => (v ?? []).filter((s) => s.title.trim().length > 0)),
  tomorrowFocus: z.array(z.string()).nullable().optional().transform((v) => v ?? []),
});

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
  explicitProject?: { id: number; name: string } | null;
  unmatchedProjectDirective?: boolean;
}): Promise<AICaptureAnalysisResponse> {
  const client = getClient();
  const model = getModelName();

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
8. Связь с проектами — ИСПОЛЬЗУЙ ТОЛЬКО существующие проекты из списка existingProjects. КАТЕГОРИЧЕСКИ ЗАПРЕЩЕНО придумывать или предлагать создание новых проектов!
   - Если в контексте передан explicitProject, запись уже относится к этому проекту: ставь projectSuggestion.existingProjectId = explicitProject.id и не включай служебную фразу «проект <название>» в processedSummary.
   - Если пользователь в начале фразы назвал проект (например, «проект вентиль и какой-то текст»), найди его в existingProjects (без учёта регистра и ё/е). Если он есть — укажи его existingProjectId.
   - Если указанного проекта НЕ существует в existingProjects (в том числе если передан unmatchedProjectDirective=true), верни projectSuggestion = null. НЕ подставляй другой проект вместо несуществующего и НЕ предлагай новый.
   - Если проект не указан явно, но запись очевидно относится к одному из existingProjects, можно указать его existingProjectId и коротко объяснить reason. Иначе — null.
9. Если формулировка действительно неоднозначна (например, неясно кого именно набрать или какой конкретный шаг имеется в виду), задай ОДИН короткий уточняющий вопрос в clarificationQuestion. Если всё понятно — верни null. Не перегружай пользователя вопросами!
10. secretaryComment — одна спокойная, деловая фраза на русском языке о том, что ты выделил и организовал (без воды, восклицаний и канцелярита).

ФОРМАТ ОТВЕТА (строго валидный JSON без markdown-обёртки):
{
  "secretaryComment": "string",
  "clarificationQuestion": "string | null",
  "items": [
    {
      "originalExcerpt": "string",
      "processedSummary": "string",
      "type": "thought | idea | task | reminder | decision | fact | event | question",
      "category": "string",
      "tags": ["string"],
      "hasConcreteAction": boolean,
      "taskProposal": {
        "title": "string",
        "description": "string",
        "priority": "low | normal | high | critical",
        "dueDate": "YYYY-MM-DD | null"
      } | null,
      "isDecision": boolean,
      "decisionTitle": "string | null",
      "decisionDescription": "string | null",
      "projectSuggestion": {
        "existingProjectId": number | null,
        "reason": "string"
      } | null
    }
  ]
}`;

  const contextPayload = {
    today: params.todayIso,
    weekday: params.weekdayRu,
    location: params.locationLabel || null,
    availableCategories: params.categories,
    existingProjects: params.existingProjects.slice(0, 200),
    explicitProject: params.explicitProject ?? null,
    unmatchedProjectDirective: Boolean(params.unmatchedProjectDirective),
    recentNotes: params.recentNotes.slice(0, 20),
    activeTasks: params.activeTasks.slice(0, 30),
    userMessage: params.rawText,
  };

  try {
    const completion = await client.chat.completions.create({
      model,
      messages: [
        { role: 'system', content: systemInstruction },
        { role: 'user', content: JSON.stringify(contextPayload, null, 2) },
      ],
      response_format: { type: 'json_object' },
    });

    return parseContentJson<AICaptureAnalysisResponse>(
      completion.choices[0]?.message?.content,
      completion.choices[0]?.message?.refusal,
      captureAnalysisSchema,
    );
  } catch (error) {
    handleAIError(error);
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
  const model = getModelName();

  const systemInstruction = `Ты — интеллектуальный поиск по личной базе знаний пользователя «Мой AI-секретарь».
Сегодняшняя дата: ${params.todayIso}.
Отвечай на русском языке, строго опираясь ТОЛЬКО на предоставленные данные из базы пользователя.
ЗАПРЕЩЕНО выдумывать факты, даты, задачи, решения или детали, которых нет в переданных записях.
Если информации по вопросу недостаточно или ничего не найдено — честно так и скажи и укажи, что именно отсутствует.
В поле citations укажи точные id и kind ("note" | "task" | "project" | "decision") тех записей, на которые ты ссылаешься.
В ответе answer давай структурированный, понятный, краткий и полезный разбор с датами, статусами и сроками, если они есть.

ФОРМАТ ОТВЕТА (строго валидный JSON без markdown-обёртки):
{
  "answer": "string",
  "foundCount": integer,
  "citations": [
    {
      "kind": "note | task | project | decision",
      "id": integer,
      "title": "string",
      "excerpt": "string",
      "createdAt": "string | null"
    }
  ]
}`;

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
      model,
      messages: [
        { role: 'system', content: systemInstruction },
        { role: 'user', content: JSON.stringify(contextPayload) },
      ],
      response_format: { type: 'json_object' },
    });

    const parsed = parseContentJson(
      completion.choices[0]?.message?.content,
      completion.choices[0]?.message?.refusal,
      knowledgeQuerySchema,
    );

    return {
      answer: parsed.answer,
      foundCount: parsed.foundCount ?? parsed.citations.length,
      citations: parsed.citations.map((c) => ({
        kind: c.kind,
        id: c.id,
        title: c.title,
        excerpt: c.excerpt,
        createdAt: c.createdAt ?? undefined,
      })),
    };
  } catch (error) {
    handleAIError(error);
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
  const model = getModelName();

  const systemInstruction = `Ты — персональный AI-секретарь, подводящий спокойные и практичные итоги дня (${params.todayIso}) на русском языке.
Опирайся строго на переданные данные, ничего не выдумывай.
Если каких-то данных за сегодня нет (например, нет завершённых задач), так и напиши коротко, не придумывай достижения.
Сформируй:
- narrative: краткое резюме дня (2–3 предложения).
- done: массив строк — что сделано.
- remaining: массив строк — что осталось незавершённым.
- decisions: массив строк — какие решения приняты.
- rescheduleSuggestions: массив объектов — какие просроченные или перегруженные задачи стоит перенести и почему (с опциональной suggestedDate YYYY-MM-DD).
- tomorrowFocus: массив из 2–4 конкретных приоритетов, на что обратить внимание завтра.

ФОРМАТ ОТВЕТА (строго валидный JSON без markdown-обёртки):
{
  "narrative": "string",
  "done": ["string"],
  "remaining": ["string"],
  "decisions": ["string"],
  "rescheduleSuggestions": [
    {
      "taskId": integer | null,
      "title": "string",
      "reason": "string",
      "suggestedDate": "YYYY-MM-DD | null"
    }
  ],
  "tomorrowFocus": ["string"]
}`;

  try {
    const completion = await client.chat.completions.create({
      model,
      messages: [
        { role: 'system', content: systemInstruction },
        { role: 'user', content: JSON.stringify(params) },
      ],
      response_format: { type: 'json_object' },
    });

    const parsed = parseContentJson(
      completion.choices[0]?.message?.content,
      completion.choices[0]?.message?.refusal,
      dailySummarySchema,
    );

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
    handleAIError(error);
  }
}
