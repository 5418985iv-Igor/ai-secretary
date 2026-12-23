import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cookieParser from 'cookie-parser';
import dotenv from 'dotenv';
import express, { type Request, type Response } from 'express';
import { z } from 'zod';
import {
  requireAdmin,
  requireAuth,
  requireCsrfOrigin,
  type AuthRequest,
} from './src/middleware/auth.ts';
import { closePool } from './src/db/index.ts';
import {
  AuthDomainError,
  addAllowedEmail,
  createUserSession,
  deleteAdminUser,
  deleteAllowedEmail,
  getActiveSessionUser,
  listAdminUsersAndWhitelist,
  listAuditLogs,
  resolveOrCreateGoogleUser,
  revokeSessionByToken,
  toUserProfile,
  updateAdminUserDetails,
  updateAdminUserRole,
  updateAdminUserStatus,
  updateAllowedEmail,
} from './src/db/adminQueries.ts';
import {
  addCategory,
  appendProjectHistory,
  assignNotesToProject,
  createDecision,
  createNote,
  createProject,
  createTask,
  deleteDecision,
  deleteNote,
  deleteProject,
  deleteTask,
  getBootstrapData,
  removeCategory,
  saveDailyReview,
  setNotesArchived,
  updateNote,
  updateProject,
  updateTask,
  updateUserSettings,
} from './src/db/queries.ts';
import {
  SESSION_COOKIE_NAME,
  STATE_COOKIE_NAME,
  consumeOAuthState,
  createGoogleAuthorizationUrl,
  exchangeAndVerifyGoogleCode,
  getAuthConfigStatus,
  getSessionCookieOptions,
  getStateCookieOptions,
  renderOAuthCallbackHtml,
} from './src/server/oauth.ts';
import {
  AIServiceError,
  analyzeCaptureText,
  answerKnowledgeQuery,
  generateDailySummary,
} from './src/server/ai.ts';
import {
  capitalizeFirstLetter,
  cleanSummaryFromProjectDirective,
  matchExplicitProjectDirective,
} from './src/server/projectMatcher.ts';
import type { ProposedProjectLink, ProposedTask } from './src/shared/types.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env['PORT'] || 3000);

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});
app.use(cookieParser());
app.use(express.json({ limit: '5mb' }));

// Helper returning the PostgreSQL user loaded strictly by requireAuth middleware
function resolveUser(req: AuthRequest) {
  return req.authUser!;
}

function handleAdminError(res: Response, error: unknown, fallbackMessage: string) {
  if (error instanceof AuthDomainError) {
    res.status(error.status).json({ error: error.message, code: error.code });
    return;
  }
  console.error('Admin API error:', error);
  res.status(500).json({ error: fallbackMessage });
}

function sendAIError(res: Response, error: unknown, fallbackMessage: string) {
  // Always return HTTP 500 for upstream AI errors so reverse proxies (502/503/504)
  // and client auth handling (401/403) do not mask or misinterpret the diagnostic message.
  if (error instanceof AIServiceError) {
    res.status(500).json({
      error: error.message,
      code: error.code,
      details: error.details,
    });
    return;
  }
  res.status(500).json({
    error: error instanceof Error ? error.message : fallbackMessage,
  });
}

function getTodayInfo(clientDate?: string) {
  const now = new Date();
  const iso =
    clientDate && /^\d{4}-\d{2}-\d{2}$/.test(clientDate)
      ? clientDate
      : now.toISOString().slice(0, 10);
  const parsed = new Date(`${iso}T12:00:00Z`);
  const weekdays = [
    'воскресенье',
    'понедельник',
    'вторник',
    'среда',
    'четверг',
    'пятница',
    'суббота',
  ];
  return { todayIso: iso, weekdayRu: weekdays[parsed.getUTCDay()] };
}

function serializeNote(n: {
  id: number;
  originalText: string;
  processedSummary: string;
  type: string;
  category: string;
  tags: string[];
  projectId: number | null;
  parentCaptureId: string | null;
  latitude: number | null;
  longitude: number | null;
  locationLabel: string | null;
  clarificationQuestion: string | null;
  isArchived: boolean;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: n.id,
    originalText: n.originalText,
    processedSummary: n.processedSummary,
    type: n.type,
    category: n.category,
    tags: n.tags ?? [],
    projectId: n.projectId,
    parentCaptureId: n.parentCaptureId,
    latitude: n.latitude,
    longitude: n.longitude,
    locationLabel: n.locationLabel,
    clarificationQuestion: n.clarificationQuestion,
    isArchived: Boolean(n.isArchived),
    archivedAt: n.archivedAt ? n.archivedAt.toISOString() : null,
    createdAt: n.createdAt.toISOString(),
    updatedAt: n.updatedAt.toISOString(),
  };
}

function serializeTask(t: {
  id: number;
  title: string;
  description: string;
  status: string;
  priority: string;
  dueDate: string | null;
  category: string;
  projectId: number | null;
  sourceNoteId: number | null;
  createdAt: Date;
  completedAt: Date | null;
  updatedAt: Date;
}) {
  return {
    id: t.id,
    title: t.title,
    description: t.description,
    status: t.status,
    priority: t.priority,
    dueDate: t.dueDate,
    category: t.category,
    projectId: t.projectId,
    sourceNoteId: t.sourceNoteId,
    createdAt: t.createdAt.toISOString(),
    completedAt: t.completedAt ? t.completedAt.toISOString() : null,
    updatedAt: t.updatedAt.toISOString(),
  };
}

function serializeDecision(d: {
  id: number;
  title: string;
  description: string;
  projectId: number | null;
  sourceNoteId: number | null;
  createdAt: Date;
}) {
  return {
    id: d.id,
    title: d.title,
    description: d.description,
    projectId: d.projectId,
    sourceNoteId: d.sourceNoteId,
    createdAt: d.createdAt.toISOString(),
  };
}

