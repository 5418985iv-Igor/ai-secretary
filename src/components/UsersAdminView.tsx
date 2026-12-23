import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  History,
  MailPlus,
  MonitorSmartphone,
  Pencil,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import {
  AUDIT_ACTION_LABELS,
  type AdminUserRecord,
  type AdminUsersResponse,
  type AllowedEmailRecord,
  type AuditLogRecord,
  type UserProfile,
  type UserRole,
  type UserSessionRecord,
} from '../shared/types';

interface UsersAdminViewProps {
  currentUser: UserProfile;
  onToast: (message: string, kind?: 'success' | 'error' | 'info') => void;
  onAccessLost: (reason?: string) => void;
}

type AdminSubTab = 'users' | 'whitelist' | 'audit';

interface ConfirmState {
  title: string;
  description: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<void>;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getInitials(name: string | null, email: string): string {
  const source = (name || email || '?').trim();
  const parts = source.split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0][0] ?? ''}${parts[1][0] ?? ''}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

function describeAuditDetails(log: AuditLogRecord): string {
  const d = log.details ?? {};
  const parts: string[] = [];
  if (d['assignedRole']) {
    parts.push(`роль: ${d['assignedRole'] === 'admin' ? 'Администратор' : 'Пользователь'}`);
  }
  if (d['previousRole'] && d['newRole'] && d['previousRole'] !== d['newRole']) {
    const prev = d['previousRole'] === 'admin' ? 'Администратор' : 'Пользователь';
    const next = d['newRole'] === 'admin' ? 'Администратор' : 'Пользователь';
    parts.push(`${prev} → ${next}`);
  }
  if (d['previousActive'] !== undefined && d['newActive'] !== undefined && d['previousActive'] !== d['newActive']) {
    parts.push(d['newActive'] ? 'активен' : 'заблокирован');
  }
  if (d['nameChanged']) {
    parts.push('имя обновлено');
  }
  return parts.join(', ') || '—';
}

