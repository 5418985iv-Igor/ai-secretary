import crypto from 'node:crypto';
import { and, desc, eq, gt, isNull, ne, sql } from 'drizzle-orm';
import { db } from './index.ts';
import {
  adminAuditLogs,
  allowedEmails,
  categories,
  emailVerificationCodes,
  userSessions,
  users,
  type PendingAuthPayload,
} from './schema.ts';
import {
  DEFAULT_CATEGORIES,
  type AdminUserRecord,
  type AllowedEmailRecord,
  type AuditAction,
  type AuditLogRecord,
  type UserProfile,
  type UserRole,
  type UserSessionRecord,
  type VerificationPurpose,
} from '../shared/types.ts';
import { getInitialAdminEmail, isInitialAdminEmail, normalizeEmail } from './migrate.ts';
import {
  CODE_MAX_ATTEMPTS,
  CODE_RESEND_COOLDOWN_MS,
  CODE_TTL_MS,
  SESSION_TTL_MS,
  generateNumericCode,
  hashVerificationCode,
  verifyCodeHash,
} from '../server/emailAuth.ts';

export { SESSION_TTL_MS };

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
    emailVerified: Boolean(row.emailVerifiedAt),
    hasPassword: Boolean(row.passwordHash),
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
 * Existing whitelist verification logic preserved strictly:
 * - Normalized lowercase trimmed email matching against allowed_emails (isActive = true) OR INITIAL_ADMIN_EMAIL.
 * - Blocked users cannot sign in.
 * - Removed/deactivated whitelist entries cannot sign in.
 */
async function checkEmailWhitelistTx(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0] | typeof db,
  rawEmail: string,
): Promise<{
  email: string;
  existingUser: typeof users.$inferSelect | null;
  allowedRow: typeof allowedEmails.$inferSelect | null;
  initialAdminMatch: boolean;
}> {
  const email = normalizeEmail(rawEmail);
  if (!email) {
    throw new AuthDomainError('invalid_email', 'Укажите корректный адрес электронной почты.', 400);
  }

  const initialAdminMatch = isInitialAdminEmail(email);

  const [existingUser] = await tx
    .select()
    .from(users)
    .where(sql`lower(btrim(${users.email})) = ${email}`)
    .limit(1);

  const [allowedRow] = await tx
    .select()
    .from(allowedEmails)
    .where(sql`lower(btrim(${allowedEmails.email})) = ${email}`)
    .limit(1);

  const isWhitelistedActive = Boolean(allowedRow && allowedRow.isActive);

  if (existingUser && !existingUser.isActive) {
    throw new AuthDomainError(
      'user_blocked',
      'Ваш аккаунт заблокирован администратором.',
      403,
    );
  }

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
      'Доступ запрещён. Ваш email отсутствует в белом списке. Обратитесь к администратору.',
      403,
    );
  }

  return {
    email,
    existingUser: existingUser ?? null,
    allowedRow: allowedRow ?? null,
    initialAdminMatch,
  };
}

export async function assertEmailWhitelistedForAuth(rawEmail: string) {
  return checkEmailWhitelistTx(db, rawEmail);
}

export async function findUserByEmail(rawEmail: string): Promise<typeof users.$inferSelect | null> {
  const email = normalizeEmail(rawEmail);
  if (!email) return null;
  const [row] = await db
    .select()
    .from(users)
    .where(sql`lower(btrim(${users.email})) = ${email}`)
    .limit(1);
  return row ?? null;
}

export async function findUserById(userId: number): Promise<typeof users.$inferSelect | null> {
  const [row] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  return row ?? null;
}

/**
 * Generates and stores a single-use 6-digit numeric verification code (SHA-256 hashed only).
 * Enforces resend cooldown and cleans up expired codes.
 */