function serializeProject(p: {
  id: number;
  name: string;
  description: string;
  goal: string;
  status: string;
  historyJson: { date: string; summary: string }[];
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: p.id,
    name: p.name,
    description: p.description,
    goal: p.goal,
    status: p.status,
    historyJson: p.historyJson ?? [],
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}

function parsePositiveId(raw: string | string[] | undefined): number | null {
  const str = Array.isArray(raw) ? raw[0] : raw;
  const num = Number(str);
  return Number.isInteger(num) && num > 0 ? num : null;
}

// Validation schemas
const noteTypeEnum = z.enum([
  'thought',
  'idea',
  'task',
  'reminder',
  'decision',
  'fact',
  'event',
  'question',
]);
const taskStatusEnum = z.enum(['new', 'in_progress', 'done', 'deferred', 'cancelled']);
const taskPriorityEnum = z.enum(['low', 'normal', 'high', 'critical']);
const projectStatusEnum = z.enum(['idea', 'active', 'paused', 'completed', 'archived']);

const captureSchema = z.object({
  text: z.string().trim().min(2).max(12000),
  latitude: z.number().finite().min(-90).max(90).nullable().optional(),
  longitude: z.number().finite().min(-180).max(180).nullable().optional(),
  locationLabel: z.string().max(200).nullable().optional(),
  clientDate: z.string().max(20).optional(),
  parentNoteId: z.number().int().positive().nullable().optional(),
  projectId: z.number().int().positive().nullable().optional(),
});

const createNoteSchema = z.object({
  originalText: z.string().trim().min(1).max(12000),
  processedSummary: z.string().trim().min(1).max(1000).optional(),
  type: noteTypeEnum.optional(),
  category: z.string().trim().min(1).max(80).optional(),
  tags: z.array(z.string().trim().max(50)).max(20).optional(),
  projectId: z.number().int().positive().nullable().optional(),
  latitude: z.number().finite().min(-90).max(90).nullable().optional(),
  longitude: z.number().finite().min(-180).max(180).nullable().optional(),
  locationLabel: z.string().max(200).nullable().optional(),
  isArchived: z.boolean().optional(),
  skipDuplicateCheck: z.boolean().optional(),
});

const updateNoteSchema = z.object({
  originalText: z.string().trim().min(1).max(12000).optional(),
  processedSummary: z.string().trim().min(1).max(1000).optional(),
  type: noteTypeEnum.optional(),
  category: z.string().trim().min(1).max(80).optional(),
  tags: z.array(z.string().trim().max(50)).max(20).optional(),
  projectId: z.number().int().positive().nullable().optional(),
  clarificationQuestion: z.string().max(500).nullable().optional(),
  isArchived: z.boolean().optional(),
});

const archiveNotesSchema = z.object({
  noteIds: z.array(z.number().int().positive()).min(1).max(500),
  isArchived: z.boolean(),
});

const createTaskSchema = z.object({
  title: z.string().trim().min(1).max(300),
  description: z.string().max(4000).optional(),
  status: taskStatusEnum.optional(),
  priority: taskPriorityEnum.optional(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().or(z.literal('')),
  category: z.string().trim().min(1).max(80).optional(),
  projectId: z.number().int().positive().nullable().optional(),
  sourceNoteId: z.number().int().positive().nullable().optional(),
  skipDuplicateCheck: z.boolean().optional(),
});

const updateTaskSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  description: z.string().max(4000).optional(),
  status: taskStatusEnum.optional(),
  priority: taskPriorityEnum.optional(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().or(z.literal('')),
  category: z.string().trim().min(1).max(80).optional(),
  projectId: z.number().int().positive().nullable().optional(),
});

const createProjectSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(4000).optional(),
  goal: z.string().max(1000).optional(),
  status: projectStatusEnum.optional(),
});

const updateProjectSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(4000).optional(),
  goal: z.string().max(1000).optional(),
  status: projectStatusEnum.optional(),
  historyEntry: z.string().max(400).optional(),
});

const createDecisionSchema = z.object({
  title: z.string().trim().min(1).max(300),
  description: z.string().max(4000).optional(),
  projectId: z.number().int().positive().nullable().optional(),
  sourceNoteId: z.number().int().positive().nullable().optional(),
});

const settingsSchema = z.object({
  autoGeolocation: z.boolean().optional(),
  theme: z.enum(['light', 'dark', 'system']).optional(),
  defaultCategory: z.string().trim().min(1).max(80).optional(),
});

const importBackupSchema = z.object({
  version: z.number().optional(),
  categories: z.array(z.union([z.string(), z.object({ name: z.string() })])).optional(),
  projects: z
    .array(
      z.object({
        id: z.number().optional(),
        name: z.string().trim().min(1).max(200),
        description: z.string().max(4000).optional(),
        goal: z.string().max(1000).optional(),
        status: projectStatusEnum.optional(),
      }),
    )
    .optional(),
  notes: z
    .array(
      z.object({
        id: z.number().optional(),
        originalText: z.string().min(1).max(12000),
        processedSummary: z.string().min(1).max(1000),
        type: noteTypeEnum.optional(),
        category: z.string().max(80).optional(),
        tags: z.array(z.string().max(50)).optional(),
        projectId: z.number().nullable().optional(),
        latitude: z.number().nullable().optional(),
        longitude: z.number().nullable().optional(),
        locationLabel: z.string().nullable().optional(),
        isArchived: z.boolean().optional(),
        archivedAt: z.string().nullable().optional(),
      }),
    )
    .optional(),
  tasks: z
    .array(
      z.object({
        title: z.string().min(1).max(300),
        description: z.string().max(4000).optional(),
        status: taskStatusEnum.optional(),
        priority: taskPriorityEnum.optional(),
        dueDate: z.string().nullable().optional(),
        category: z.string().max(80).optional(),
        projectId: z.number().nullable().optional(),
        sourceNoteId: z.number().nullable().optional(),
      }),
    )
    .optional(),
  decisions: z
    .array(
      z.object({
        title: z.string().min(1).max(300),
        description: z.string().max(4000).optional(),
        projectId: z.number().nullable().optional(),
        sourceNoteId: z.number().nullable().optional(),
      }),
    )
    .optional(),
});

// Public health check
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true });
});

// =============================================================================
// Google OAuth 2.0 & Server-Side Session Routes
// =============================================================================

app.get('/api/auth/config', async (_req: Request, res: Response) => {
  try {
    const config = await getAuthConfigStatus();
    res.json(config);
  } catch (error) {
    console.error('GET /api/auth/config error:', error);
    res.status(500).json({ error: 'Ошибка проверки конфигурации авторизации.' });
  }
});

app.get('/api/auth/me', async (req: Request, res: Response) => {
  try {
    const config = await getAuthConfigStatus();
    const rawToken =
      typeof req.cookies?.[SESSION_COOKIE_NAME] === 'string'
        ? (req.cookies[SESSION_COOKIE_NAME] as string)
        : undefined;

    if (!rawToken) {
      res.json({ authenticated: false, user: null, config });
      return;
    }

    const result = await getActiveSessionUser(rawToken);
    if (!result || result.revokedReason) {
      res.clearCookie(SESSION_COOKIE_NAME, getSessionCookieOptions(false));
      res.json({
        authenticated: false,
        user: null,
        config,
        revokedReason: result?.revokedReason ?? null,
      });
      return;
    }

    res.json({
      authenticated: true,
      user: toUserProfile(result.user),
      config,
    });
  } catch (error) {
    console.error('GET /api/auth/me error:', error);
    res.status(500).json({ error: 'Ошибка проверки текущей сессии.' });
  }
});

app.get(['/api/auth/google/url', '/api/auth/url'], async (_req: Request, res: Response) => {
  try {
    const config = await getAuthConfigStatus();
    if (!config.googleConfigured) {
      res.status(500).json({
        error: `Google OAuth не настроен на сервере. Отсутствуют переменные: ${config.missing.join(', ')}.`,
        code: 'oauth_not_configured',
      });
      return;
    }

    const { url, stateCookieValue } = createGoogleAuthorizationUrl();
    res.cookie(STATE_COOKIE_NAME, stateCookieValue, getStateCookieOptions(true));
    res.json({ url });
  } catch (error) {
    console.error('GET /api/auth/google/url error:', error);
    res.status(500).json({ error: 'Не удалось сформировать ссылку для входа через Google.' });
  }
});

