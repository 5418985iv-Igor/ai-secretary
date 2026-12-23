export const DEFAULT_CATEGORIES = [
  'Работа',
  'Проекты',
  'Идеи',
  'Задачи',
  'Личное',
  'Обучение',
  'Финансы',
  'Покупки',
  'Важная информация',
  'Архив',
] as const;

export type NoteType =
  | 'thought'
  | 'idea'
  | 'task'
  | 'reminder'
  | 'decision'
  | 'fact'
  | 'event'
  | 'question';

export type TaskStatus = 'new' | 'in_progress' | 'done' | 'deferred' | 'cancelled';
export type TaskPriority = 'low' | 'normal' | 'high' | 'critical';
export type ProjectStatus = 'idea' | 'active' | 'paused' | 'completed' | 'archived';

export const NOTE_TYPE_LABELS: Record<NoteType, string> = {
  thought: 'Мысль',
  idea: 'Идея',
  task: 'Задача',
  reminder: 'Напоминание',
  decision: 'Решение',
  fact: 'Факт',
  event: 'Встреча / событие',
  question: 'Вопрос к изучению',
};

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  new: 'Новая',
  in_progress: 'В работе',
  done: 'Выполнена',
  deferred: 'Отложена',
  cancelled: 'Отменена',
};

export const TASK_PRIORITY_LABELS: Record<TaskPriority, string> = {
  low: 'Низкий',
  normal: 'Обычный',
  high: 'Высокий',
  critical: 'Критический',
};

export const PROJECT_STATUS_LABELS: Record<ProjectStatus, string> = {
  idea: 'Идея',
  active: 'В работе',
  paused: 'На паузе',
  completed: 'Завершён',
  archived: 'В архиве',
};

export interface CategoryRecord {
  id: number;
  name: string;
  isDefault: boolean;
  sortOrder: number;
}

export interface ProjectHistoryItem {
  date: string;
  summary: string;
}

export interface ProjectRecord {
  id: number;
  name: string;
  description: string;
  goal: string;
  status: ProjectStatus;
  historyJson: ProjectHistoryItem[];
  createdAt: string;
  updatedAt: string;
}