export function UsersAdminView({ currentUser, onToast, onAccessLost }: UsersAdminViewProps) {
  const [subTab, setSubTab] = useState<AdminSubTab>('users');
  const [adminData, setAdminData] = useState<AdminUsersResponse | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Filters
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | UserRole>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'blocked' | 'pending'>('all');

  // Add to whitelist form
  const [newEmail, setNewEmail] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('user');
  const [newComment, setNewComment] = useState('');
  const [addingEmail, setAddingEmail] = useState(false);

  // Modals
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const [editingUser, setEditingUser] = useState<AdminUserRecord | null>(null);
  const [editNameValue, setEditNameValue] = useState('');
  const [editCommentValue, setEditCommentValue] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // Admin User Sessions Modal
  const [sessionsModalUser, setSessionsModalUser] = useState<AdminUserRecord | null>(null);
  const [userSessions, setUserSessions] = useState<UserSessionRecord[]>([]);
  const [userSessionsLoading, setUserSessionsLoading] = useState(false);
  const [revokingSessionId, setRevokingSessionId] = useState<number | 'all' | null>(null);

  const handleError = useCallback(
    (err: unknown, fallback: string) => {
      const maybeApi = err as { status?: number; code?: string; message?: string };
      if (maybeApi?.status === 401 || (maybeApi?.status === 403 && (maybeApi.code === 'USER_BLOCKED' || maybeApi.code === 'ACCESS_REVOKED'))) {
        onAccessLost(maybeApi.code);
        return;
      }
      onToast(maybeApi?.message || fallback, 'error');
    },
    [onAccessLost, onToast],
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [usersResp, logsResp] = await Promise.all([
        api.adminGetUsers({ search, role: roleFilter, status: statusFilter }),
        api.adminGetAuditLogs(100),
      ]);
      setAdminData(usersResp);
      setAuditLogs(logsResp.logs);
    } catch (err) {
      const maybeApi = err as { status?: number; code?: string; message?: string };
      if (maybeApi?.status === 403 || maybeApi?.status === 401) {
        onAccessLost(maybeApi.code);
        return;
      }
      setError(maybeApi?.message || 'Не удалось загрузить данные пользователей.');
    } finally {
      setLoading(false);
    }
  }, [search, roleFilter, statusFilter, onAccessLost]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadData();
    }, 150);
    return () => window.clearTimeout(timer);
  }, [loadData]);

  const handleAddAllowedEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newEmail.trim().toLowerCase();
    if (!clean) return;
    setAddingEmail(true);
    try {
      await api.adminAddAllowedEmail({
        email: clean,
        assignedRole: newRole,
        comment: newComment.trim() || null,
      });
      setNewEmail('');
      setNewRole('user');
      setNewComment('');
      onToast(`Адрес ${clean} добавлен в белый список.`, 'success');
      await loadData();
    } catch (err) {
      handleError(err, 'Не удалось добавить адрес в белый список.');
    } finally {
      setAddingEmail(false);
    }
  };

  const handleRoleChange = (target: AdminUserRecord, nextRole: UserRole) => {
    if (nextRole === target.role) return;
    const isLastAdminDemotion =
      target.role === 'admin' &&
      target.isActive &&
      (adminData?.stats.activeAdminCount ?? 0) <= 1;

    if (isLastAdminDemotion) {
      onToast('Нельзя понизить последнего активного администратора.', 'error');
      return;
    }

    setConfirmState({
      title: 'Изменить роль пользователя?',
      description: `Роль для ${target.email} будет изменена с «${
        target.role === 'admin' ? 'Администратор' : 'Пользователь'
      }» на «${nextRole === 'admin' ? 'Администратор' : 'Пользователь'}».`,
      confirmLabel: 'Изменить роль',
      danger: target.role === 'admin' && nextRole === 'user',
      onConfirm: async () => {
        setBusyId(`user-${target.id}`);
        try {
          await api.adminUpdateUserRole(target.id, nextRole);
          onToast(`Роль для ${target.email} обновлена.`, 'success');
          await loadData();
        } catch (err) {
          handleError(err, 'Не удалось изменить роль.');
        } finally {
          setBusyId(null);
        }
      },
    });
  };

  const handleToggleStatus = (target: AdminUserRecord) => {
    const nextActive = !target.isActive;
    if (!nextActive && target.id === currentUser.id) {
      onToast('Администратор не может заблокировать сам себя.', 'error');
      return;
    }
    if (!nextActive && target.role === 'admin' && (adminData?.stats.activeAdminCount ?? 0) <= 1) {
      onToast('Нельзя заблокировать последнего активного администратора.', 'error');
      return;
    }

    setConfirmState({
      title: nextActive ? 'Разблокировать пользователя?' : 'Заблокировать пользователя?',
      description: nextActive
        ? `Пользователь ${target.email} снова сможет входить в приложение по email и паролю и работать со своими данными.`
        : `Доступ для ${target.email} будет немедленно отозван, а все активные сессии завершены. Его заметки и задачи сохранятся.`,
      confirmLabel: nextActive ? 'Разблокировать' : 'Заблокировать',
      danger: !nextActive,
      onConfirm: async () => {
        setBusyId(`user-${target.id}`);
        try {
          await api.adminUpdateUserStatus(target.id, nextActive);
          onToast(
            nextActive
              ? `Пользователь ${target.email} разблокирован.`
              : `Пользователь ${target.email} заблокирован.`,
            'success',
          );
          await loadData();
        } catch (err) {
          handleError(err, 'Не удалось изменить статус пользователя.');
        } finally {
          setBusyId(null);
        }
      },
    });
  };

  const handleDeleteUser = (target: AdminUserRecord) => {
    if (target.id === currentUser.id) {
      onToast('Администратор не может удалить сам себя.', 'error');
      return;
    }
    if (target.role === 'admin' && target.isActive && (adminData?.stats.activeAdminCount ?? 0) <= 1) {
      onToast('Нельзя удалить последнего активного администратора.', 'error');
      return;
    }

    setConfirmState({
      title: 'Удалить пользователя?',
      description: `Учётная запись ${target.email} будет удалена из системы и из белого списка. Повторный вход станет невозможен, пока email не добавят заново. Это действие необратимо.`,
      confirmLabel: 'Удалить пользователя',
      danger: true,
      onConfirm: async () => {
        setBusyId(`user-${target.id}`);
        try {
          await api.adminDeleteUser(target.id);
          onToast(`Пользователь ${target.email} удалён.`, 'success');
          await loadData();
        } catch (err) {
          handleError(err, 'Не удалось удалить пользователя.');
        } finally {
          setBusyId(null);
        }
      },
    });
  };

  const handleSaveEditUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUser) return;
    setSavingEdit(true);
    try {
      await api.adminUpdateUser(editingUser.id, {
        name: editNameValue.trim() || null,
        comment: editCommentValue.trim() || null,
      });
      onToast('Данные пользователя обновлены.', 'success');
      setEditingUser(null);
      await loadData();
    } catch (err) {
      handleError(err, 'Не удалось обновить пользователя.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleWhitelistRoleChange = async (entry: AllowedEmailRecord, nextRole: UserRole) => {
    if (nextRole === entry.assignedRole) return;
    setBusyId(`wl-${entry.id}`);
    try {
      await api.adminUpdateAllowedEmail(entry.id, { assignedRole: nextRole });
      onToast(`Роль по умолчанию для ${entry.email} обновлена.`, 'success');
      await loadData();
    } catch (err) {
      handleError(err, 'Не удалось обновить запись белого списка.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteAllowedEmail = (entry: AllowedEmailRecord) => {
    setConfirmState({
      title: 'Удалить email из белого списка?',
      description: `Адрес ${entry.email} потеряет право на вход в приложение${
        entry.isRegistered ? ', а его активные сессии будут завершены' : ''
      }.`,
      confirmLabel: 'Удалить из списка',
      danger: true,
      onConfirm: async () => {
        setBusyId(`wl-${entry.id}`);
        try {
          await api.adminDeleteAllowedEmail(entry.id);
          onToast(`Адрес ${entry.email} удалён из белого списка.`, 'success');
          await loadData();
        } catch (err) {
          handleError(err, 'Не удалось удалить адрес из белого списка.');
        } finally {
          setBusyId(null);
        }
      },
    });
  };

  const openUserSessionsModal = async (target: AdminUserRecord) => {
    setSessionsModalUser(target);
    setUserSessions([]);
    setUserSessionsLoading(true);
    try {
      const res = await api.adminGetUserSessions(target.id);
      setUserSessions(res.sessions);
    } catch (err) {
      handleError(err, 'Не удалось загрузить сессии пользователя.');
    } finally {
      setUserSessionsLoading(false);
    }
  };

  const handleAdminRevokeSession = async (target: AdminUserRecord, session: UserSessionRecord) => {
    setRevokingSessionId(session.id);
    try {
      const res = await api.adminRevokeUserSession(target.id, session.id);
      if (res.loggedOutCurrent) {
        onAccessLost('SESSION_EXPIRED');
        return;
      }
      onToast(`Сессия «${session.deviceLabel}» завершена.`, 'success');
      const refreshed = await api.adminGetUserSessions(target.id);
      setUserSessions(refreshed.sessions);
      await loadData();
    } catch (err) {
      handleError(err, 'Не удалось завершить сессию.');
    } finally {
      setRevokingSessionId(null);
    }
  };

  const handleAdminRevokeAllSessions = async (target: AdminUserRecord) => {
    setRevokingSessionId('all');
    try {
      const res = await api.adminRevokeAllUserSessions(target.id);
      if (res.loggedOutCurrent) {
        onAccessLost('SESSION_EXPIRED');
        return;
      }
      onToast(`Все сессии пользователя ${target.email} завершены (${res.revokedCount}).`, 'success');
      setUserSessions([]);
      await loadData();
    } catch (err) {
      handleError(err, 'Не удалось завершить все сессии.');
    } finally {
      setRevokingSessionId(null);
    }
  };

  const stats = adminData?.stats;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Пользователи
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Управление доступом сотрудников, ролями, сессиями и белым списком email.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadData()}
          disabled={loading}
          className="inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-lg text-sm font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50 self-start sm:self-auto"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>Обновить</span>
        </button>
      </div>

      {/* Config warning if INITIAL_ADMIN_EMAIL is not configured */}
      {adminData && !adminData.initialAdminConfigured && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/40 p-4 text-sm text-amber-900 dark:text-amber-200">
          <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <p className="font-medium">Переменная INITIAL_ADMIN_EMAIL не задана</p>
            <p className="text-xs mt-1 opacity-90">
              Рекомендуется указать <span className="font-mono">INITIAL_ADMIN_EMAIL</span> в серверных переменных окружения. Существующие администраторы сохраняют права автоматически.
            </p>
          </div>
        </div>
      )}

      {/* Summary metrics */}
      {stats && (
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
            <p className="text-xs text-slate-500 dark:text-slate-400">Всего</p>
            <p className="text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1">
              {stats.totalUsers}
            </p>
          </div>
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
            <p className="text-xs text-slate-500 dark:text-slate-400">Активные</p>
            <p className="text-2xl font-semibold font-mono tabular-nums text-emerald-700 dark:text-emerald-400 mt-1">
              {stats.activeUsers}
            </p>
          </div>
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
            <p className="text-xs text-slate-500 dark:text-slate-400">Ожидают входа</p>
            <p className="text-2xl font-semibold font-mono tabular-nums text-blue-700 dark:text-blue-400 mt-1">
              {stats.pendingEmails}
            </p>
          </div>
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
            <p className="text-xs text-slate-500 dark:text-slate-400">Заблокированы</p>
            <p className="text-2xl font-semibold font-mono tabular-nums text-red-700 dark:text-red-400 mt-1">
              {stats.blockedUsers}
            </p>
          </div>
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 col-span-2 sm:col-span-1">
            <p className="text-xs text-slate-500 dark:text-slate-400">Админы</p>
            <p className="text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1">
              {stats.activeAdminCount}
            </p>
          </div>
        </div>
      )}

      {/* Add Employee Form */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
        <div className="flex items-center gap-2 mb-3">
          <MailPlus className="w-4 h-4 text-slate-500 dark:text-slate-400" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Добавить сотрудника в белый список
          </h2>
        </div>
        <form onSubmit={handleAddAllowedEmail} className="space-y-3">
          <div className="flex flex-col sm:flex-row gap-3">
            <input
              type="email"
              required
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              placeholder="employee@company.com"
              aria-label="Email сотрудника"
              className="flex-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 min-h-[42px]"
            />
            <select
              value={newRole}
              onChange={(e) => setNewRole(e.target.value as UserRole)}
              aria-label="Роль нового сотрудника"
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 min-h-[42px] sm:w-44"
            >
              <option value="user">Пользователь</option>
              <option value="admin">Администратор</option>
            </select>
            <button
              type="submit"
              disabled={addingEmail || !newEmail.trim()}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg text-sm font-medium bg-slate-900 text-white dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-500 disabled:opacity-50 cursor-pointer whitespace-nowrap min-h-[42px]"
            >
              <span>{addingEmail ? 'Добавление…' : 'Добавить в белый список'}</span>
            </button>
          </div>
          <input
            type="text"
            value={newComment}
            onChange={(e) => setNewComment(e.target.value)}
            maxLength={500}
            placeholder="Комментарий (необязательно, например: отдел или должность)"
            aria-label="Комментарий к сотруднику"
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 min-h-[42px]"
          />
        </form>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-2.5">
          Сотрудник получит доступ только после регистрации с указанным email, установки пароля и подтверждения кодом из письма. Комментарий отображается только в списке пользователей.
        </p>
      </section>

      {/* Sub-tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 dark:border-slate-800">
        {(
          [
            { id: 'users', label: 'Зарегистрированные', icon: Users, count: adminData?.users.length },
            { id: 'whitelist', label: 'Белый список', icon: ShieldCheck, count: adminData?.allowedEmails.length },
            { id: 'audit', label: 'Журнал действий', icon: History, count: auditLogs.length },
          ] as { id: AdminSubTab; label: string; icon: typeof Users; count?: number }[]
        ).map((tab) => {
          const Icon = tab.icon;
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 -mb-px transition-colors cursor-pointer ${
                active
                  ? 'border-slate-900 dark:border-blue-500 text-slate-900 dark:text-slate-100'
                  : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <Icon className="w-4 h-4" aria-hidden="true" />
              <span>{tab.label}</span>
              {tab.count !== undefined && (
                <span className="text-xs font-mono tabular-nums text-slate-400">{tab.count}</span>
              )}
            </button>
          );
        })}
      </div>

      {/* Filters (shown for users & whitelist tabs) */}
      {subTab !== 'audit' && (
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Поиск по имени или email…"
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pl-9 pr-3 py-2 text-sm text-slate-900 dark:text-slate-100"
            />
          </div>
          <select
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value as 'all' | UserRole)}
            aria-label="Фильтр по роли"
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
          >
            <option value="all">Все роли</option>
            <option value="admin">Администратор</option>
            <option value="user">Пользователь</option>
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | 'active' | 'blocked' | 'pending')}
            aria-label="Фильтр по статусу"
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
          >
            <option value="all">Все статусы</option>
            <option value="active">Активные</option>
            <option value="blocked">Заблокированные</option>
            <option value="pending">Ожидают входа</option>
          </select>
        </div>
      )}

      {error && (
        <div role="alert" className="rounded-xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 p-4 text-sm text-red-800 dark:text-red-300">
          {error}
        </div>
      )}

      {/* Registered Users Table */}
      {subTab === 'users' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-900/50">
                  <th className="py-3 px-4">Имя</th>
                  <th className="py-3 px-4">Email</th>
                  <th className="py-3 px-4">Комментарий</th>
                  <th className="py-3 px-4">Роль</th>
                  <th className="py-3 px-4">Статус</th>
                  <th className="py-3 px-4 whitespace-nowrap">Сессии</th>
                  <th className="py-3 px-4 whitespace-nowrap">Дата регистрации</th>
                  <th className="py-3 px-4 whitespace-nowrap">Последний вход</th>
                  <th className="py-3 px-4 text-right">Действия</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                {loading && !adminData ? (
                  <tr>
                    <td colSpan={9} className="py-10 text-center text-slate-400">
                      Загрузка пользователей…
                    </td>
                  </tr>
                ) : !adminData || adminData.users.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-10 text-center text-slate-500 dark:text-slate-400">
                      Пользователи по выбранным фильтрам не найдены.
                    </td>
                  </tr>
                ) : (
                  adminData.users.map((u) => {
                    const isSelf = u.id === currentUser.id;
                    const isLastAdmin =
                      u.role === 'admin' &&
                      u.isActive &&
                      adminData.stats.activeAdminCount <= 1;
                    const isBusy = busyId === `user-${u.id}`;

                    return (
                      <tr key={u.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30 transition-colors">
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-2.5 min-w-[160px]">
                            {u.avatarUrl ? (
                              <img
                                src={u.avatarUrl}
                                alt={u.name || u.email}
                                referrerPolicy="no-referrer"
                                className="w-8 h-8 rounded-full object-cover shrink-0"
                              />
                            ) : (
                              <div className="w-8 h-8 rounded-full bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 flex items-center justify-center text-xs font-semibold shrink-0">
                                {getInitials(u.name, u.email)}
                              </div>
                            )}
                            <div className="min-w-0">
                              <p className="font-medium text-slate-900 dark:text-slate-100 truncate">
                                {u.name || 'Без имени'}
                                {isSelf && (
                                  <span className="ml-1.5 text-xs font-normal text-slate-400">(вы)</span>
                                )}
                              </p>
                              {u.isInitialAdmin && (
                                <p className="text-[11px] text-slate-400">Владелец системы</p>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-4 font-mono text-xs text-slate-700 dark:text-slate-300">
                          {u.email}
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300 max-w-[240px] break-words">
                          {u.comment || '—'}
                        </td>
                        <td className="py-3 px-4">
                          <select
                            value={u.role}
                            disabled={isBusy || isLastAdmin}
                            title={isLastAdmin ? 'Нельзя понизить последнего активного администратора' : 'Изменить роль'}
                            onChange={(e) => handleRoleChange(u, e.target.value as UserRole)}
                            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-200 disabled:opacity-60"
                          >
                            <option value="user">Пользователь</option>
                            <option value="admin">Администратор</option>
                          </select>
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          {u.isActive ? (
                            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                              <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                              Активен
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 dark:text-red-400">
                              <Ban className="w-3.5 h-3.5" aria-hidden="true" />
                              Заблокирован
                            </span>
                          )}
                          {!u.whitelistActive && !u.isInitialAdmin && (
                            <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-0.5">
                              Вне белого списка
                            </p>
                          )}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => void openUserSessionsModal(u)}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-mono tabular-nums border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            title="Управление активными сессиями"
                          >
                            <MonitorSmartphone className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                            <span>{u.activeSessionsCount}</span>
                          </button>
                        </td>
                        <td className="py-3 px-4 text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {formatDateTime(u.createdAt)}
                        </td>
                        <td className="py-3 px-4 text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {formatDateTime(u.lastLoginAt)}
                        </td>
                        <td className="py-3 px-4">
                          <div className="flex items-center justify-end gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingUser(u);
                                setEditNameValue(u.name || '');
                                setEditCommentValue(u.comment || '');
                              }}
                              disabled={isBusy}
                              title="Редактировать имя и комментарий"
                              aria-label={`Редактировать ${u.email}`}
                              className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-40"
                            >
                              <Pencil className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleToggleStatus(u)}
                              disabled={isBusy || (!isSelf && isLastAdmin && u.isActive) || (isSelf && u.isActive)}
                              title={
                                isSelf && u.isActive
                                  ? 'Нельзя заблокировать самого себя'
                                  : isLastAdmin && u.isActive
                                    ? 'Нельзя заблокировать последнего администратора'
                                    : u.isActive
                                      ? 'Заблокировать'
                                      : 'Разблокировать'
                              }
                              aria-label={`${u.isActive ? 'Заблокировать' : 'Разблокировать'} ${u.email}`}
                              className={`p-2 rounded-lg cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                                u.isActive
                                  ? 'text-amber-600 hover:bg-amber-50 dark:text-amber-400 dark:hover:bg-amber-950/40'
                                  : 'text-emerald-600 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/40'
                              }`}
                            >
                              {u.isActive ? <Ban className="w-4 h-4" /> : <UserCheck className="w-4 h-4" />}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteUser(u)}
                              disabled={isBusy || isSelf || isLastAdmin}
                              title={
                                isSelf
                                  ? 'Нельзя удалить самого себя'
                                  : isLastAdmin
                                    ? 'Нельзя удалить последнего администратора'
                                    : 'Удалить пользователя'
                              }
                              aria-label={`Удалить ${u.email}`}
                              className="p-2 rounded-lg text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Allowed Emails Whitelist Table */}
      {subTab === 'whitelist' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-900/50">
                  <th className="py-3 px-4">Email-адрес</th>
                  <th className="py-3 px-4">Комментарий</th>
                  <th className="py-3 px-4">Назначенная роль</th>
                  <th className="py-3 px-4">Состояние</th>
                  <th className="py-3 px-4">Добавлен</th>
                  <th className="py-3 px-4">Кем добавлен</th>
                  <th className="py-3 px-4 text-right">Действия</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                {!adminData || adminData.allowedEmails.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-slate-500 dark:text-slate-400">
                      Белый список пуст или ничего не найдено.
                    </td>
                  </tr>
                ) : (
                  adminData.allowedEmails.map((entry) => {
                    const isSelf = entry.userId === currentUser.id;
                    const isBusy = busyId === `wl-${entry.id}`;
                    return (
                      <tr key={entry.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30 transition-colors">
                        <td className="py-3 px-4 font-mono text-xs text-slate-900 dark:text-slate-100">
                          {entry.email}
                          {entry.isInitialAdmin && (
                            <span className="ml-2 font-sans text-[11px] text-slate-400">(INITIAL_ADMIN)</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300 max-w-[240px] break-words">
                          {entry.comment || '—'}
                        </td>
                        <td className="py-3 px-4">
                          <select
                            value={entry.assignedRole}
                            disabled={isBusy}
                            onChange={(e) => void handleWhitelistRoleChange(entry, e.target.value as UserRole)}
                            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-200"
                          >
                            <option value="user">Пользователь</option>
                            <option value="admin">Администратор</option>
                          </select>
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          {!entry.isActive ? (
                            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 dark:text-red-400">
                              <Ban className="w-3.5 h-3.5" aria-hidden="true" />
                              Отключён
                            </span>
                          ) : entry.isRegistered ? (
                            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                              <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                              Активен
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 dark:text-blue-400">
                              <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                              Ожидает входа
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {formatDateTime(entry.createdAt)}
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-500 dark:text-slate-400">
                          {entry.createdByEmail || 'Система'}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <button
                            type="button"
                            onClick={() => handleDeleteAllowedEmail(entry)}
                            disabled={isBusy || isSelf}
                            title={isSelf ? 'Нельзя удалить собственный email' : 'Удалить из белого списка'}
                            aria-label={`Удалить ${entry.email} из белого списка`}
                            className="p-2 rounded-lg text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Audit Log Table */}
      {subTab === 'audit' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-900/50">
                  <th className="py-3 px-4 whitespace-nowrap">Дата и время</th>
                  <th className="py-3 px-4">Администратор</th>
                  <th className="py-3 px-4">Действие</th>
                  <th className="py-3 px-4">Цель</th>
                  <th className="py-3 px-4">Детали</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                {auditLogs.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-slate-500 dark:text-slate-400">
                      Записи в журнале отсутствуют.
                    </td>
                  </tr>
                ) : (
                  auditLogs.map((log) => (
                    <tr key={log.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                      <td className="py-3 px-4 text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {formatDateTime(log.createdAt)}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-700 dark:text-slate-300">
                        {log.actorEmail}
                      </td>
                      <td className="py-3 px-4 text-xs font-medium text-slate-900 dark:text-slate-100">
                        {AUDIT_ACTION_LABELS[log.action] || log.action}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-600 dark:text-slate-300">
                        {log.targetEmail || '—'}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-500 dark:text-slate-400">
                        {describeAuditDetails(log)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Confirmation Modal */}
      {confirmState && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-dialog-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-[2px]"
        >
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl max-w-md w-full p-6 shadow-xl space-y-4">
            <h3 id="confirm-dialog-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              {confirmState.title}
            </h3>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {confirmState.description}
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmState(null)}
                className="px-4 py-2 rounded-lg text-sm font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Отмена
              </button>
              <button
                type="button"
                onClick={() => {
                  const fn = confirmState.onConfirm;
                  setConfirmState(null);
                  void fn();
                }}
                className={`px-4 py-2 rounded-lg text-sm font-medium text-white cursor-pointer ${
                  confirmState.danger
                    ? 'bg-red-600 hover:bg-red-700'
                    : 'bg-slate-900 dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-500'
                }`}
              >
                {confirmState.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit User Modal */}
      {editingUser && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-user-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-[2px]"
        >
          <form
            onSubmit={handleSaveEditUser}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl max-w-md w-full p-6 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 id="edit-user-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                Редактировать пользователя
              </h3>
              <button
                type="button"
                onClick={() => setEditingUser(null)}
                aria-label="Закрыть"
                className="p-1.5 text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mb-1">Email</p>
              <p className="text-sm font-mono text-slate-800 dark:text-slate-200">{editingUser.email}</p>
            </div>
            <div>
              <label htmlFor="edit-user-name" className="block text-xs text-slate-500 dark:text-slate-400 mb-1.5">
                Отображаемое имя
              </label>
              <input
                id="edit-user-name"
                type="text"
                value={editNameValue}
                onChange={(e) => setEditNameValue(e.target.value)}
                maxLength={150}
                placeholder="Имя сотрудника"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 py-2 text-sm text-slate-900 dark:text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="edit-user-comment" className="block text-xs text-slate-500 dark:text-slate-400 mb-1.5">
                Комментарий
              </label>
              <textarea
                id="edit-user-comment"
                value={editCommentValue}
                onChange={(e) => setEditCommentValue(e.target.value)}
                maxLength={500}
                rows={3}
                placeholder="Заметка о сотруднике (отображается только в списке пользователей)"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3.5 py-2 text-sm text-slate-900 dark:text-slate-100 resize-y"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingUser(null)}
                className="px-4 py-2 rounded-lg text-sm font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                Отмена
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="px-4 py-2 rounded-lg text-sm font-medium bg-slate-900 text-white dark:bg-blue-600 hover:bg-slate-800 dark:hover:bg-blue-500 disabled:opacity-50 cursor-pointer"
              >
                {savingEdit ? 'Сохранение…' : 'Сохранить'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* User Active Sessions Modal */}
      {sessionsModalUser && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="sessions-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-[2px]"
        >
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl max-w-lg w-full p-6 shadow-xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 id="sessions-modal-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                  Сессии пользователя
                </h3>
                <p className="text-xs font-mono text-slate-500 dark:text-slate-400 mt-0.5">
                  {sessionsModalUser.email}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSessionsModalUser(null)}
                aria-label="Закрыть"
                className="p-1.5 text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg max-h-72 overflow-y-auto">
              {userSessionsLoading ? (
                <div className="p-6 text-center text-sm text-slate-400">Загрузка сессий…</div>
              ) : userSessions.length === 0 ? (
                <div className="p-6 text-center text-sm text-slate-500 dark:text-slate-400">
                  У пользователя нет активных сессий.
                </div>
              ) : (
                userSessions.map((s) => (
                  <div key={s.id} className="p-3.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                        {s.deviceLabel}
                        {s.isCurrent && (
                          <span className="ml-2 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                            (текущая)
                          </span>
                        )}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                        {s.ipAddress ? `IP: ${s.ipAddress} · ` : ''}
                        Активность: {formatDateTime(s.lastUsedAt)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleAdminRevokeSession(sessionsModalUser, s)}
                      disabled={revokingSessionId === s.id}
                      className="px-2.5 py-1.5 rounded-lg text-xs font-medium text-red-700 dark:text-red-400 border border-red-200 dark:border-red-900/70 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer disabled:opacity-50 shrink-0"
                    >
                      {revokingSessionId === s.id ? '…' : 'Завершить'}
                    </button>
                  </div>
                ))
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              {userSessions.length > 0 ? (
                <button
                  type="button"
                  onClick={() => void handleAdminRevokeAllSessions(sessionsModalUser)}
                  disabled={revokingSessionId === 'all'}
                  className="px-3.5 py-2 rounded-lg text-xs font-medium text-white bg-red-600 hover:bg-red-700 cursor-pointer disabled:opacity-50"
                >
                  {revokingSessionId === 'all' ? 'Завершение…' : 'Завершить все сессии'}
                </button>
              ) : (
                <span />
              )}
              <button
                type="button"
                onClick={() => setSessionsModalUser(null)}
                className="px-4 py-2 rounded-lg text-sm font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                Закрыть
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
