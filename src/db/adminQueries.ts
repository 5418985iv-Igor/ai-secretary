import crypto from 'node:crypto';
import { and, desc, eq, gt, sql } from 'drizzle-orm';
import { db } from './index.ts';
import {
  adminAuditLogs,
  allowedEmails,
  categories,
  userSessions,
  users,
} from './schema.ts';
import {
  DEFAULT_CATEGORIES,
  type AdminUserRecord,
  type AllowedEmailRecord,
  type AuditAction,
  type AuditLogRecord,
  type UserProfile,
  type UserRole,
} from '../shared/types.ts';
import { getInitialAdminEmail, isInitialAdminEmail, normalizeEmail } from './migrate.ts';

export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export class AuthDomainError extends Error {
  code: string;
  status: number;

  constructor(code: string, message: string, status = 403) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export function toUserProfile(row: typeof users.$inferSelect): UserProfile {
  const displayName = row.name ?? row.displayName ?? null;
  const avatar = row.avatarUrl ?? row.photoUrl ?? null;
  return {
    id: row.id,
    email: normalizeEmail(row.email),
    name: displayName,
    displayName,
    avatarUrl: avatar,
    photoUrl: avatar,
    role: row.role === 'admin' ? 'admin' : 'user',
    isActive: row.isActive,
    createdAt: row.createdAt.toISOString(),
    lastLoginAt: row.lastLoginAt ? row.lastLoginAt.toISOString() : null,
    settings: row.settingsJson,
  };
}

export async function logAdminAction(params: {
  actorUserId: number | null;
  actorEmail: string;
  action: AuditAction;
  targetUserId?: number | null;
  targetEmail?: string | null;
  details?: Record<string, unknown>;
}) {
  // Never store tokens, secrets, or passwords in audit details
  const safeDetails: Record<string, unknown> = {};
  if (params.details) {
    for (const [k, v] of Object.entries(params.details)) {
      if (/token|secret|password|cookie|authorization/i.test(k)) continue;
      safeDetails[k] = v;
    }
  }
  await db.insert(adminAuditLogs).values({
    actorUserId: params.actorUserId,
    actorEmail: params.actorEmail,
    action: params.action,
    targetUserId: params.targetUserId ?? null,
    targetEmail: params.targetEmail ? normalizeEmail(params.targetEmail) : null,
    detailsJson: safeDetails,
  });
}

export async function hasAnyActiveAdmin(): Promise<boolean> {
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, 'admin'), eq(users.isActive, true)))
    .limit(1);
  return rows.length > 0;
}

/**
 * Verifies Google OAuth identity against users + allowed_emails + INITIAL_ADMIN_EMAIL.
 * Enforces:
 * - Strict normalized email matching
 * - Google Subject ID (sub) uniqueness and mismatch protection
 * - Whitelist requirement (never auto-creates arbitrary Gmail accounts)
 * - Blocked users cannot sign in
 */