export async function issueEmailVerificationCode(params: {
  email: string;
  purpose: VerificationPurpose;
  payload?: PendingAuthPayload | null;
  bypassCooldown?: boolean;
}): Promise<{ code: string; expiresAt: Date; expiresInSeconds: number; resendAfterSeconds: number }> {
  const email = normalizeEmail(params.email);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + CODE_TTL_MS);
  const code = generateNumericCode();
  const codeHash = hashVerificationCode(email, params.purpose, code);

  await db.transaction(async (tx) => {
    // Cleanup expired codes
    await tx
      .delete(emailVerificationCodes)
      .where(sql`${emailVerificationCodes.expiresAt} <= NOW()`);

    if (!params.bypassCooldown) {
      const [latest] = await tx
        .select({ createdAt: emailVerificationCodes.createdAt })
        .from(emailVerificationCodes)
        .where(
          and(
            sql`lower(btrim(${emailVerificationCodes.email})) = ${email}`,
            eq(emailVerificationCodes.purpose, params.purpose),
            isNull(emailVerificationCodes.consumedAt),
          ),
        )
        .orderBy(desc(emailVerificationCodes.createdAt))
        .limit(1);

      if (latest) {
        const elapsed = now.getTime() - latest.createdAt.getTime();
        if (elapsed < CODE_RESEND_COOLDOWN_MS) {
          const waitSec = Math.ceil((CODE_RESEND_COOLDOWN_MS - elapsed) / 1000);
          throw new AuthDomainError(
            'CODE_COOLDOWN',
            `Повторно отправить код можно через ${waitSec} сек.`,
            429,
          );
        }
      }
    }

    // Invalidate any previous unconsumed codes for this email + purpose
    await tx
      .update(emailVerificationCodes)
      .set({ consumedAt: now })
      .where(
        and(
          sql`lower(btrim(${emailVerificationCodes.email})) = ${email}`,
          eq(emailVerificationCodes.purpose, params.purpose),
          isNull(emailVerificationCodes.consumedAt),
        ),
      );

    await tx.insert(emailVerificationCodes).values({
      email,
      purpose: params.purpose,
      codeHash,
      payloadJson: params.payload ?? null,
      attempts: 0,
      expiresAt,
      createdAt: now,
    });
  });

  return {
    code,
    expiresAt,
    expiresInSeconds: Math.floor(CODE_TTL_MS / 1000),
    resendAfterSeconds: Math.floor(CODE_RESEND_COOLDOWN_MS / 1000),
  };
}

/**
 * Returns the latest active (unexpired, unconsumed) verification code metadata for resending.
 */
export async function getActiveVerificationChallenge(params: {
  email: string;
  purpose: VerificationPurpose;
}): Promise<typeof emailVerificationCodes.$inferSelect | null> {
  const email = normalizeEmail(params.email);
  const now = new Date();
  const [row] = await db
    .select()
    .from(emailVerificationCodes)
    .where(
      and(
        sql`lower(btrim(${emailVerificationCodes.email})) = ${email}`,
        eq(emailVerificationCodes.purpose, params.purpose),
        isNull(emailVerificationCodes.consumedAt),
        gt(emailVerificationCodes.expiresAt, now),
      ),
    )
    .orderBy(desc(emailVerificationCodes.createdAt))
    .limit(1);

  return row ?? null;
}

/**
 * Verifies and atomically consumes a 6-digit numeric email verification code.
 * Enforces max attempts (brute-force protection) and timing-safe hash equality.
 */