app.get(['/auth/callback', '/auth/callback/'], async (req: Request, res: Response) => {
  const oauthError = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
  const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
  const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
  const stateNonceCookie =
    typeof req.cookies?.[STATE_COOKIE_NAME] === 'string'
      ? (req.cookies[STATE_COOKIE_NAME] as string)
      : undefined;

  res.clearCookie(STATE_COOKIE_NAME, getStateCookieOptions(false));

  if (oauthError) {
    const message =
      oauthError === 'access_denied'
        ? 'Вход через Google отменён пользователем.'
        : 'Google вернул ошибку авторизации.';
    res.status(400).type('html').send(renderOAuthCallbackHtml(false, oauthError, message));
    return;
  }

  const consumed = consumeOAuthState(state, stateNonceCookie);
  if (!code || !consumed) {
    res
      .status(400)
      .type('html')
      .send(
        renderOAuthCallbackHtml(
          false,
          'invalid_state',
          'Ошибка проверки безопасности (OAuth state). Попробуйте войти снова.',
        ),
      );
    return;
  }

  try {
    const identity = await exchangeAndVerifyGoogleCode(
      code,
      consumed.oidcNonce,
      consumed.codeVerifier,
    );

    const dbUser = await resolveOrCreateGoogleUser({
      sub: identity.sub,
      email: identity.email,
      name: identity.name,
      avatarUrl: identity.avatarUrl,
    });

    const session = await createUserSession(dbUser.id);
    res.cookie(SESSION_COOKIE_NAME, session.rawToken, getSessionCookieOptions(true));
    res.type('html').send(renderOAuthCallbackHtml(true));
  } catch (error) {
    if (error instanceof AuthDomainError) {
      res
        .status(error.status)
        .type('html')
        .send(renderOAuthCallbackHtml(false, error.code, error.message));
      return;
    }

    const errCode = (error as Error & { code?: string })?.code;
    if (errCode === 'email_unverified') {
      res
        .status(403)
        .type('html')
        .send(
          renderOAuthCallbackHtml(
            false,
            'email_unverified',
            'Ваш email-адрес не подтверждён в Google.',
          ),
        );
      return;
    }

    console.error('Google OAuth callback error:', error);
    const rawMsg = error instanceof Error ? error.message : '';
    let userMsg = 'Не удалось проверить токен Google на сервере. Попробуйте ещё раз.';
    if (/redirect_uri_mismatch/i.test(rawMsg)) {
      userMsg = 'Несовпадение Redirect URI в Google Cloud Console. Добавьте точный адрес с /auth/callback.';
    } else if (/invalid_client|unauthorized_client/i.test(rawMsg)) {
      userMsg = 'Неверный GOOGLE_CLIENT_ID или GOOGLE_CLIENT_SECRET на сервере.';
    } else if (/invalid_grant/i.test(rawMsg)) {
      userMsg = 'Код авторизации Google устарел или уже использован. Попробуйте войти снова.';
    } else if (/does not exist|database|relation|column|ECONNREFUSED|timeout/i.test(rawMsg)) {
      userMsg = 'Ошибка сохранения пользователя в PostgreSQL. Проверьте состояние базы данных.';
    }
    // Avoid 502/503/504 because reverse proxies intercept them with warmup/error pages.
    res
      .status(500)
      .type('html')
      .send(
        renderOAuthCallbackHtml(
          false,
          'token_verification_failed',
          userMsg,
        ),
      );
  }
});

app.post('/api/auth/logout', requireCsrfOrigin, async (req: Request, res: Response) => {
  try {
    const rawToken =
      typeof req.cookies?.[SESSION_COOKIE_NAME] === 'string'
        ? (req.cookies[SESSION_COOKIE_NAME] as string)
        : undefined;
    await revokeSessionByToken(rawToken);
    res.clearCookie(SESSION_COOKIE_NAME, getSessionCookieOptions(false));
    res.json({ ok: true });
  } catch (error) {
    console.error('POST /api/auth/logout error:', error);
    res.status(500).json({ error: 'Ошибка выхода из системы.' });
  }
});

// =============================================================================
// Admin RBAC & User Management API (strictly protected by requireAuth + requireAdmin)
// =============================================================================

const roleEnum = z.enum(['admin', 'user']);

const createAllowedEmailSchema = z.object({
  email: z.string().trim().email().max(254),
  assignedRole: roleEnum.default('user'),
  comment: z.string().trim().max(500).nullable().optional(),
});

const updateAllowedEmailSchema = z.object({
  assignedRole: roleEnum.optional(),
  isActive: z.boolean().optional(),
  comment: z.string().trim().max(500).nullable().optional(),
});

const updateAdminUserSchema = z.object({
  name: z.string().trim().max(150).nullable().optional(),
  comment: z.string().trim().max(500).nullable().optional(),
  role: roleEnum.optional(),
  isActive: z.boolean().optional(),
});

app.get('/api/admin/users', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const search = typeof req.query['search'] === 'string' ? req.query['search'] : undefined;
    const role = typeof req.query['role'] === 'string' ? req.query['role'] : undefined;
    const status = typeof req.query['status'] === 'string' ? req.query['status'] : undefined;
    const payload = await listAdminUsersAndWhitelist({ search, role, status });
    res.json(payload);
  } catch (error) {
    handleAdminError(res, error, 'Ошибка загрузки списка пользователей.');
  }
});

app.get('/api/admin/allowed-emails', requireAuth, requireAdmin, async (_req: AuthRequest, res: Response) => {
  try {
    const payload = await listAdminUsersAndWhitelist();
    res.json({ allowedEmails: payload.allowedEmails });
  } catch (error) {
    handleAdminError(res, error, 'Ошибка загрузки белого списка.');
  }
});

app.post('/api/admin/allowed-emails', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const parsed = createAllowedEmailSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Укажите корректный Gmail-адрес и роль (admin или user).' });
    return;
  }
  try {
    const actor = resolveUser(req);
    const created = await addAllowedEmail({
      email: parsed.data.email,
      assignedRole: parsed.data.assignedRole,
      comment: parsed.data.comment,
      actor,
    });
    res.status(201).json({
      allowedEmail: {
        id: created.id,
        email: created.email,
        assignedRole: created.assignedRole,
        isActive: created.isActive,
        comment: created.comment ?? null,
        createdAt: created.createdAt.toISOString(),
        updatedAt: created.updatedAt.toISOString(),
      },
    });
  } catch (error) {
    handleAdminError(res, error, 'Ошибка добавления email в белый список.');
  }
});

app.put('/api/admin/allowed-emails/:id', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const id = parsePositiveId(req.params.id);
  const parsed = updateAllowedEmailSchema.safeParse(req.body);
  if (!id || !parsed.success) {
    res.status(400).json({ error: 'Некорректные данные записи белого списка.' });
    return;
  }
  try {
    const actor = resolveUser(req);
    const updated = await updateAllowedEmail({
      id,
      assignedRole: parsed.data.assignedRole,
      isActive: parsed.data.isActive,
      comment: parsed.data.comment,
      actor,
    });
    res.json({ allowedEmail: updated });
  } catch (error) {
    handleAdminError(res, error, 'Ошибка обновления записи белого списка.');
  }
});