export async function resolveOrCreateGoogleUser(identity: {
  sub: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
}) {
  const sub = identity.sub.trim();
  const email = normalizeEmail(identity.email);
  if (!sub || !email) {
    throw new AuthDomainError('invalid_identity', 'Google не вернул обязательные данные аккаунта.', 400);
  }

  const cleanName = identity.name?.trim() || null;
  const cleanAvatar =
    identity.avatarUrl && /^https?:\/\//i.test(identity.avatarUrl) ? identity.avatarUrl : null;
  const initialAdminMatch = isInitialAdminEmail(email);

  const user = await db.transaction(async (tx) => {
    const [bySub] = await tx
      .select()
      .from(users)
      .where(eq(users.googleSub, sub))
      .limit(1);

    const [byEmail] = await tx
      .select()
      .from(users)
      .where(sql`lower(btrim(${users.email})) = ${email}`)
      .limit(1);

    // Protect against one email being registered under two different Google Subject IDs
    if (byEmail && byEmail.googleSub && byEmail.googleSub !== sub) {
      throw new AuthDomainError(
        'sub_mismatch',
        'Этот email уже привязан к другому аккаунту Google. Обратитесь к администратору.',
        403,
      );
    }

    // Also protect against the same Google sub attempting to collide with another user's email
    if (bySub && byEmail && bySub.id !== byEmail.id) {
      throw new AuthDomainError(
        'account_conflict',
        'Конфликт учётных записей Google. Обратитесь к администратору.',
        409,
      );
    }

    const existingUser = bySub ?? byEmail ?? null;

    // Look up whitelist record for the normalized email
    const [allowedRow] = await tx
      .select()
      .from(allowedEmails)
      .where(sql`lower(btrim(${allowedEmails.email})) = ${email}`)
      .limit(1);

    const isWhitelistedActive = Boolean(allowedRow && allowedRow.isActive);

    // Check blocked status first for existing users
    if (existingUser && !existingUser.isActive) {
      throw new AuthDomainError(
        'user_blocked',
        'Ваш аккаунт заблокирован администратором.',
        403,
      );
    }

    // Require either active whitelist entry OR matching INITIAL_ADMIN_EMAIL
    if (!isWhitelistedActive && !initialAdminMatch) {
      if (existingUser && allowedRow && !allowedRow.isActive) {
        throw new AuthDomainError(
          'not_allowed',
          'Доступ к приложению приостановлен администратором.',
          403,
        );
      }
      if (existingUser && !allowedRow) {
        throw new AuthDomainError(
          'not_allowed',
          'Ваш email удалён из списка разрешённых. Обратитесь к администратору.',
          403,
        );
      }
      throw new AuthDomainError(
        'not_allowed',
        'Доступ запрещён. Ваш Gmail-адрес отсутствует в белом списке. Обратитесь к администратору.',
        403,
      );
    }

    // Ensure INITIAL_ADMIN_EMAIL always has an active admin entry in allowed_emails
    if (initialAdminMatch) {
      if (!allowedRow) {
        await tx.insert(allowedEmails).values({
          email,
          assignedRole: 'admin',
          isActive: true,
        });
      } else if (allowedRow.assignedRole !== 'admin' || !allowedRow.isActive) {
        await tx
          .update(allowedEmails)
          .set({ assignedRole: 'admin', isActive: true, updatedAt: new Date() })
          .where(eq(allowedEmails.id, allowedRow.id));
      }
    }

    const now = new Date();
    let resultUser: typeof users.$inferSelect;

    if (existingUser) {
      // If INITIAL_ADMIN_EMAIL matches an existing user, ensure role='admin'.
      // Never auto-demote existing admins if INITIAL_ADMIN_EMAIL changed.
      const nextRole: UserRole = initialAdminMatch
        ? 'admin'
        : existingUser.role === 'admin'
          ? 'admin'
          : 'user';

      const [updated] = await tx
        .update(users)
        .set({
          googleSub: sub,
          email,
          name: cleanName ?? existingUser.name ?? existingUser.displayName,
          displayName: cleanName ?? existingUser.displayName ?? existingUser.name,
          avatarUrl: cleanAvatar ?? existingUser.avatarUrl ?? existingUser.photoUrl,
          photoUrl: cleanAvatar ?? existingUser.photoUrl ?? existingUser.avatarUrl,
          role: nextRole,
          comment: existingUser.comment ?? allowedRow?.comment ?? null,
          lastLoginAt: now,
          updatedAt: now,
        })
        .where(eq(users.id, existingUser.id))
        .returning();

      resultUser = updated;

      if (initialAdminMatch && existingUser.role !== 'admin') {
        await tx.insert(adminAuditLogs).values({
          actorUserId: updated.id,
          actorEmail: email,
          action: 'initial_admin_assigned',
          targetUserId: updated.id,
          targetEmail: email,
          detailsJson: { previousRole: existingUser.role, newRole: 'admin', via: 'google_login' },
        });
      }
    } else {
      const assignedRole: UserRole = initialAdminMatch
        ? 'admin'
        : allowedRow?.assignedRole === 'admin'
          ? 'admin'
          : 'user';

      const [created] = await tx
        .insert(users)
        .values({
          uid: sub,
          googleSub: sub,
          email,
          name: cleanName,
          displayName: cleanName,
          avatarUrl: cleanAvatar,
          photoUrl: cleanAvatar,
          role: assignedRole,
          isActive: true,
          comment: allowedRow?.comment ?? null,
          lastLoginAt: now,
          updatedAt: now,
        })
        .returning();

      resultUser = created;

      if (initialAdminMatch) {
        await tx.insert(adminAuditLogs).values({
          actorUserId: created.id,
          actorEmail: email,
          action: 'initial_admin_assigned',
          targetUserId: created.id,
          targetEmail: email,
          detailsJson: { newRole: 'admin', via: 'first_google_login' },
        });
      }
    }

    // Ensure default categories exist for new or migrated users
    const existingCats = await tx
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.userId, resultUser.id))
      .limit(1);

    if (existingCats.length === 0) {
      await tx
        .insert(categories)
        .values(
          DEFAULT_CATEGORIES.map((name, idx) => ({
            userId: resultUser.id,
            name,
            isDefault: true,
            sortOrder: idx,
          })),
        )
        .onConflictDoNothing();
    }

    return resultUser;
  });

  return user;
}

