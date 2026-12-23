import crypto from 'node:crypto';
import type { CookieOptions, Request, Response } from 'express';
import { getInitialAdminEmail, normalizeEmail } from '../db/migrate.ts';
import type { AuthConfigStatus, VerificationPurpose } from '../shared/types.ts';
import { getSmtpConfig } from './mailer.ts';

export const SESSION_COOKIE_NAME = 'sid';
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const CODE_TTL_MINUTES = 10;
export const CODE_TTL_MS = CODE_TTL_MINUTES * 60 * 1000;
export const CODE_RESEND_COOLDOWN_SECONDS = 60;
export const CODE_RESEND_COOLDOWN_MS = CODE_RESEND_COOLDOWN_SECONDS * 1000;
export const CODE_MAX_ATTEMPTS = 5;

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

export function getAppUrl(): string {
  const port = process.env['PORT'] || '3000';
  const raw = (process.env['APP_URL'] || `http://localhost:${port}`).trim();
  return raw.replace(/\/+$/, '');
}

export function getExpectedOrigin(): string {
  return new URL(getAppUrl()).origin;
}

export function isHttpsApp(): boolean {
  try {
    return new URL(getAppUrl()).protocol === 'https:';
  } catch {
    return false;
  }
}

export function buildAuthConfigStatus(hasActiveAdmin: boolean): AuthConfigStatus {
  const smtp = getSmtpConfig();

  return {
    smtpConfigured: smtp.configured,
    missingSmtp: smtp.missing,
    initialAdminConfigured: Boolean(getInitialAdminEmail()),
    hasActiveAdmin,
    codeTtlMinutes: CODE_TTL_MINUTES,
    resendCooldownSeconds: CODE_RESEND_COOLDOWN_SECONDS,
  };
}

/**
 * Cookie attributes:
 * - Always HttpOnly (prevents XSS theft of session cookies).
 * - On HTTPS (preview iframe & production server): Secure + SameSite=None + Partitioned.
 * - On plain HTTP localhost: Secure=false + SameSite=Lax so local development works.
 */
export function getSessionCookieOptions(withMaxAge = true): CookieOptions {
  const secure = isHttpsApp();
  return {
    httpOnly: true,
    secure,
    sameSite: secure ? 'none' : 'lax',
    ...(secure ? { partitioned: true } : {}),
    path: '/',
    ...(withMaxAge ? { maxAge: SESSION_TTL_MS } : {}),
  };
}

/**
 * Extracts all values for the session cookie from the raw Cookie header.
 * Prevents a stale duplicate cookie (e.g., an old unpartitioned `sid` alongside a new
 * `Partitioned` `sid`) from shadowing a newly created valid session.
 */
export function extractSessionTokens(req: Request): string[] {
  const seen = new Set<string>();
  const tokens: string[] = [];
  const push = (raw: string | undefined) => {
    if (!raw) return;
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    tokens.push(trimmed);
  };

  const cookieHeader = req.headers.cookie;
  if (typeof cookieHeader === 'string' && cookieHeader.length > 0) {
    const prefix = `${SESSION_COOKIE_NAME}=`;
    for (const part of cookieHeader.split(';')) {
      const trimmed = part.trim();
      if (!trimmed.startsWith(prefix)) continue;
      const rawVal = trimmed.slice(prefix.length);
      try {
        push(decodeURIComponent(rawVal));
      } catch {
        push(rawVal);
      }
    }
  }

  const parsed = req.cookies?.[SESSION_COOKIE_NAME];
  if (typeof parsed === 'string') {
    push(parsed);
  }

  return tokens;
}

/**
 * Clears stale session cookie variants that differ from the current attribute set
 * (for example, unpartitioned or non-Secure cookies left over from earlier deployments).
 */
export function clearLegacySessionCookies(res: Response): void {
  const secure = isHttpsApp();
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure: false,
    sameSite: 'lax',
    path: '/',
  });
  if (secure) {
    res.clearCookie(SESSION_COOKIE_NAME, {
      httpOnly: true,
      secure: true,
      sameSite: 'none',
      path: '/',
    });
  } else {
    res.clearCookie(SESSION_COOKIE_NAME, {
      httpOnly: true,
      secure: true,
      sameSite: 'none',
      partitioned: true,
      path: '/',
    });
  }
}

/**
 * Clears both current and legacy session cookie variants.
 */
export function clearAllSessionCookies(res: Response): void {
  clearLegacySessionCookies(res);
  res.clearCookie(SESSION_COOKIE_NAME, getSessionCookieOptions(false));
}