export async function consumeEmailVerificationCode(params: {
  email: string;
  purpose: VerificationPurpose;
  code: string;
}): Promise<{ payload: PendingAuthPayload | null }> {
  const email = normalizeEmail(params.email);
  const cleanCode = params.code.trim();
  if (!/^\d{6}$/.test(cleanCode)) {
    throw new AuthDomainError('INVALID_CODE_FORMAT', 'Введите 6-значный числовой код из письма.', 400);
  }

  const now = new Date();

  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(emailVerificationCodes)
      .where(
        and(
          sql`lower(btrim(${emailVerificationCodes.email})) = ${email}`,
          eq(emailVerificationCodes.purpose, params.purpose),
          isNull(emailVerificationCodes.consumedAt),
        ),
      )
      .orderBy(desc(emailVerificationCodes.createdAt))
      .limit(1);

    if (!row) {
      throw new AuthDomainError(
        'CODE_NOT_FOUND',
        'Код подтверждения не найден или уже использован. Запросите новый код.',
        400,
      );
    }

    if (row.expiresAt.getTime() <= now.getTime()) {
      await tx
        .update(emailVerificationCodes)
        .set({ consumedAt: now })
        .where(eq(emailVerificationCodes.id, row.id));
      throw new AuthDomainError(
        'CODE_EXPIRED',
        'Срок действия кода истёк. Запросите новый код.',
        400,
      );
    }

    if (row.attempts >= CODE_MAX_ATTEMPTS) {
      await tx
        .update(emailVerificationCodes)
        .set({ consumedAt: now })
        .where(eq(emailVerificationCodes.id, row.id));
      throw new AuthDomainError(
        'CODE_TOO_MANY_ATTEMPTS',
        'Превышено число попыток ввода кода. Запросите новый код.',
        429,
      );
    }

    const matches = verifyCodeHash(email, params.purpose, cleanCode, row.codeHash);
    if (!matches) {
      const nextAttempts = row.attempts + 1;
      const exhausted = nextAttempts >= CODE_MAX_ATTEMPTS;
      await tx
        .update(emailVerificationCodes)
        .set({
          attempts: nextAttempts,
          ...(exhausted ? { consumedAt: now } : {}),
        })
        .where(eq(emailVerificationCodes.id, row.id));

      throw new AuthDomainError(
        exhausted ? 'CODE_TOO_MANY_ATTEMPTS' : 'INVALID_CODE',
        exhausted
          ? 'Превышено число попыток ввода кода. Запросите новый код.'
          : `Неверный код подтверждения. Осталось попыток: ${CODE_MAX_ATTEMPTS - nextAttempts}.`,
        exhausted ? 429 : 400,
      );
    }

    await tx
      .update(emailVerificationCodes)
      .set({ consumedAt: now })
      .where(eq(emailVerificationCodes.id, row.id));

    return { payload: row.payloadJson ?? null };
  });
}

/**
 * Deletes an unconsumed verification code if email delivery failed so user can retry immediately.
 */
export async function invalidatePendingVerificationCode(
  email: string,
  purpose: VerificationPurpose,
): Promise<void> {
  const norm = normalizeEmail(email);
  await db
    .update(emailVerificationCodes)
    .set({ consumedAt: new Date() })
    .where(
      and(
        sql`lower(btrim(${emailVerificationCodes.email})) = ${norm}`,
        eq(emailVerificationCodes.purpose, purpose),
        isNull(emailVerificationCodes.consumedAt),
      ),
    );
}

/**
 * Finalizes registration (or first-time password setup for migrated users) after email code verification.
 * Strictly re-checks the whitelist inside the transaction.
 */