/**
 * Session management in PostgreSQL so sessions survive Docker restarts
 * and can be revoked immediately upon user block or whitelist removal.
 */
export async function createUserSession(userId: number): Promise<{ rawToken: string; expiresAt: Date }> {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  // Best-effort cleanup of expired sessions
  await db.delete(userSessions).where(sql`${userSessions.expiresAt} <= NOW()`);

  await db.insert(userSessions).values({
    userId,
    tokenHash,
    expiresAt,
  });

  return { rawToken, expiresAt };
}

export async function getActiveSessionUser(rawToken: string | undefined | null): Promise<{
  user: typeof users.$inferSelect;
  revokedReason?: 'USER_BLOCKED' | 'ACCESS_REVOKED';
} | null> {
  if (!rawToken || rawToken.length < 16) return null;
  const tokenHash = hashSessionToken(rawToken);
  const now = new Date();

  const rows = await db
    .select({
      sessionId: userSessions.id,
      user: users,
    })
    .from(userSessions)
    .innerJoin(users, eq(userSessions.userId, users.id))
    .where(and(eq(userSessions.tokenHash, tokenHash), gt(userSessions.expiresAt, now)))
    .limit(1);

  if (rows.length === 0) return null;
  const { sessionId, user } = rows[0];

  if (!user.isActive) {
    await db.delete(userSessions).where(eq(userSessions.userId, user.id));
    return { user, revokedReason: 'USER_BLOCKED' };
  }

  const normalizedEmail = normalizeEmail(user.email);
  const isInitial = isInitialAdminEmail(normalizedEmail);

  if (!isInitial) {
    const [allowed] = await db
      .select({ isActive: allowedEmails.isActive })
      .from(allowedEmails)
      .where(sql`lower(btrim(${allowedEmails.email})) = ${normalizedEmail}`)
      .limit(1);

    if (!allowed || !allowed.isActive) {
      await db.delete(userSessions).where(eq(userSessions.userId, user.id));
      return { user, revokedReason: 'ACCESS_REVOKED' };
    }
  }

  // Opportunistically refresh last_used_at (without blocking on errors)
  void db
    .update(userSessions)
    .set({ lastUsedAt: now })
    .where(eq(userSessions.id, sessionId))
    .catch(() => {});

  return { user };
}

export async function revokeSessionByToken(rawToken: string | undefined | null): Promise<void> {
  if (!rawToken) return;
  const tokenHash = hashSessionToken(rawToken);
  await db.delete(userSessions).where(eq(userSessions.tokenHash, tokenHash));
}

export async function revokeAllUserSessions(userId: number): Promise<void> {
  await db.delete(userSessions).where(eq(userSessions.userId, userId));
}

// =============================================================================
// Admin queries (users, allowed_emails, audit logs)
// =============================================================================

