import type { Request, Response, NextFunction } from 'express';
import { getActiveSessionUser } from '../db/adminQueries.ts';
import type { users } from '../db/schema.ts';
import {
  clearAllSessionCookies,
  extractSessionTokens,
  isAllowedRequestOrigin,
} from '../server/emailAuth.ts';

export type DbUser = typeof users.$inferSelect;

export interface AuthRequest extends Request {
  authUser?: DbUser;
  authSessionId?: number;
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function verifyCsrfIfMutation(req: Request, res: Response): boolean {
  if (!MUTATING_METHODS.has(req.method.toUpperCase())) return true;
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  const requestedWith =
    typeof req.headers['x-requested-with'] === 'string'
      ? req.headers['x-requested-with']
      : undefined;
  const forwardedHost =
    typeof req.headers['x-forwarded-host'] === 'string'
      ? req.headers['x-forwarded-host'].split(',')[0].trim()
      : undefined;
  const host = forwardedHost || req.headers.host;

  if (!isAllowedRequestOrigin(origin, requestedWith, host)) {
    res.status(403).json({
      error: 'Запрос отклонён системой защиты CSRF (недопустимый Origin).',
      code: 'CSRF_FORBIDDEN',
    });
    return false;
  }
  return true;
}

export const requireCsrfOrigin = (
  req: Request,
  res: Response,
  next: NextFunction,
): void => {
  if (!verifyCsrfIfMutation(req, res)) return;
  next();
};

/**
 * Verifies server-side HttpOnly session cookie against PostgreSQL user_sessions, users, and allowed_emails.
 * Never trusts role, email, or user_id supplied by the browser.
 */
export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  if (!verifyCsrfIfMutation(req, res)) return;

  const tokens = extractSessionTokens(req);

  if (tokens.length === 0) {
    res.status(401).json({ error: 'Требуется авторизация по email и паролю.', code: 'UNAUTHENTICATED' });
    return;
  }

  try {
    let result: Awaited<ReturnType<typeof getActiveSessionUser>> = null;
    for (const token of tokens) {
      const candidate = await getActiveSessionUser(token);
      if (candidate && !candidate.revokedReason) {
        result = candidate;
        break;
      }
      if (candidate && !result) {
        result = candidate;
      }
    }

    if (!result) {
      clearAllSessionCookies(res);
      res.status(401).json({
        error: 'Сессия недействительна или истекла. Войдите снова.',
        code: 'SESSION_EXPIRED',
      });
      return;
    }

    if (result.revokedReason === 'USER_BLOCKED') {
      clearAllSessionCookies(res);
      res.status(403).json({
        error: 'Ваш аккаунт заблокирован администратором.',
        code: 'USER_BLOCKED',
      });
      return;
    }

    if (result.revokedReason === 'ACCESS_REVOKED') {
      clearAllSessionCookies(res);
      res.status(403).json({
        error: 'Ваш email удалён из белого списка. Доступ отозван.',
        code: 'ACCESS_REVOKED',
      });
      return;
    }

    req.authUser = result.user;
    req.authSessionId = result.sessionId;
    next();
  } catch (error) {
    console.error('Error in requireAuth middleware:', error);
    res.status(500).json({ error: 'Ошибка проверки сессии на сервере.' });
  }
};

/**
 * Enforces admin role on backend API endpoints based strictly on database state.
 */
export const requireAdmin = (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): void => {
  const user = req.authUser;
  if (!user) {
    res.status(401).json({ error: 'Требуется авторизация.', code: 'UNAUTHENTICATED' });
    return;
  }
  if (!user.isActive) {
    res.status(403).json({ error: 'Ваш аккаунт заблокирован.', code: 'USER_BLOCKED' });
    return;
  }
  if (user.role !== 'admin') {
    res.status(403).json({
      error: 'Недостаточно прав. Доступ разрешён только администратору.',
      code: 'FORBIDDEN',
    });
    return;
  }
  next();
};