app.patch('/api/admin/allowed-emails/:id', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const id = parsePositiveId(req.params.id);
  const parsed = updateAllowedEmailSchema.safeParse(req.body);
  if (!id || !parsed.success) {
    res.status(400).json({ error: 'Некорректные данные записи белого списка.' });
    return;
  }
  try {
    const actor = resolveUser(req);
    const updated = await updateAllowedEmail({
      id,
      assignedRole: parsed.data.assignedRole,
      isActive: parsed.data.isActive,
      comment: parsed.data.comment,
      actor,
    });
    res.json({ allowedEmail: updated });
  } catch (error) {
    handleAdminError(res, error, 'Ошибка обновления записи белого списка.');
  }
});

app.delete('/api/admin/allowed-emails/:id', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Некорректный ID записи.' });
    return;
  }
  try {
    const actor = resolveUser(req);
    const result = await deleteAllowedEmail({ id, actor });
    res.json(result);
  } catch (error) {
    handleAdminError(res, error, 'Ошибка удаления email из белого списка.');
  }
});

app.put('/api/admin/users/:id', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const id = parsePositiveId(req.params.id);
  const parsed = updateAdminUserSchema.safeParse(req.body);
  if (!id || !parsed.success) {
    res.status(400).json({ error: 'Некорректные данные пользователя.' });
    return;
  }
  try {
    const actor = resolveUser(req);
    const updated = await updateAdminUserDetails({
      targetUserId: id,
      name: parsed.data.name,
      comment: parsed.data.comment,
      role: parsed.data.role,
      isActive: parsed.data.isActive,
      actor,
    });
    res.json({ user: updated });
  } catch (error) {
    handleAdminError(res, error, 'Ошибка обновления пользователя.');
  }
});

app.put('/api/admin/users/:id/role', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const id = parsePositiveId(req.params.id);
  const parsed = z.object({ role: roleEnum }).safeParse(req.body);
  if (!id || !parsed.success) {
    res.status(400).json({ error: 'Укажите корректную роль (admin или user).' });
    return;
  }
  try {
    const actor = resolveUser(req);
    const updated = await updateAdminUserRole({
      targetUserId: id,
      role: parsed.data.role,
      actor,
    });
    res.json({ user: updated });
  } catch (error) {
    handleAdminError(res, error, 'Ошибка изменения роли пользователя.');
  }
});

app.put('/api/admin/users/:id/status', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const id = parsePositiveId(req.params.id);
  const parsed = z.object({ isActive: z.boolean() }).safeParse(req.body);
  if (!id || !parsed.success) {
    res.status(400).json({ error: 'Укажите статус пользователя (isActive: true/false).' });
    return;
  }
  try {
    const actor = resolveUser(req);
    const updated = await updateAdminUserStatus({
      targetUserId: id,
      isActive: parsed.data.isActive,
      actor,
    });
    res.json({ user: updated });
  } catch (error) {
    handleAdminError(res, error, 'Ошибка изменения статуса пользователя.');
  }
});

app.delete('/api/admin/users/:id', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Некорректный ID пользователя.' });
    return;
  }
  try {
    const actor = resolveUser(req);
    const result = await deleteAdminUser({ targetUserId: id, actor });
    res.json(result);
  } catch (error) {
    handleAdminError(res, error, 'Ошибка удаления пользователя.');
  }
});

app.get('/api/admin/audit-logs', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const rawLimit = Number(req.query['limit'] ?? 100);
    const limit = Number.isFinite(rawLimit) ? rawLimit : 100;
    const logs = await listAuditLogs(limit);
    res.json({ logs });
  } catch (error) {
    handleAdminError(res, error, 'Ошибка загрузки журнала действий.');
  }
});

// Protected bootstrap endpoint
app.get('/api/bootstrap', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const user = resolveUser(req);
    const data = await getBootstrapData(user.id);
    res.json(data);
  } catch (error) {
    console.error('GET /api/bootstrap error:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Ошибка загрузки данных.' });
  }
});

// Settings
app.patch('/api/settings', requireAuth, async (req: AuthRequest, res: Response) => {
  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Некорректные параметры настроек.' });
    return;
  }
  try {
    const user = resolveUser(req);
    const updated = await updateUserSettings(user.id, parsed.data);
    res.json({ settings: updated.settingsJson });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Ошибка сохранения настроек.' });
  }
});

// Categories
app.post('/api/categories', requireAuth, async (req: AuthRequest, res: Response) => {
  const parsed = z.object({ name: z.string().trim().min(2).max(60) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Укажите название категории (от 2 до 60 символов).' });
    return;
  }
  try {
    const user = resolveUser(req);
    const cat = await addCategory(user.id, parsed.data.name);
    res.status(201).json({
      category: { id: cat.id, name: cat.name, isDefault: cat.isDefault, sortOrder: cat.sortOrder },
    });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Ошибка создания категории.' });
  }
});

app.delete('/api/categories/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Некорректный ID категории.' });
    return;
  }
  try {
    const user = resolveUser(req);
    const deleted = await removeCategory(user.id, id);
    if (!deleted) {
      res.status(404).json({ error: 'Пользовательская категория не найдена.' });
      return;
    }
    res.json({ deletedId: deleted.id });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Ошибка удаления категории.' });
  }
});