export async function listAdminUsersAndWhitelist(filters?: {
  search?: string;
  role?: string;
  status?: string;
}) {
  const [userRows, allowedRows] = await Promise.all([
    db.select().from(users).orderBy(desc(users.createdAt)),
    db.select().from(allowedEmails).orderBy(desc(allowedEmails.createdAt)),
  ]);

  const initialEmail = getInitialAdminEmail();
  const userByEmail = new Map<string, typeof users.$inferSelect>();
  const userById = new Map<number, typeof users.$inferSelect>();
  for (const u of userRows) {
    userByEmail.set(normalizeEmail(u.email), u);
    userById.set(u.id, u);
  }

  const allowedByEmail = new Map<string, typeof allowedEmails.$inferSelect>();
  for (const a of allowedRows) {
    allowedByEmail.set(normalizeEmail(a.email), a);
  }

  const allUsers: AdminUserRecord[] = userRows.map((u) => {
    const emailNorm = normalizeEmail(u.email);
    const wl = allowedByEmail.get(emailNorm);
    return {
      id: u.id,
      googleSub: u.googleSub,
      email: emailNorm,
      name: u.name ?? u.displayName ?? null,
      avatarUrl: u.avatarUrl ?? u.photoUrl ?? null,
      role: u.role === 'admin' ? 'admin' : 'user',
      isActive: u.isActive,
      comment: u.comment ?? wl?.comment ?? null,
      createdAt: u.createdAt.toISOString(),
      updatedAt: u.updatedAt.toISOString(),
      lastLoginAt: u.lastLoginAt ? u.lastLoginAt.toISOString() : null,
      inWhitelist: Boolean(wl),
      whitelistActive: Boolean(wl?.isActive),
      allowedEmailId: wl?.id ?? null,
      isInitialAdmin: Boolean(initialEmail && emailNorm === initialEmail),
    };
  });

  const allAllowed: AllowedEmailRecord[] = allowedRows.map((a) => {
    const emailNorm = normalizeEmail(a.email);
    const linkedUser = userByEmail.get(emailNorm);
    const creator = a.createdBy ? userById.get(a.createdBy) : null;
    return {
      id: a.id,
      email: emailNorm,
      assignedRole: a.assignedRole === 'admin' ? 'admin' : 'user',
      isActive: a.isActive,
      comment: a.comment ?? null,
      createdAt: a.createdAt.toISOString(),
      createdBy: a.createdBy,
      createdByEmail: creator ? normalizeEmail(creator.email) : null,
      updatedAt: a.updatedAt.toISOString(),
      isRegistered: Boolean(linkedUser),
      userId: linkedUser?.id ?? null,
      isInitialAdmin: Boolean(initialEmail && emailNorm === initialEmail),
    };
  });

  const stats = {
    totalUsers: allUsers.length,
    activeUsers: allUsers.filter((u) => u.isActive).length,
    blockedUsers: allUsers.filter((u) => !u.isActive).length,
    pendingEmails: allAllowed.filter((a) => a.isActive && !a.isRegistered).length,
    adminCount: allUsers.filter((u) => u.role === 'admin').length,
    activeAdminCount: allUsers.filter((u) => u.role === 'admin' && u.isActive).length,
  };

  // Apply search/role/status filters in memory after parameterized fetch
  const q = (filters?.search ?? '').trim().toLowerCase();
  const roleFilter = filters?.role === 'admin' || filters?.role === 'user' ? filters.role : null;
  const statusFilter =
    filters?.status === 'active' || filters?.status === 'blocked' || filters?.status === 'pending'
      ? filters.status
      : null;

  const filteredUsers =
    statusFilter === 'pending'
      ? []
      : allUsers.filter((u) => {
          if (q && !u.email.includes(q) && !(u.name ?? '').toLowerCase().includes(q)) return false;
          if (roleFilter && u.role !== roleFilter) return false;
          if (statusFilter === 'active' && !u.isActive) return false;
          if (statusFilter === 'blocked' && u.isActive) return false;
          return true;
        });

  const filteredAllowed = allAllowed.filter((a) => {
    if (q && !a.email.includes(q)) return false;
    if (roleFilter && a.assignedRole !== roleFilter) return false;
    if (statusFilter === 'active' && !a.isActive) return false;
    if (statusFilter === 'blocked' && a.isActive) return false;
    if (statusFilter === 'pending' && (a.isRegistered || !a.isActive)) return false;
    return true;
  });

  return {
    users: filteredUsers,
    allowedEmails: filteredAllowed,
    stats,
    initialAdminConfigured: Boolean(initialEmail),
    hasActiveAdmin: stats.activeAdminCount > 0,
  };
}

export async function addAllowedEmail(params: {
  email: string;
  assignedRole: UserRole;
  comment?: string | null;
  actor: typeof users.$inferSelect;
}) {
  const email = normalizeEmail(params.email);
  const cleanComment = params.comment?.trim() || null;
  const created = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(allowedEmails)
      .where(sql`lower(btrim(${allowedEmails.email})) = ${email}`)
      .limit(1);

    if (existing) {
      throw new AuthDomainError('EMAIL_EXISTS', 'Этот Gmail-адрес уже есть в белом списке.', 409);
    }

    const [inserted] = await tx
      .insert(allowedEmails)
      .values({
        email,
        assignedRole: params.assignedRole,
        isActive: true,
        comment: cleanComment,
        createdBy: params.actor.id,
      })
      .returning();

    await tx.insert(adminAuditLogs).values({
      actorUserId: params.actor.id,
      actorEmail: normalizeEmail(params.actor.email),
      action: 'allowed_email_added',
      targetEmail: email,
      detailsJson: { assignedRole: params.assignedRole },
    });

    return inserted;
  });

  return created;
}