export async function finalizeEmailRegistration(params: {
  email: string;
  name?: string | null;
  passwordHash: string;
}) {
  return db.transaction(async (tx) => {
    const { email, existingUser, allowedRow, initialAdminMatch } = await checkEmailWhitelistTx(
      tx,
      params.email,
    );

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

    const cleanName = params.name?.trim() || null;
    const now = new Date();
    let resultUser: typeof users.$inferSelect;

    if (existingUser) {
      if (existingUser.passwordHash) {
        throw new AuthDomainError(
          'ALREADY_REGISTERED',
          'Этот email уже зарегистрирован. Выполните вход или воспользуйтесь сбросом пароля.',
          409,
        );
      }

      const nextRole: UserRole = initialAdminMatch
        ? 'admin'
        : existingUser.role === 'admin'
          ? 'admin'
          : 'user';

      const [updated] = await tx
        .update(users)
        .set({
          email,
          passwordHash: params.passwordHash,
          emailVerifiedAt: now,
          name: cleanName ?? existingUser.name ?? existingUser.displayName,
          displayName: cleanName ?? existingUser.displayName ?? existingUser.name,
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
          detailsJson: { previousRole: existingUser.role, newRole: 'admin', via: 'email_setup' },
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
          email,
          passwordHash: params.passwordHash,
          emailVerifiedAt: now,
          name: cleanName,
          displayName: cleanName,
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
          detailsJson: { newRole: 'admin', via: 'email_registration' },
        });
      }
    }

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
}

/**
 * Finalizes email + password + OTP login after verification code check.
 * Re-checks whitelist and blocked status inside the transaction.
 */
export async function finalizeEmailLogin(params: { email: string }) {
  return db.transaction(async (tx) => {
    const { email, existingUser, allowedRow, initialAdminMatch } = await checkEmailWhitelistTx(
      tx,
      params.email,
    );

    if (!existingUser) {
      throw new AuthDomainError(
        'USER_NOT_FOUND',
        'Учётная запись не найдена. Зарегистрируйтесь с этим email.',
        404,
      );
    }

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

    const nextRole: UserRole = initialAdminMatch
      ? 'admin'
      : existingUser.role === 'admin'
        ? 'admin'
        : 'user';

    const now = new Date();
    const [updated] = await tx
      .update(users)
      .set({
        role: nextRole,
        emailVerifiedAt: existingUser.emailVerifiedAt ?? now,
        lastLoginAt: now,
        updatedAt: now,
      })
      .where(eq(users.id, existingUser.id))
      .returning();

    return updated;
  });
}

/**
 * Updates user's password hash and optionally revokes other/all sessions.
 */
export async function updateUserPassword(params: {
  userId: number;
  passwordHash: string;
  action: 'password_changed' | 'password_reset';
  revokeAllSessions?: boolean;
  keepSessionId?: number | null;
}) {
  return db.transaction(async (tx) => {
    const [target] = await tx
      .select()
      .from(users)
      .where(eq(users.id, params.userId))
      .limit(1);

    if (!target) {
      throw new AuthDomainError('NOT_FOUND', 'Пользователь не найден.', 404);
    }

    const now = new Date();
    const [updated] = await tx
      .update(users)
      .set({
        passwordHash: params.passwordHash,
        emailVerifiedAt: target.emailVerifiedAt ?? now,
        updatedAt: now,
      })
      .where(eq(users.id, target.id))
      .returning();

    if (params.revokeAllSessions) {
      await tx.delete(userSessions).where(eq(userSessions.userId, target.id));
    } else if (params.keepSessionId) {
      await tx
        .delete(userSessions)
        .where(
          and(eq(userSessions.userId, target.id), ne(userSessions.id, params.keepSessionId)),
        );
    }

    await tx.insert(adminAuditLogs).values({
      actorUserId: target.id,
      actorEmail: normalizeEmail(target.email),
      action: params.action,
      targetUserId: target.id,
      targetEmail: normalizeEmail(target.email),
      detailsJson: {
        sessionsRevoked: Boolean(params.revokeAllSessions || params.keepSessionId),
      },
    });

    return updated;
  });
}

/**
 * Session management in PostgreSQL so sessions survive container restarts,
 * display active devices, and can be revoked individually or all at once.
 */
export async function createUserSession(
  userId: number,
  meta?: {
    userAgent?: string | null;
    ipAddress?: string | null;
    deviceLabel?: string | null;
  },
): Promise<{ sessionId: number; rawToken: string; expiresAt: Date }> {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  // Best-effort cleanup of expired sessions
  await db.delete(userSessions).where(sql`${userSessions.expiresAt} <= NOW()`);

  const [created] = await db
    .insert(userSessions)
    .values({
      userId,
      tokenHash,
      userAgent: meta?.userAgent ?? null,
      ipAddress: meta?.ipAddress ?? null,
      deviceLabel: meta?.deviceLabel ?? 'Неизвестное устройство',
      expiresAt,
    })
    .returning({ id: userSessions.id });

  return { sessionId: created.id, rawToken, expiresAt };
}

export async function getActiveSessionUser(rawToken: string | undefined | null): Promise<{
  sessionId: number;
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
    return { sessionId, user, revokedReason: 'USER_BLOCKED' };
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
      return { sessionId, user, revokedReason: 'ACCESS_REVOKED' };
    }
  }

  // Opportunistically refresh last_used_at (without blocking on errors)
  void db
    .update(userSessions)
    .set({ lastUsedAt: now })
    .where(eq(userSessions.id, sessionId))
    .catch(() => {});

  return { sessionId, user };
}