// AI Capture — analyzes thought(s), saves notes & decisions to PostgreSQL, proposes tasks & project links
app.post('/api/ai/capture', requireAuth, async (req: AuthRequest, res: Response) => {
  const parsed = captureSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Введите текст мысли (не менее 2 символов).' });
    return;
  }
  try {
    const user = resolveUser(req);
    const workspace = await getBootstrapData(user.id);
    const { todayIso, weekdayRu } = getTodayInfo(parsed.data.clientDate);

    // If user explicitly selected a project in the UI, validate ownership and bind all output to it.
    let lockedProject: { id: number; name: string } | null = null;
    if (parsed.data.projectId != null) {
      const found = workspace.projects.find((p) => p.id === parsed.data.projectId);
      if (!found) {
        res.status(404).json({ error: 'Выбранный проект не найден.' });
        return;
      }
      lockedProject = { id: found.id, name: found.name };
    }

    // Deterministically check if the message starts with an explicit project directive,
    // e.g. "проект вентиль и какой-то текст". Matches ONLY existing projects.
    const explicitMatch = lockedProject
      ? (() => {
          const selfMatch = matchExplicitProjectDirective(parsed.data.text, [lockedProject]);
          return {
            hasDirective: selfMatch.hasDirective,
            project: lockedProject,
            cleanedText: selfMatch.project && selfMatch.cleanedText ? selfMatch.cleanedText : parsed.data.text,
            unmatchedHint: null,
          };
        })()
      : matchExplicitProjectDirective(parsed.data.text, workspace.projects);
    const textForAnalysis =
      explicitMatch.project && explicitMatch.cleanedText
        ? explicitMatch.cleanedText
        : parsed.data.text;

    const analysis = await analyzeCaptureText({
      rawText: textForAnalysis,
      todayIso,
      weekdayRu,
      categories: workspace.categories.map((c) => c.name),
      existingProjects: workspace.projects.map((p) => ({
        id: p.id,
        name: p.name,
        status: p.status,
        goal: p.goal,
      })),
      recentNotes: workspace.notes
        .filter((n) => !n.isArchived)
        .slice(0, 20)
        .map((n) => ({
          id: n.id,
          summary: n.processedSummary,
          category: n.category,
          type: n.type,
          projectId: n.projectId,
        })),
      activeTasks: workspace.tasks
        .filter((t) => t.status === 'new' || t.status === 'in_progress' || t.status === 'deferred')
        .map((t) => ({ id: t.id, title: t.title, status: t.status, dueDate: t.dueDate })),
      locationLabel: parsed.data.locationLabel ?? null,
      explicitProject: explicitMatch.project
        ? { id: explicitMatch.project.id, name: explicitMatch.project.name }
        : null,
      unmatchedProjectDirective: !lockedProject && explicitMatch.hasDirective && !explicitMatch.project,
    });

    const captureGroupId = crypto.randomUUID();
    const savedNotes = [];
    const savedDecisions = [];
    const proposedTasks: ProposedTask[] = [];
    const proposedProjectLinks: ProposedProjectLink[] = [];
    const skippedDuplicates: { text: string; reason: string }[] = [];
    const autoLinkedProjectNames = new Set<string>();
    let sawUnmatchedItemDirective: string | null =
      !lockedProject && explicitMatch.hasDirective && !explicitMatch.project ? explicitMatch.unmatchedHint : null;
    let hasUnmatchedDirective = !lockedProject && explicitMatch.hasDirective && !explicitMatch.project;

    const validProjectIds = new Set(workspace.projects.map((p) => p.id));
    const projectById = new Map(workspace.projects.map((p) => [p.id, p]));
    const activeTaskTitlesLower = new Set(
      workspace.tasks
        .filter((t) => t.status === 'new' || t.status === 'in_progress' || t.status === 'deferred')
        .map((t) => t.title.trim().toLowerCase()),
    );

    const fallbackText =
      explicitMatch.project && explicitMatch.cleanedText
        ? capitalizeFirstLetter(explicitMatch.cleanedText)
        : parsed.data.text;

    const items = analysis.items.length > 0 ? analysis.items : [
      {
        originalExcerpt: parsed.data.text,
        processedSummary: fallbackText.slice(0, 180),
        type: 'thought' as const,
        category: user.settingsJson.defaultCategory || 'Работа',
        tags: [],
        hasConcreteAction: false,
        taskProposal: null,
        isDecision: false,
        decisionTitle: null,
        decisionDescription: null,
        projectSuggestion: null,
      },
    ];

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const itemRawExcerpt = (item.originalExcerpt || textForAnalysis).trim();

      // Also support explicit "проект <название> ..." on individual items inside a multi-note capture
      const itemMatch = lockedProject
        ? { hasDirective: false, project: lockedProject, cleanedText: itemRawExcerpt, unmatchedHint: null }
        : matchExplicitProjectDirective(itemRawExcerpt, workspace.projects);
      const itemExplicitProject = lockedProject ?? itemMatch.project ?? explicitMatch.project ?? null;
      const itemHasUnmatchedDirective = lockedProject
        ? false
        : itemMatch.hasDirective && !itemMatch.project
          ? true
          : !itemMatch.project && explicitMatch.hasDirective && !explicitMatch.project;

      if (!lockedProject && itemMatch.hasDirective && !itemMatch.project) {
        hasUnmatchedDirective = true;
        if (!sawUnmatchedItemDirective && itemMatch.unmatchedHint) {
          sawUnmatchedItemDirective = itemMatch.unmatchedHint;
        }
      }

      // Preserve the full original message for single-item captures (so "проект вентиль ..." stays visible in history and dedup stays accurate)
      const originalExcerpt =
        items.length === 1 ? parsed.data.text : itemRawExcerpt;

      let summary = (item.processedSummary || itemRawExcerpt.slice(0, 180)).trim();
      if (itemExplicitProject) {
        summary = cleanSummaryFromProjectDirective(summary, itemExplicitProject);
      }
      if (!summary) {
        summary = fallbackText.slice(0, 180);
      }

      const category = item.category || user.settingsJson.defaultCategory || 'Работа';
      const autoProjectId = itemExplicitProject ? itemExplicitProject.id : null;

      const noteResult = await createNote(user.id, {
        originalText: originalExcerpt,
        processedSummary: summary,
        type: item.type,
        category,
        tags: (item.tags ?? []).map((t) => t.replace(/^#/, '').trim().toLowerCase()).filter(Boolean),
        projectId: autoProjectId,
        parentCaptureId: captureGroupId,
        latitude: parsed.data.latitude ?? null,
        longitude: parsed.data.longitude ?? null,
        locationLabel: parsed.data.locationLabel ?? null,
        clarificationQuestion: i === 0 ? analysis.clarificationQuestion : null,
      });

      if (noteResult.duplicate) {
        skippedDuplicates.push({
          text: summary,
          reason: 'Такая запись уже есть в вашей базе данных.',
        });
        continue;
      }

      const savedNote = serializeNote(noteResult.note);
      savedNotes.push(savedNote);

      if (autoProjectId && savedNote.projectId === autoProjectId && itemExplicitProject) {
        autoLinkedProjectNames.add(itemExplicitProject.name);
        await appendProjectHistory(
          user.id,
          autoProjectId,
          `Добавлена запись: «${savedNote.processedSummary}»`,
        );
      }

      // Save unambiguous decisions immediately and link to source note (and matched project if any)
      if (item.isDecision && item.decisionTitle) {
        const decisionRow = await createDecision(user.id, {
          title: item.decisionTitle,
          description: item.decisionDescription || summary,
          projectId: savedNote.projectId,
          sourceNoteId: savedNote.id,
        });
        savedDecisions.push(serializeDecision(decisionRow));
      }

      // Propose concrete tasks (user confirms or edits before saving to Tasks table)
      if (item.hasConcreteAction && item.taskProposal && item.taskProposal.title.trim()) {
        const normTitle = item.taskProposal.title.trim().toLowerCase();
        const isPossibleDup = activeTaskTitlesLower.has(normTitle);
        const suggestedProjId =
          savedNote.projectId ??
          (!itemHasUnmatchedDirective &&
          item.projectSuggestion?.existingProjectId &&
          validProjectIds.has(item.projectSuggestion.existingProjectId)
            ? item.projectSuggestion.existingProjectId
            : null);
        proposedTasks.push({
          tempId: crypto.randomUUID(),
          title: item.taskProposal.title.trim(),
          description: item.taskProposal.description || summary,
          priority: item.taskProposal.priority || 'normal',
          dueDate:
            item.taskProposal.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(item.taskProposal.dueDate)
              ? item.taskProposal.dueDate
              : null,
          category,
          projectId: suggestedProjId,
          suggestedProjectName: null,
          sourceNoteId: savedNote.id,
          duplicateWarning: isPossibleDup ? 'Похожая активная задача уже существует.' : null,
        });
      }

      // Propose project link ONLY for existing projects (never propose creating new projects)
      if (
        !savedNote.projectId &&
        !itemHasUnmatchedDirective &&
        item.projectSuggestion?.existingProjectId &&
        validProjectIds.has(item.projectSuggestion.existingProjectId)
      ) {
        const existProj = projectById.get(item.projectSuggestion.existingProjectId) ?? null;
        if (existProj) {
          proposedProjectLinks.push({
            noteId: savedNote.id,
            noteSummary: savedNote.processedSummary,
            existingProjectId: existProj.id,
            existingProjectName: existProj.name,
            newProjectName: null,
            reason: item.projectSuggestion.reason || 'Смысловая связь с проектом.',
          });
        }
      }
    }

    let secretaryComment = analysis.secretaryComment;
    if (autoLinkedProjectNames.size > 0) {
      const namesList = Array.from(autoLinkedProjectNames)
        .map((n) => `«${n}»`)
        .join(', ');
      const suffix =
        autoLinkedProjectNames.size === 1
          ? `Сразу добавлено в проект ${namesList}.`
          : `Сразу добавлено в проекты: ${namesList}.`;
      secretaryComment = secretaryComment ? `${secretaryComment} ${suffix}` : suffix;
    } else if (hasUnmatchedDirective) {
      const notFoundMsg = sawUnmatchedItemDirective
        ? `Проект «${sawUnmatchedItemDirective}» не найден среди существующих — новый проект не создан, заметка сохранена без проекта.`
        : 'Указанный проект не найден среди существующих — новый проект не создан, заметка сохранена без проекта.';
      secretaryComment = secretaryComment ? `${secretaryComment} ${notFoundMsg}` : notFoundMsg;
    }

    res.json({
      savedNotes,
      savedDecisions,
      proposedTasks,
      proposedProjectLinks,
      skippedDuplicates,
      clarificationQuestion: analysis.clarificationQuestion,
      secretaryComment,
    });
  } catch (error) {
    console.error('POST /api/ai/capture error:', error);
    sendAIError(res, error, 'Ошибка AI-обработки.');
  }
});