export async function updateAllowedEmail(params: {
  id: number;
  assignedRole?: UserRole;
  isActive?: boolean;
  comment?: string | null;
  actor: typeof users.$inferSelect;
}) {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(allowedEmails)
      .where(eq(allowedEmails.id, params.id))
      .limit(1);
    if (!existing) {
      throw new AuthDomainError('NOT_FOUND', 'Запись белого списка не найдена.', 404);
    }

    const emailNorm = normalizeEmail(existing.email);
    const [linkedUser] = await tx
      .select()
      .from(users)
      .where(sql`lower(btrim(${users.email})) = ${emailNorm}`)
      .limit(1);

    if (params.isActive === false && linkedUser && linkedUser.role === 'admin' && linkedUser.isActive) {
      const activeAdmins = await tx
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.role, 'admin'), eq(users.isActive, true)));
      if (activeAdmins.length <= 1) {
        throw new AuthDomainError(
          'LAST_ADMIN',
          'Нельзя отключить доступ последнего активного администратора.',
          400,
        );
      }
      if (linkedUser.id === params.actor.id) {
        throw new AuthDomainError(
          'SELF_LOCKOUT',
          'Администратор не может отозвать доступ самому себе.',
          400,
        );
      }
    }

    const nextComment =
      params.comment === undefined ? existing.comment : params.comment?.trim() || null;

    const [updated] = await tx
      .update(allowedEmails)
      .set({
        assignedRole: params.assignedRole ?? existing.assignedRole,
        isActive: params.isActive ?? existing.isActive,
        comment: nextComment,
        updatedAt: new Date(),
      })
      .where(eq(allowedEmails.id, params.id))
      .returning();

    if (params.comment !== undefined && linkedUser) {
      await tx
        .update(users)
        .set({ comment: nextComment, updatedAt: new Date() })
        .where(eq(users.id, linkedUser.id));
    }

    if (params.isActive === false && linkedUser) {
      await tx.delete(userSessions).where(eq(userSessions.userId, linkedUser.id));
    }

    await tx.insert(adminAuditLogs).values({
      actorUserId: params.actor.id,
      actorEmail: normalizeEmail(params.actor.email),
      action: 'allowed_email_updated',
      targetUserId: linkedUser?.id ?? null,
      targetEmail: emailNorm,
      detailsJson: {
        previousRole: existing.assignedRole,
        newRole: updated.assignedRole,
        previousActive: existing.isActive,
        newActive: updated.isActive,
      },
    });

    return updated;
  });
}

export async function deleteAllowedEmail(params: {
  id: number;
  actor: typeof users.$inferSelect;
}) {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(allowedEmails)
      .where(eq(allowedEmails.id, params.id))
      .limit(1);
    if (!existing) {
      throw new AuthDomainError('NOT_FOUND', 'Запись белого списка не найдена.', 404);
    }

    const emailNorm = normalizeEmail(existing.email);
    const [linkedUser] = await tx
      .select()
      .from(users)
      .where(sql`lower(btrim(${users.email})) = ${emailNorm}`)
      .limit(1);

    if (linkedUser) {
      if (linkedUser.id === params.actor.id) {
        throw new AuthDomainError(
          'SELF_DELETE',
          'Администратор не может удалить собственный email из белого списка.',
          400,
        );
      }
      if (linkedUser.role === 'admin' && linkedUser.isActive) {
        const activeAdmins = await tx
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.role, 'admin'), eq(users.isActive, true)));
        if (activeAdmins.length <= 1) {
          throw new AuthDomainError(
            'LAST_ADMIN',
            'Нельзя удалить из белого списка последнего активного администратора.',
            400,
          );
        }
      }
      // Immediately revoke active sessions when removing from whitelist
      await tx.delete(userSessions).where(eq(userSessions.userId, linkedUser.id));
    }

    await tx.delete(allowedEmails).where(eq(allowedEmails.id, params.id));

    await tx.insert(adminAuditLogs).values({
      actorUserId: params.actor.id,
      actorEmail: normalizeEmail(params.actor.email),
      action: 'allowed_email_deleted',
      targetUserId: linkedUser?.id ?? null,
      targetEmail: emailNorm,
      detailsJson: { assignedRole: existing.assignedRole },
    });

    return { deletedId: params.id, email: emailNorm };
  });
}