export async function listUserSessions(
  userId: number,
  currentSessionId?: number | null,
): Promise<UserSessionRecord[]> {
  const now = new Date();
  const rows = await db
    .select({
      id: userSessions.id,
      deviceLabel: userSessions.deviceLabel,
      ipAddress: userSessions.ipAddress,
      createdAt: userSessions.createdAt,
      lastUsedAt: userSessions.lastUsedAt,
      expiresAt: userSessions.expiresAt,
    })
    .from(userSessions)
    .where(and(eq(userSessions.userId, userId), gt(userSessions.expiresAt, now)))
    .orderBy(desc(userSessions.lastUsedAt));

  return rows.map((r) => ({
    id: r.id,
    deviceLabel: r.deviceLabel || 'Неизвестное устройство',
    ipAddress: r.ipAddress ?? null,
    createdAt: r.createdAt.toISOString(),
    lastUsedAt: r.lastUsedAt.toISOString(),
    expiresAt: r.expiresAt.toISOString(),
    isCurrent: currentSessionId != null && r.id === currentSessionId,
  }));
}

export async function revokeUserSessionById(params: {
  targetUserId: number;
  sessionId: number;
  actor: typeof users.$inferSelect;
}): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [deleted] = await tx
      .delete(userSessions)
      .where(
        and(eq(userSessions.id, params.sessionId), eq(userSessions.userId, params.targetUserId)),
      )
      .returning({ id: userSessions.id, deviceLabel: userSessions.deviceLabel });

    if (!deleted) return false;

    const [targetUser] = await tx
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, params.targetUserId))
      .limit(1);

    await tx.insert(adminAuditLogs).values({
      actorUserId: params.actor.id,
      actorEmail: normalizeEmail(params.actor.email),
      action: 'session_revoked',
      targetUserId: params.targetUserId,
      targetEmail: targetUser ? normalizeEmail(targetUser.email) : null,
      detailsJson: { sessionId: deleted.id, deviceLabel: deleted.deviceLabel ?? null },
    });

    return true;
  });
}

export async function revokeOtherUserSessions(params: {
  userId: number;
  currentSessionId: number;
}): Promise<number> {
  const deleted = await db
    .delete(userSessions)
    .where(and(eq(userSessions.userId, params.userId), ne(userSessions.id, params.currentSessionId)))
    .returning({ id: userSessions.id });
  return deleted.length;
}

export async function revokeSessionByToken(rawToken: string | undefined | null): Promise<void> {
  if (!rawToken) return;
  const tokenHash = hashSessionToken(rawToken);
  await db.delete(userSessions).where(eq(userSessions.tokenHash, tokenHash));
}

export async function revokeAllUserSessions(
  userId: number,
  actor?: typeof users.$inferSelect,
): Promise<number> {
  const deleted = await db
    .delete(userSessions)
    .where(eq(userSessions.userId, userId))
    .returning({ id: userSessions.id });

  if (actor) {
    const [targetUser] = await db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    await db.insert(adminAuditLogs).values({
      actorUserId: actor.id,
      actorEmail: normalizeEmail(actor.email),
      action: 'sessions_revoked_all',
      targetUserId: userId,
      targetEmail: targetUser ? normalizeEmail(targetUser.email) : null,
      detailsJson: { revokedCount: deleted.length },
    });
  }

  return deleted.length;
}

// =============================================================================
// Admin queries (users, allowed_emails, audit logs)
// =============================================================================

export async function listAdminUsersAndWhitelist(filters?: {
  search?: string;
  role?: string;
  status?: string;
}) {
  const now = new Date();
  const [userRows, allowedRows, sessionCountRows] = await Promise.all([
    db.select().from(users).orderBy(desc(users.createdAt)),
    db.select().from(allowedEmails).orderBy(desc(allowedEmails.createdAt)),
    db
      .select({
        userId: userSessions.userId,
        cnt: sql<number>`count(*)::int`,
      })
      .from(userSessions)
      .where(gt(userSessions.expiresAt, now))
      .groupBy(userSessions.userId),
  ]);

  const sessionsByUserId = new Map<number, number>();
  for (const row of sessionCountRows) {
    sessionsByUserId.set(row.userId, Number(row.cnt));
  }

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
      email: emailNorm,
      name: u.name ?? u.displayName ?? null,
      avatarUrl: u.avatarUrl ?? u.photoUrl ?? null,
      role: u.role === 'admin' ? 'admin' : 'user',
      isActive: u.isActive,
      hasPassword: Boolean(u.passwordHash),
      emailVerified: Boolean(u.emailVerifiedAt),
      activeSessionsCount: sessionsByUserId.get(u.id) ?? 0,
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
      throw new AuthDomainError('EMAIL_EXISTS', 'Этот email уже есть в белом списке.', 409);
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