// Direct Note CRUD
app.post('/api/notes', requireAuth, async (req: AuthRequest, res: Response) => {
  const parsed = createNoteSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Проверьте текст заметки.' });
    return;
  }
  try {
    const user = resolveUser(req);
    let resolvedProjectId = parsed.data.projectId ?? null;
    let resolvedSummary = parsed.data.processedSummary;
    let matchedProjectName: string | null = null;
    let unmatchedProjectHint: string | null = null;
    let unmatchedDirective = false;

    const workspace = await getBootstrapData(user.id);
    if (resolvedProjectId) {
      const explicitProj = workspace.projects.find((p) => p.id === resolvedProjectId);
      if (!explicitProj) {
        res.status(404).json({ error: 'Выбранный проект не найден.' });
        return;
      }
      matchedProjectName = explicitProj.name;
    } else {
      const match = matchExplicitProjectDirective(parsed.data.originalText, workspace.projects);
      if (match.project) {
        resolvedProjectId = match.project.id;
        matchedProjectName = match.project.name;
        if (!resolvedSummary || resolvedSummary === parsed.data.originalText.slice(0, 180)) {
          resolvedSummary = match.cleanedText
            ? capitalizeFirstLetter(match.cleanedText).slice(0, 180)
            : parsed.data.originalText.slice(0, 180);
        }
      } else if (match.hasDirective) {
        unmatchedDirective = true;
        unmatchedProjectHint = match.unmatchedHint;
      }
    }

    const result = await createNote(user.id, {
      originalText: parsed.data.originalText,
      processedSummary: resolvedSummary || parsed.data.originalText.slice(0, 180),
      type: parsed.data.type || 'thought',
      category: parsed.data.category || user.settingsJson.defaultCategory || 'Работа',
      tags: parsed.data.tags ?? [],
      projectId: resolvedProjectId,
      latitude: parsed.data.latitude ?? null,
      longitude: parsed.data.longitude ?? null,
      locationLabel: parsed.data.locationLabel ?? null,
      isArchived: parsed.data.isArchived ?? false,
      skipDuplicateCheck: parsed.data.skipDuplicateCheck,
    });
    if (result.duplicate) {
      res.status(409).json({
        error: 'Похожая запись уже сохранена в базе данных.',
        duplicateNote: serializeNote(result.note),
      });
      return;
    }

    if (matchedProjectName && result.note.projectId === resolvedProjectId && resolvedProjectId) {
      await appendProjectHistory(
        user.id,
        resolvedProjectId,
        `Добавлена запись: «${result.note.processedSummary}»`,
      );
    }

    res.status(201).json({
      note: serializeNote(result.note),
      matchedProjectName,
      unmatchedDirective,
      unmatchedProjectHint,
    });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Ошибка сохранения заметки.' });
  }
});

app.patch('/api/notes/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  const id = parsePositiveId(req.params.id);
  const parsed = updateNoteSchema.safeParse(req.body);
  if (!id || !parsed.success) {
    res.status(400).json({ error: 'Некорректные данные для обновления заметки.' });
    return;
  }
  try {
    const user = resolveUser(req);
    const updated = await updateNote(user.id, id, parsed.data);
    if (!updated) {
      res.status(404).json({ error: 'Заметка не найдена.' });
      return;
    }
    res.json({ note: serializeNote(updated) });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Ошибка обновления заметки.' });
  }
});

app.post('/api/notes/archive', requireAuth, async (req: AuthRequest, res: Response) => {
  const parsed = archiveNotesSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Выберите хотя бы одну запись для архивации.' });
    return;
  }
  try {
    const user = resolveUser(req);
    const updatedNotes = await setNotesArchived(
      user.id,
      parsed.data.noteIds,
      parsed.data.isArchived,
    );
    if (updatedNotes.length === 0) {
      res.status(404).json({ error: 'Выбранные записи не найдены.' });
      return;
    }
    res.json({
      updatedCount: updatedNotes.length,
      notes: updatedNotes.map(serializeNote),
    });
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : 'Ошибка изменения архивного статуса записей.',
    });
  }
});

app.delete('/api/notes/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Некорректный ID заметки.' });
    return;
  }
  try {
    const user = resolveUser(req);
    const deleted = await deleteNote(user.id, id);
    if (!deleted) {
      res.status(404).json({ error: 'Заметка не найдена.' });
      return;
    }
    res.json({ deletedId: deleted.id });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Ошибка удаления заметки.' });
  }
});

// Task CRUD
app.post('/api/tasks', requireAuth, async (req: AuthRequest, res: Response) => {
  const parsed = createTaskSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Проверьте название и поля задачи.' });
    return;
  }
  try {
    const user = resolveUser(req);
    const result = await createTask(user.id, {
      ...parsed.data,
      dueDate: parsed.data.dueDate || null,
    });
    if (result.duplicate) {
      res.status(409).json({
        error: 'Активная задача с таким названием уже существует.',
        duplicateTask: serializeTask(result.task),
      });
      return;
    }
    res.status(201).json({ task: serializeTask(result.task) });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Ошибка создания задачи.' });
  }
});