export async function updateAdminUserRole(params: {
  targetUserId: number;
  role: UserRole;
  actor: typeof users.$inferSelect;
}) {
  return db.transaction(async (tx) => {
    const activeAdmins = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.role, 'admin'), eq(users.isActive, true)));

    const [target] = await tx
      .select()
      .from(users)
      .where(eq(users.id, params.targetUserId))
      .limit(1);

    if (!target) {
      throw new AuthDomainError('NOT_FOUND', 'Пользователь не найден.', 404);
    }

    if (target.role === 'admin' && params.role === 'user' && target.isActive && activeAdmins.length <= 1) {
      throw new AuthDomainError(
        'LAST_ADMIN',
        'Нельзя понизить последнего активного администратора.',
        400,
      );
    }

    if (target.role === params.role) {
      return toUserProfile(target);
    }

    const [updated] = await tx
      .update(users)
      .set({ role: params.role, updatedAt: new Date() })
      .where(eq(users.id, target.id))
      .returning();

    const emailNorm = normalizeEmail(target.email);
    await tx
      .update(allowedEmails)
      .set({ assignedRole: params.role, updatedAt: new Date() })
      .where(sql`lower(btrim(${allowedEmails.email})) = ${emailNorm}`);

    await tx.insert(adminAuditLogs).values({
      actorUserId: params.actor.id,
      actorEmail: normalizeEmail(params.actor.email),
      action: 'user_role_changed',
      targetUserId: target.id,
      targetEmail: emailNorm,
      detailsJson: { previousRole: target.role, newRole: params.role },
    });

    return toUserProfile(updated);
  });
}

export async function updateAdminUserStatus(params: {
  targetUserId: number;
  isActive: boolean;
  actor: typeof users.$inferSelect;
}) {
  return db.transaction(async (tx) => {
    const activeAdmins = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.role, 'admin'), eq(users.isActive, true)));

    const [target] = await tx
      .select()
      .from(users)
      .where(eq(users.id, params.targetUserId))
      .limit(1);

    if (!target) {
      throw new AuthDomainError('NOT_FOUND', 'Пользователь не найден.', 404);
    }

    if (!params.isActive) {
      if (target.id === params.actor.id) {
        throw new AuthDomainError(
          'SELF_BLOCK',
          'Администратор не может заблокировать сам себя.',
          400,
        );
      }
      if (target.role === 'admin' && target.isActive && activeAdmins.length <= 1) {
        throw new AuthDomainError(
          'LAST_ADMIN',
          'Нельзя заблокировать последнего активного администратора.',
          400,
        );
      }
    }

    const [updated] = await tx
      .update(users)
      .set({ isActive: params.isActive, updatedAt: new Date() })
      .where(eq(users.id, target.id))
      .returning();

    const emailNorm = normalizeEmail(target.email);
    await tx
      .update(allowedEmails)
      .set({ isActive: params.isActive, updatedAt: new Date() })
      .where(sql`lower(btrim(${allowedEmails.email})) = ${emailNorm}`);

    if (!params.isActive) {
      await tx.delete(userSessions).where(eq(userSessions.userId, target.id));
    }

    await tx.insert(adminAuditLogs).values({
      actorUserId: params.actor.id,
      actorEmail: normalizeEmail(params.actor.email),
      action: params.isActive ? 'user_unblocked' : 'user_blocked',
      targetUserId: target.id,
      targetEmail: emailNorm,
      detailsJson: { previousActive: target.isActive, newActive: params.isActive },
    });

    return toUserProfile(updated);
  });
}

