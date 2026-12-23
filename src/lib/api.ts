import { authFetch } from './auth';
import { getTodayIso } from './utils';
import type {
  AIErrorDetails,
  AdminUsersResponse,
  AllowedEmailRecord,
  AskResult,
  AuditLogRecord,
  AuthMeResponse,
  BootstrapPayload,
  CaptureResult,
  CategoryRecord,
  DailyReviewRecord,
  DecisionRecord,
  NoteRecord,
  NoteType,
  ProjectRecord,
  ProjectStatus,
  TaskPriority,
  TaskRecord,
  TaskStatus,
  UserProfile,
  UserRole,
  UserSettingsData,
} from '../shared/types';

export class ApiError extends Error {
  status: number;
  code?: string;
  details?: AIErrorDetails;

  constructor(message: string, status: number, code?: string, details?: AIErrorDetails) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  const text = await res.text();
  let data: unknown = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      throw new ApiError(`Ошибка сервера (${res.status}).`, res.status);
    }
  }
  if (!res.ok) {
    const errMsg =
      typeof data === 'object' && data && 'error' in data && typeof (data as { error: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `Ошибка запроса (${res.status}).`;
    const errCode =
      typeof data === 'object' && data && 'code' in data && typeof (data as { code: unknown }).code === 'string'
        ? (data as { code: string }).code
        : undefined;
    const errDetails =
      typeof data === 'object' && data && 'details' in data && typeof (data as { details: unknown }).details === 'object' && (data as { details: unknown }).details !== null
        ? (data as { details: AIErrorDetails }).details
        : undefined;
    throw new ApiError(errMsg, res.status, errCode, errDetails);
  }
  return data as T;
}

export const api = {
  async authMe(): Promise<AuthMeResponse & { revokedReason?: string | null }> {
    const res = await authFetch('/api/auth/me');
    return parseJsonOrThrow(res);
  },

  async logout(): Promise<void> {
    const res = await authFetch('/api/auth/logout', { method: 'POST' });
    await parseJsonOrThrow(res);
  },

  async bootstrap(): Promise<BootstrapPayload> {
    const res = await authFetch('/api/bootstrap');
    return parseJsonOrThrow<BootstrapPayload>(res);
  },

  // Admin API (strictly enforced by backend requireAdmin middleware)
  async adminGetUsers(filters?: {
    search?: string;
    role?: string;
    status?: string;
  }): Promise<AdminUsersResponse> {
    const params = new URLSearchParams();
    if (filters?.search?.trim()) params.set('search', filters.search.trim());
    if (filters?.role && filters.role !== 'all') params.set('role', filters.role);
    if (filters?.status && filters.status !== 'all') params.set('status', filters.status);
    const qs = params.toString();
    const res = await authFetch(`/api/admin/users${qs ? `?${qs}` : ''}`);
    return parseJsonOrThrow<AdminUsersResponse>(res);
  },

  async adminAddAllowedEmail(payload: {
    email: string;
    assignedRole: UserRole;
    comment?: string | null;
  }): Promise<{ allowedEmail: AllowedEmailRecord }> {
    const res = await authFetch('/api/admin/allowed-emails', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return parseJsonOrThrow(res);
  },

  async adminUpdateAllowedEmail(
    id: number,
    patch: { assignedRole?: UserRole; isActive?: boolean; comment?: string | null },
  ): Promise<{ allowedEmail: AllowedEmailRecord }> {
    const res = await authFetch(`/api/admin/allowed-emails/${id}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
    return parseJsonOrThrow(res);
  },

  async adminDeleteAllowedEmail(id: number): Promise<{ deletedId: number; email: string }> {
    const res = await authFetch(`/api/admin/allowed-emails/${id}`, {
      method: 'DELETE',
    });
    return parseJsonOrThrow(res);
  },

  async adminUpdateUser(
    id: number,
    patch: { name?: string | null; comment?: string | null; role?: UserRole; isActive?: boolean },
  ): Promise<{ user: UserProfile }> {
    const res = await authFetch(`/api/admin/users/${id}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
    return parseJsonOrThrow(res);
  },

  async adminUpdateUserRole(id: number, role: UserRole): Promise<{ user: UserProfile }> {
    const res = await authFetch(`/api/admin/users/${id}/role`, {
      method: 'PUT',
      body: JSON.stringify({ role }),
    });
    return parseJsonOrThrow(res);
  },

  async adminUpdateUserStatus(id: number, isActive: boolean): Promise<{ user: UserProfile }> {
    const res = await authFetch(`/api/admin/users/${id}/status`, {
      method: 'PUT',
      body: JSON.stringify({ isActive }),
    });
    return parseJsonOrThrow(res);
  },

  async adminDeleteUser(id: number): Promise<{ deletedId: number; email: string }> {
    const res = await authFetch(`/api/admin/users/${id}`, {
      method: 'DELETE',
    });
    return parseJsonOrThrow(res);
  },

  async adminGetAuditLogs(limit = 100): Promise<{ logs: AuditLogRecord[] }> {
    const res = await authFetch(`/api/admin/audit-logs?limit=${limit}`);
    return parseJsonOrThrow(res);
  },

  async updateSettings(patch: Partial<UserSettingsData>): Promise<{ settings: UserSettingsData }> {
    const res = await authFetch('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    return parseJsonOrThrow(res);
  },

  async addCategory(name: string): Promise<{ category: CategoryRecord }> {
    const res = await authFetch('/api/categories', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
    return parseJsonOrThrow(res);
  },

  async deleteCategory(id: number): Promise<{ deletedId: number }> {
    const res = await authFetch(`/api/categories/${id}`, { method: 'DELETE' });
    return parseJsonOrThrow(res);
  },

  async captureThought(payload: {
    text: string;
    latitude?: number | null;
    longitude?: number | null;
    locationLabel?: string | null;
    parentNoteId?: number | null;
    projectId?: number | null;
  }): Promise<CaptureResult> {
    const res = await authFetch('/api/ai/capture', {
      method: 'POST',
      body: JSON.stringify({ ...payload, clientDate: getTodayIso() }),
    });
    return parseJsonOrThrow<CaptureResult>(res);
  },

  async createNote(payload: {
    originalText: string;
    processedSummary?: string;
    type?: NoteType;
    category?: string;
    tags?: string[];
    projectId?: number | null;
    latitude?: number | null;
    longitude?: number | null;
    locationLabel?: string | null;
    skipDuplicateCheck?: boolean;
  }): Promise<{
    note: NoteRecord;
    matchedProjectName?: string | null;
    unmatchedDirective?: boolean;
    unmatchedProjectHint?: string | null;
  }> {
    const res = await authFetch('/api/notes', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return parseJsonOrThrow(res);
  },

  async updateNote(
    id: number,
    patch: Partial<{
      originalText: string;
      processedSummary: string;
      type: NoteType;
      category: string;
      tags: string[];
      projectId: number | null;
      clarificationQuestion: string | null;
      isArchived: boolean;
    }>,
  ): Promise<{ note: NoteRecord }> {
    const res = await authFetch(`/api/notes/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    return parseJsonOrThrow(res);
  },

  async setNotesArchived(
    noteIds: number[],
    isArchived: boolean,
  ): Promise<{ updatedCount: number; notes: NoteRecord[] }> {
    const res = await authFetch('/api/notes/archive', {
      method: 'POST',
      body: JSON.stringify({ noteIds, isArchived }),
    });
    return parseJsonOrThrow(res);
  },

  async deleteNote(id: number): Promise<{ deletedId: number }> {
    const res = await authFetch(`/api/notes/${id}`, { method: 'DELETE' });
    return parseJsonOrThrow(res);
  },

  async createTask(payload: {
    title: string;
    description?: string;
    status?: TaskStatus;
    priority?: TaskPriority;
    dueDate?: string | null;
    category?: string;
    projectId?: number | null;
    sourceNoteId?: number | null;
    skipDuplicateCheck?: boolean;
  }): Promise<{ task: TaskRecord }> {
    const res = await authFetch('/api/tasks', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return parseJsonOrThrow(res);
  },

  async updateTask(
    id: number,
    patch: Partial<{
      title: string;
      description: string;
      status: TaskStatus;
      priority: TaskPriority;
      dueDate: string | null;
      category: string;
      projectId: number | null;
    }>,
  ): Promise<{ task: TaskRecord }> {
    const res = await authFetch(`/api/tasks/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    return parseJsonOrThrow(res);
  },

  async deleteTask(id: number): Promise<{ deletedId: number }> {
    const res = await authFetch(`/api/tasks/${id}`, { method: 'DELETE' });
    return parseJsonOrThrow(res);
  },

  async createProject(payload: {
    name: string;
    description?: string;
    goal?: string;
    status?: ProjectStatus;
  }): Promise<{ project: ProjectRecord }> {
    const res = await authFetch('/api/projects', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return parseJsonOrThrow(res);
  },

  async updateProject(
    id: number,
    patch: Partial<{
      name: string;
      description: string;
      goal: string;
      status: ProjectStatus;
      historyEntry: string;
    }>,
  ): Promise<{ project: ProjectRecord }> {
    const res = await authFetch(`/api/projects/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    return parseJsonOrThrow(res);
  },

  async deleteProject(id: number): Promise<{ deletedId: number }> {
    const res = await authFetch(`/api/projects/${id}`, { method: 'DELETE' });
    return parseJsonOrThrow(res);
  },

  async linkNoteToProject(projectId: number, noteId: number): Promise<{ note: NoteRecord }> {
    const res = await authFetch(`/api/projects/${projectId}/link-note`, {
      method: 'POST',
      body: JSON.stringify({ noteId }),
    });
    return parseJsonOrThrow(res);
  },

  async linkNotesToProject(
    projectId: number,
    noteIds: number[],
  ): Promise<{ updatedCount: number; notes: NoteRecord[] }> {
    const res = await authFetch(`/api/projects/${projectId}/link-notes`, {
      method: 'POST',
      body: JSON.stringify({ noteIds }),
    });
    return parseJsonOrThrow(res);
  },

  async createDecision(payload: {
    title: string;
    description?: string;
    projectId?: number | null;
    sourceNoteId?: number | null;
  }): Promise<{ decision: DecisionRecord }> {
    const res = await authFetch('/api/decisions', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return parseJsonOrThrow(res);
  },

  async deleteDecision(id: number): Promise<{ deletedId: number }> {
    const res = await authFetch(`/api/decisions/${id}`, { method: 'DELETE' });
    return parseJsonOrThrow(res);
  },

  async ask(question: string): Promise<AskResult> {
    const res = await authFetch('/api/ai/ask', {
      method: 'POST',
      body: JSON.stringify({ question, clientDate: getTodayIso() }),
    });
    return parseJsonOrThrow<AskResult>(res);
  },

  async generateDailyReview(): Promise<{ review: DailyReviewRecord }> {
    const res = await authFetch('/api/ai/daily-review', {
      method: 'POST',
      body: JSON.stringify({ clientDate: getTodayIso() }),
    });
    return parseJsonOrThrow(res);
  },

  async downloadExport(): Promise<void> {
    const res = await authFetch('/api/export');
    if (!res.ok) {
      throw new Error('Не удалось экспортировать базу данных.');
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `second-brain-backup-${getTodayIso()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },

  async importBackup(jsonData: unknown): Promise<{
    stats: { categories: number; projects: number; notes: number; tasks: number; decisions: number; skipped: number };
  }> {
    const res = await authFetch('/api/import', {
      method: 'POST',
      body: JSON.stringify(jsonData),
    });
    return parseJsonOrThrow(res);
  },
};