app.patch('/api/tasks/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  const id = parsePositiveId(req.params.id);
  const parsed = updateTaskSchema.safeParse(req.body);
  if (!id || !parsed.success) {
    res.status(400).json({ error: 'Некорректные данные для обновления задачи.' });
    return;
  }
  try {
    const user = resolveUser(req);
    const updated = await updateTask(user.id, id, {
      ...parsed.data,
      dueDate: parsed.data.dueDate === undefined ? undefined : parsed.data.dueDate || null,
    });
    if (!updated) {
      res.status(404).json({ error: 'Задача не найдена.' });
      return;
    }
    res.json({ task: serializeTask(updated) });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Ошибка обновления задачи.' });
  }
});

app.delete('/api/tasks/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Некорректный ID задачи.' });
    return;
  }
  try {
    const user = resolveUser(req);
    const deleted = await deleteTask(user.id, id);
    if (!deleted) {
      res.status(404).json({ error: 'Задача не найдена.' });
      return;
    }
    res.json({ deletedId: deleted.id });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Ошибка удаления задачи.' });
  }
});

// Project CRUD
app.post('/api/projects', requireAuth, async (req: AuthRequest, res: Response) => {
  const parsed = createProjectSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Укажите название проекта.' });
    return;
  }
  try {
    const user = resolveUser(req);
    const proj = await createProject(user.id, parsed.data);
    res.status(201).json({ project: serializeProject(proj) });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Ошибка создания проекта.' });
  }
});

app.patch('/api/projects/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  const id = parsePositiveId(req.params.id);
  const parsed = updateProjectSchema.safeParse(req.body);
  if (!id || !parsed.success) {
    res.status(400).json({ error: 'Некорректные данные проекта.' });
    return;
  }
  try {
    const user = resolveUser(req);
    const updated = await updateProject(user.id, id, parsed.data);
    if (!updated) {
      res.status(404).json({ error: 'Проект не найден.' });
      return;
    }
    res.json({ project: serializeProject(updated) });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Ошибка обновления проекта.' });
  }
});

app.delete('/api/projects/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Некорректный ID проекта.' });
    return;
  }
  try {
    const user = resolveUser(req);
    const deleted = await deleteProject(user.id, id);
    if (!deleted) {
      res.status(404).json({ error: 'Проект не найден.' });
      return;
    }
    res.json({ deletedId: deleted.id });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Ошибка удаления проекта.' });
  }
});

app.post('/api/projects/:id/link-note', requireAuth, async (req: AuthRequest, res: Response) => {
  const projectId = parsePositiveId(req.params.id);
  const parsed = z.object({ noteId: z.number().int().positive() }).safeParse(req.body);
  if (!projectId || !parsed.success) {
    res.status(400).json({ error: 'Некорректные параметры привязки.' });
    return;
  }
  try {
    const user = resolveUser(req);
    const updatedNote = await updateNote(user.id, parsed.data.noteId, { projectId });
    if (!updatedNote) {
      res.status(404).json({ error: 'Заметка не найдена.' });
      return;
    }
    if (updatedNote.projectId !== projectId) {
      res.status(404).json({ error: 'Проект не найден или недоступен.' });
      return;
    }
    await appendProjectHistory(user.id, projectId, `Привязана запись: «${updatedNote.processedSummary}»`);
    res.json({ note: serializeNote(updatedNote) });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Ошибка привязки к проекту.' });
  }
});

app.post('/api/projects/:id/link-notes', requireAuth, async (req: AuthRequest, res: Response) => {
  const projectId = parsePositiveId(req.params.id);
  const parsed = z
    .object({ noteIds: z.array(z.number().int().positive()).min(1).max(200) })
    .safeParse(req.body);
  if (!projectId || !parsed.success) {
    res.status(400).json({ error: 'Выберите проект и хотя бы одну запись.' });
    return;
  }
  try {
    const user = resolveUser(req);
    const result = await assignNotesToProject(user.id, projectId, parsed.data.noteIds);
    if (!result.projectFound) {
      res.status(404).json({ error: 'Проект не найден или недоступен.' });
      return;
    }
    if (result.updatedNotes.length === 0) {
      res.status(404).json({ error: 'Выбранные записи не найдены.' });
      return;
    }
    res.json({
      updatedCount: result.updatedNotes.length,
      notes: result.updatedNotes.map(serializeNote),
    });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Ошибка привязки записей к проекту.' });
  }
});

// Decision CRUD
app.post('/api/decisions', requireAuth, async (req: AuthRequest, res: Response) => {
  const parsed = createDecisionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Укажите заголовок решения.' });
    return;
  }
  try {
    const user = resolveUser(req);
    const created = await createDecision(user.id, parsed.data);
    res.status(201).json({ decision: serializeDecision(created) });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Ошибка сохранения решения.' });
  }
});

app.delete('/api/decisions/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Некорректный ID решения.' });
    return;
  }
  try {
    const user = resolveUser(req);
    const deleted = await deleteDecision(user.id, id);
    if (!deleted) {
      res.status(404).json({ error: 'Решение не найдено.' });
      return;
    }
    res.json({ deletedId: deleted.id });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Ошибка удаления решения.' });
  }
});