export async function updateAdminUserDetails(params: {
  targetUserId: number;
  name?: string | null;
  comment?: string | null;
  role?: UserRole;
  isActive?: boolean;
  actor: typeof users.$inferSelect;
}) {
  return db.transaction(async (tx) => {
    const [target] = await tx
      .select()
      .from(users)
      .where(eq(users.id, params.targetUserId))
      .limit(1);
    if (!target) {
      throw new AuthDomainError('NOT_FOUND', 'Пользователь не найден.', 404);
    }

    const nextRole = params.role ?? (target.role === 'admin' ? 'admin' : 'user');
    const nextActive = params.isActive ?? target.isActive;
    const activeAdmins = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.role, 'admin'), eq(users.isActive, true)));

    if (!nextActive && target.id === params.actor.id) {
      throw new AuthDomainError('SELF_BLOCK', 'Администратор не может заблокировать сам себя.', 400);
    }

    if (
      target.role === 'admin' &&
      target.isActive &&
      (nextRole !== 'admin' || !nextActive) &&
      activeAdmins.length <= 1
    ) {
      throw new AuthDomainError(
        'LAST_ADMIN',
        'Нельзя понизить или заблокировать последнего активного администратора.',
        400,
      );
    }

    const nextName =
      params.name === undefined ? (target.name ?? target.displayName) : params.name?.trim() || null;
    const nextComment =
      params.comment === undefined ? target.comment : params.comment?.trim() || null;

    const [updated] = await tx
      .update(users)
      .set({
        name: nextName,
        displayName: nextName,
        comment: nextComment,
        role: nextRole,
        isActive: nextActive,
        updatedAt: new Date(),
      })
      .where(eq(users.id, target.id))
      .returning();

    const emailNorm = normalizeEmail(target.email);
    const allowedPatch: {
      assignedRole: UserRole;
      isActive: boolean;
      updatedAt: Date;
      comment?: string | null;
    } = { assignedRole: nextRole, isActive: nextActive, updatedAt: new Date() };
    if (params.comment !== undefined) {
      allowedPatch.comment = nextComment;
    }
    await tx
      .update(allowedEmails)
      .set(allowedPatch)
      .where(sql`lower(btrim(${allowedEmails.email})) = ${emailNorm}`);

    if (!nextActive) {
      await tx.delete(userSessions).where(eq(userSessions.userId, target.id));
    }

    await tx.insert(adminAuditLogs).values({
      actorUserId: params.actor.id,
      actorEmail: normalizeEmail(params.actor.email),
      action: 'user_updated',
      targetUserId: target.id,
      targetEmail: emailNorm,
      detailsJson: {
        nameChanged: params.name !== undefined && nextName !== (target.name ?? target.displayName),
        previousRole: target.role,
        newRole: nextRole,
        previousActive: target.isActive,
        newActive: nextActive,
      },
    });

    return toUserProfile(updated);
  });
}

export async function deleteAdminUser(params: {
  targetUserId: number;
  actor: typeof users.$inferSelect;
}) {
  return db.transaction(async (tx) => {
    const activeAdmins = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.role, 'admin'), eq(users.isActive, true)));

    const [target] = await tx
      .select()
      .from(users)
      .where(eq(users.id, params.targetUserId))
      .limit(1);

    if (!target) {
      throw new AuthDomainError('NOT_FOUND', 'Пользователь не найден.', 404);
    }

    if (target.id === params.actor.id) {
      throw new AuthDomainError('SELF_DELETE', 'Администратор не может удалить сам себя.', 400);
    }

    if (target.role === 'admin' && target.isActive && activeAdmins.length <= 1) {
      throw new AuthDomainError(
        'LAST_ADMIN',
        'Нельзя удалить последнего активного администратора.',
        400,
      );
    }

    const emailNorm = normalizeEmail(target.email);

    // Log before deletion (target_user_id is informational integer, no FK blocking deletion)
    await tx.insert(adminAuditLogs).values({
      actorUserId: params.actor.id,
      actorEmail: normalizeEmail(params.actor.email),
      action: 'user_deleted',
      targetUserId: target.id,
      targetEmail: emailNorm,
      detailsJson: { previousRole: target.role, name: target.name ?? target.displayName },
    });

    // Also remove from allowed_emails so repeated login is revoked
    await tx
      .delete(allowedEmails)
      .where(sql`lower(btrim(${allowedEmails.email})) = ${emailNorm}`);

    // Deleting user cascades user_sessions and user-owned records
    await tx.delete(users).where(eq(users.id, target.id));

    return { deletedId: target.id, email: emailNorm };
  });
}

export async function listAuditLogs(limit = 100): Promise<AuditLogRecord[]> {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const rows = await db
    .select()
    .from(adminAuditLogs)
    .orderBy(desc(adminAuditLogs.createdAt))
    .limit(safeLimit);

  return rows.map((r) => ({
    id: r.id,
    actorUserId: r.actorUserId,
    actorEmail: r.actorEmail,
    action: r.action as AuditAction,
    targetUserId: r.targetUserId,
    targetEmail: r.targetEmail,
    details: r.detailsJson ?? {},
    createdAt: r.createdAt.toISOString(),
  }));
}