export interface NoteRecord {
  id: number;
  originalText: string;
  processedSummary: string;
  type: NoteType;
  category: string;
  tags: string[];
  projectId: number | null;
  parentCaptureId: string | null;
  latitude: number | null;
  longitude: number | null;
  locationLabel: string | null;
  clarificationQuestion: string | null;
  isArchived: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TaskRecord {
  id: number;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  dueDate: string | null;
  category: string;
  projectId: number | null;
  sourceNoteId: number | null;
  createdAt: string;
  completedAt: string | null;
  updatedAt: string;
}

export interface DecisionRecord {
  id: number;
  title: string;
  description: string;
  projectId: number | null;
  sourceNoteId: number | null;
  createdAt: string;
}

export interface DailyReviewData {
  narrative: string;
  done: string[];
  remaining: string[];
  decisions: string[];
  rescheduleSuggestions: { taskId?: number; title: string; reason: string; suggestedDate?: string }[];
  tomorrowFocus: string[];
}

export interface DailyReviewRecord {
  id: number;
  reviewDate: string;
  summaryJson: DailyReviewData;
  createdAt: string;
}

export interface UserSettingsData {
  autoGeolocation: boolean;
  theme: 'light' | 'dark' | 'system';
  defaultCategory: string;
}

export type UserRole = 'admin' | 'user';

export type VerificationPurpose = 'register' | 'login' | 'reset_password';

export interface UserProfile {
  id: number;
  email: string;
  name: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  photoUrl: string | null;
  role: UserRole;
  isActive: boolean;
  emailVerified: boolean;
  hasPassword: boolean;
  createdAt: string;
  lastLoginAt: string | null;
  settings: UserSettingsData;
}

export interface UserSessionRecord {
  id: number;
  deviceLabel: string;
  ipAddress: string | null;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
  isCurrent: boolean;
}

export interface AuthConfigStatus {
  smtpConfigured: boolean;
  missingSmtp: string[];
  initialAdminConfigured: boolean;
  hasActiveAdmin: boolean;
  codeTtlMinutes: number;
  resendCooldownSeconds: number;
}

export interface AuthMeResponse {
  authenticated: boolean;
  user: UserProfile | null;
  config: AuthConfigStatus;
  currentSessionId?: number | null;
}

export interface AuthCodeChallengeResponse {
  status: 'code_sent';
  email: string;
  purpose: VerificationPurpose;
  expiresInSeconds: number;
  resendAfterSeconds: number;
  message: string;
}

export interface AllowedEmailRecord {
  id: number;
  email: string;
  assignedRole: UserRole;
  isActive: boolean;
  comment: string | null;
  createdAt: string;
  createdBy: number | null;
  createdByEmail: string | null;
  updatedAt: string;
  isRegistered: boolean;
  userId: number | null;
  isInitialAdmin: boolean;
}

export interface AdminUserRecord {
  id: number;
  email: string;
  name: string | null;
  avatarUrl: string | null;
  role: UserRole;
  isActive: boolean;
  hasPassword: boolean;
  emailVerified: boolean;
  activeSessionsCount: number;
  comment: string | null;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
  inWhitelist: boolean;
  whitelistActive: boolean;
  allowedEmailId: number | null;
  isInitialAdmin: boolean;
}

export type AuditAction =
  | 'allowed_email_added'
  | 'allowed_email_updated'
  | 'allowed_email_deleted'
  | 'user_updated'
  | 'user_role_changed'
  | 'user_blocked'
  | 'user_unblocked'
  | 'user_deleted'
  | 'initial_admin_assigned'
  | 'password_changed'
  | 'password_reset'
  | 'session_revoked'
  | 'sessions_revoked_all';

export const AUDIT_ACTION_LABELS: Record<AuditAction, string> = {
  allowed_email_added: 'Email добавлен в белый список',
  allowed_email_updated: 'Запись белого списка изменена',
  allowed_email_deleted: 'Email удалён из белого списка',
  user_updated: 'Профиль пользователя изменён',
  user_role_changed: 'Роль пользователя изменена',
  user_blocked: 'Пользователь заблокирован',
  user_unblocked: 'Пользователь разблокирован',
  user_deleted: 'Пользователь удалён',
  initial_admin_assigned: 'Назначен первоначальный администратор',
  password_changed: 'Пароль изменён',
  password_reset: 'Пароль сброшен',
  session_revoked: 'Сессия завершена',
  sessions_revoked_all: 'Все сессии завершены',
};

export interface AuditLogRecord {
  id: number;
  actorUserId: number | null;
  actorEmail: string;
  action: AuditAction;
  targetUserId: number | null;
  targetEmail: string | null;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface AdminUsersResponse {
  users: AdminUserRecord[];
  allowedEmails: AllowedEmailRecord[];
  stats: {
    totalUsers: number;
    activeUsers: number;
    blockedUsers: number;
    pendingEmails: number;
    adminCount: number;
    activeAdminCount: number;
  };
  initialAdminConfigured: boolean;
  hasActiveAdmin: boolean;
}

export interface ProposedTask {
  tempId: string;
  title: string;
  description: string;
  priority: TaskPriority;
  dueDate: string | null;
  category: string;
  projectId: number | null;
  suggestedProjectName: string | null;
  sourceNoteId: number;
  duplicateWarning?: string | null;
}

export interface ProposedProjectLink {
  noteId: number;
  noteSummary: string;
  existingProjectId: number | null;
  existingProjectName: string | null;
  newProjectName: string | null;
  reason: string;
}

export interface CaptureResult {
  savedNotes: NoteRecord[];
  savedDecisions: DecisionRecord[];
  proposedTasks: ProposedTask[];
  proposedProjectLinks: ProposedProjectLink[];
  skippedDuplicates: { text: string; reason: string }[];
  clarificationQuestion: string | null;
  secretaryComment: string;
}

export interface AskCitation {
  kind: 'note' | 'task' | 'project' | 'decision';
  id: number;
  title: string;
  excerpt: string;
  createdAt?: string;
}

export interface AskResult {
  answer: string;
  citations: AskCitation[];
  foundCount: number;
}

export interface AIErrorDetails {
  category: string;
  provider: string;
  model: string;
  upstreamStatus?: number;
  upstreamCode?: string;
  upstreamType?: string;
  networkCode?: string;
  requestId?: string;
  rawMessage?: string;
  hint?: string;
}

export interface BootstrapPayload {
  user: UserProfile;
  categories: CategoryRecord[];
  projects: ProjectRecord[];
  notes: NoteRecord[];
  tasks: TaskRecord[];
  decisions: DecisionRecord[];
  dailyReviews: DailyReviewRecord[];
}