// AI Intelligent Search (natural-language Q&A over PostgreSQL records)
app.post('/api/ai/ask', requireAuth, async (req: AuthRequest, res: Response) => {
  const parsed = z
    .object({
      question: z.string().trim().min(2).max(1000),
      clientDate: z.string().max(20).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Введите вопрос для поиска по базе.' });
    return;
  }
  try {
    const user = resolveUser(req);
    const workspace = await getBootstrapData(user.id);
    const { todayIso } = getTodayInfo(parsed.data.clientDate);

    const result = await answerKnowledgeQuery({
      question: parsed.data.question,
      todayIso,
      projects: workspace.projects.map((p) => ({
        id: p.id,
        name: p.name,
        status: p.status,
        goal: p.goal,
        description: p.description,
      })),
      notes: workspace.notes.map((n) => ({
        id: n.id,
        originalText: n.originalText,
        summary: n.processedSummary,
        type: n.type,
        category: n.category,
        tags: n.tags,
        projectId: n.projectId,
        createdAt: n.createdAt,
      })),
      tasks: workspace.tasks.map((t) => ({
        id: t.id,
        title: t.title,
        description: t.description,
        status: t.status,
        priority: t.priority,
        dueDate: t.dueDate,
        projectId: t.projectId,
        createdAt: t.createdAt,
      })),
      decisions: workspace.decisions.map((d) => ({
        id: d.id,
        title: d.title,
        description: d.description,
        projectId: d.projectId,
        createdAt: d.createdAt,
      })),
    });

    res.json(result);
  } catch (error) {
    console.error('POST /api/ai/ask error:', error);
    sendAIError(res, error, 'Ошибка поиска по базе.');
  }
});

// AI Daily Review («Подвести итоги дня»)
app.post('/api/ai/daily-review', requireAuth, async (req: AuthRequest, res: Response) => {
  const parsed = z.object({ clientDate: z.string().max(20).optional() }).safeParse(req.body ?? {});
  try {
    const user = resolveUser(req);
    const workspace = await getBootstrapData(user.id);
    const { todayIso } = getTodayInfo(parsed.success ? parsed.data.clientDate : undefined);

    const completedToday = workspace.tasks
      .filter((t) => t.completedAt && t.completedAt.slice(0, 10) === todayIso)
      .map((t) => ({ id: t.id, title: t.title, category: t.category }));

    const openTasks = workspace.tasks.filter(
      (t) => t.status === 'new' || t.status === 'in_progress' || t.status === 'deferred',
    );
    const dueToday = openTasks
      .filter((t) => t.dueDate === todayIso)
      .map((t) => ({ id: t.id, title: t.title, status: t.status, priority: t.priority, dueDate: t.dueDate }));
    const overdueTasks = openTasks
      .filter((t) => t.dueDate && t.dueDate < todayIso)
      .map((t) => ({ id: t.id, title: t.title, status: t.status, priority: t.priority, dueDate: t.dueDate }));

    const todayNotes = workspace.notes
      .filter((n) => !n.isArchived && n.createdAt.slice(0, 10) === todayIso)
      .map((n) => ({ id: n.id, summary: n.processedSummary, type: n.type, category: n.category }));
    const todayDecisions = workspace.decisions
      .filter((d) => d.createdAt.slice(0, 10) === todayIso)
      .map((d) => ({ id: d.id, title: d.title, description: d.description }));

    const summary = await generateDailySummary({
      todayIso,
      completedToday,
      dueToday,
      overdueTasks,
      openTasks: openTasks.slice(0, 25).map((t) => ({
        id: t.id,
        title: t.title,
        status: t.status,
        priority: t.priority,
        dueDate: t.dueDate,
      })),
      todayNotes,
      todayDecisions,
    });

    const saved = await saveDailyReview(user.id, todayIso, summary);
    res.json({
      review: {
        id: saved.id,
        reviewDate: saved.reviewDate,
        summaryJson: saved.summaryJson,
        createdAt: saved.createdAt.toISOString(),
      },
    });
  } catch (error) {
    console.error('POST /api/ai/daily-review error:', error);
    sendAIError(res, error, 'Ошибка формирования итогов дня.');
  }
});

// Export entire database to JSON backup
app.get('/api/export', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const user = resolveUser(req);
    const data = await getBootstrapData(user.id);
    const backup = {
      version: 1,
      exportedAt: new Date().toISOString(),
      app: 'Мой AI-секретарь — Second Brain',
      categories: data.categories,
      projects: data.projects,
      notes: data.notes,
      tasks: data.tasks,
      decisions: data.decisions,
      dailyReviews: data.dailyReviews,
    };
    const dateStamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="second-brain-backup-${dateStamp}.json"`);
    res.send(JSON.stringify(backup, null, 2));
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : 'Ошибка экспорта базы.' });
  }
});

// Import backup JSON with duplicate protection and ID remapping
app.post('/api/import', requireAuth, async (req: AuthRequest, res: Response) => {
  const parsed = importBackupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Некорректный формат файла резервной копии JSON.' });
    return;
  }
  try {
    const user = resolveUser(req);
    const backup = parsed.data;
    const stats = { categories: 0, projects: 0, notes: 0, tasks: 0, decisions: 0, skipped: 0 };

    // Categories
    for (const c of backup.categories ?? []) {
      const name = typeof c === 'string' ? c : c.name;
      if (name.trim()) {
        await addCategory(user.id, name.trim());
        stats.categories++;
      }
    }

    // Projects (remap old ID -> new ID)
    const projectMap = new Map<number, number>();
    const existingWorkspace = await getBootstrapData(user.id);
    const existingProjectByName = new Map(
      existingWorkspace.projects.map((p) => [p.name.trim().toLowerCase(), p.id]),
    );
    for (const p of backup.projects ?? []) {
      const existingId = existingProjectByName.get(p.name.trim().toLowerCase());
      if (existingId) {
        if (p.id) projectMap.set(p.id, existingId);
        stats.skipped++;
        continue;
      }
      const created = await createProject(user.id, {
        name: p.name,
        description: p.description ?? '',
        goal: p.goal ?? '',
        status: p.status ?? 'active',
      });
      if (p.id) projectMap.set(p.id, created.id);
      existingProjectByName.set(p.name.trim().toLowerCase(), created.id);
      stats.projects++;
    }

    // Notes (remap old ID -> new ID)
    const noteMap = new Map<number, number>();
    for (const n of backup.notes ?? []) {
      const result = await createNote(user.id, {
        originalText: n.originalText,
        processedSummary: n.processedSummary,
        type: n.type ?? 'thought',
        category: n.category ?? 'Работа',
        tags: n.tags ?? [],
        projectId: n.projectId ? projectMap.get(n.projectId) ?? null : null,
        latitude: n.latitude ?? null,
        longitude: n.longitude ?? null,
        locationLabel: n.locationLabel ?? null,
        isArchived: Boolean(n.isArchived),
        archivedAt: n.archivedAt && !Number.isNaN(Date.parse(n.archivedAt)) ? new Date(n.archivedAt) : null,
      });
      if (n.id) noteMap.set(n.id, result.note.id);
      if (result.duplicate) stats.skipped++;
      else stats.notes++;
    }

    // Tasks
    for (const t of backup.tasks ?? []) {
      const result = await createTask(user.id, {
        title: t.title,
        description: t.description ?? '',
        status: t.status ?? 'new',
        priority: t.priority ?? 'normal',
        dueDate: t.dueDate ?? null,
        category: t.category ?? 'Задачи',
        projectId: t.projectId ? projectMap.get(t.projectId) ?? null : null,
        sourceNoteId: t.sourceNoteId ? noteMap.get(t.sourceNoteId) ?? null : null,
      });
      if (result.duplicate) stats.skipped++;
      else stats.tasks++;
    }

    // Decisions
    for (const d of backup.decisions ?? []) {
      await createDecision(user.id, {
        title: d.title,
        description: d.description ?? '',
        projectId: d.projectId ? projectMap.get(d.projectId) ?? null : null,
        sourceNoteId: d.sourceNoteId ? noteMap.get(d.sourceNoteId) ?? null : null,
      });
      stats.decisions++;
    }

    res.json({ stats });
  } catch (error) {
    console.error('POST /api/import error:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Ошибка импорта базы.' });
  }
});

// Mount Vite in dev or static dist in production
async function startServer() {
  const isProd = process.env['NODE_ENV'] === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.webmanifest') || filePath.endsWith('manifest.json')) {
            res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-cache');
          } else if (
            filePath.endsWith('/sw.js') ||
            filePath.endsWith('/registerSW.js') ||
            /\/workbox-[^/]+\.js$/.test(filePath)
          ) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            if (filePath.endsWith('/sw.js')) {
              res.setHeader('Service-Worker-Allowed', '/');
            }
          }
        },
      }),
    );
    app.get('*', (req: Request, res: Response) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'API route not found' });
        return;
      }
      if (/\.(?:webmanifest|json|js|css|png|jpg|jpeg|svg|ico|woff2?)$/i.test(req.path)) {
        res.status(404).end();
        return;
      }
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build not found.');
      }
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });

  const shutdown = (signal: string) => {
    console.log(`Received ${signal}, shutting down gracefully...`);
    server.close(async () => {
      try {
        await closePool();
      } catch (err) {
        console.error('Error closing PostgreSQL pool:', err);
      }
      process.exit(0);
    });
    setTimeout(() => {
      console.error('Forced shutdown after timeout.');
      process.exit(1);
    }, 10000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