export function isAllowedRequestOrigin(
  originHeader: string | undefined,
  requestedWithHeader: string | undefined,
  hostHeader: string | undefined,
): boolean {
  const expectedOrigin = getExpectedOrigin();

  if (originHeader) {
    if (originHeader === expectedOrigin) return true;
    if (hostHeader) {
      try {
        const parsedOrigin = new URL(originHeader);
        if (parsedOrigin.host === hostHeader) {
          return true;
        }
      } catch {
        return false;
      }
    }
    return false;
  }

  return requestedWithHeader === 'XMLHttpRequest';
}

// =============================================================================
// Password hashing (scrypt with random 16-byte salt & timing-safe comparison)
// =============================================================================

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(
      password,
      salt,
      SCRYPT_KEYLEN,
      { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P },
      (err, key) => {
        if (err) reject(err);
        else resolve(key);
      },
    );
  });
  return `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string | null | undefined): Promise<boolean> {
  if (!storedHash || !password) return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const saltHex = parts[1];
  const hashHex = parts[2];
  if (!/^[0-9a-f]+$/i.test(saltHex) || !/^[0-9a-f]+$/i.test(hashHex)) return false;

  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(hashHex, 'hex');
  if (expected.length !== SCRYPT_KEYLEN) return false;

  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(
      password,
      salt,
      SCRYPT_KEYLEN,
      { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P },
      (err, key) => {
        if (err) reject(err);
        else resolve(key);
      },
    );
  });

  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

// =============================================================================
// Numeric 6-digit OTP generation & hashing
// =============================================================================

export function generateNumericCode(): string {
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
}

export function hashVerificationCode(
  email: string,
  purpose: VerificationPurpose,
  code: string,
): string {
  const normalized = `${normalizeEmail(email)}:${purpose}:${code.trim()}`;
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
}

export function verifyCodeHash(
  email: string,
  purpose: VerificationPurpose,
  code: string,
  expectedHash: string,
): boolean {
  const actualBuf = Buffer.from(hashVerificationCode(email, purpose, code), 'hex');
  const expectedBuf = Buffer.from(expectedHash, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

// =============================================================================
// Session device metadata helpers
// =============================================================================

export function extractClientIp(req: Request): string | null {
  const xff = req.headers['x-forwarded-for'];
  const raw = Array.isArray(xff) ? xff[0] : typeof xff === 'string' ? xff.split(',')[0] : req.ip;
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^::ffff:/, '');
  return cleaned.slice(0, 64) || null;
}

export function extractUserAgent(req: Request): string | null {
  const ua = req.headers['user-agent'];
  if (typeof ua !== 'string' || !ua.trim()) return null;
  return ua.trim().slice(0, 500);
}

export function parseDeviceLabel(userAgent: string | null | undefined): string {
  if (!userAgent) return 'Неизвестное устройство';
  const ua = userAgent;

  let browser = 'Браузер';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/YaBrowser\//i.test(ua)) browser = 'Яндекс Браузер';
  else if (/OPR\/|Opera/i.test(ua)) browser = 'Opera';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) browser = 'Chrome';
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = 'Safari';

  let os = '';
  if (/iPhone/i.test(ua)) os = 'iPhone';
  else if (/iPad/i.test(ua)) os = 'iPad';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Windows NT/i.test(ua)) os = 'Windows';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  return os ? `${browser} · ${os}` : browser;
}

// =============================================================================
// Sliding-window rate limiter for auth endpoints
// =============================================================================

interface RateBucket {
  count: number;
  resetAt: number;
}

const rateBuckets = new Map<string, RateBucket>();
let lastRateCleanup = Date.now();

function cleanupRateBuckets(now: number) {
  if (now - lastRateCleanup < 60_000) return;
  lastRateCleanup = now;
  for (const [k, v] of rateBuckets.entries()) {
    if (v.resetAt <= now) rateBuckets.delete(k);
  }
}

export function checkRateLimit(key: string, maxRequests: number, windowMs: number): {
  allowed: boolean;
  retryAfterSeconds: number;
} {
  const now = Date.now();
  cleanupRateBuckets(now);

  const existing = rateBuckets.get(key);
  if (!existing || existing.resetAt <= now) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSeconds: 0 };
  }

  if (existing.count >= maxRequests) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    };
  }

  existing.count += 1;
  return { allowed: true, retryAfterSeconds: 0 };
}

export function resetRateLimit(key: string): void {
  rateBuckets.delete(key);
}
