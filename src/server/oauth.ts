import crypto from 'node:crypto';
import type { CookieOptions } from 'express';
import { OAuth2Client } from 'google-auth-library';
import { getInitialAdminEmail } from '../db/migrate.ts';
import { SESSION_TTL_MS, hasAnyActiveAdmin } from '../db/adminQueries.ts';
import type { AuthConfigStatus } from '../shared/types.ts';

const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const VALID_GOOGLE_ISSUERS = new Set(['accounts.google.com', 'https://accounts.google.com']);

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING_STATES = 1000;

export const STATE_COOKIE_NAME = 'oauth_state_nonce';
export const SESSION_COOKIE_NAME = 'sid';

interface PendingOAuthState {
  nonceHash: string;
  oidcNonce: string;
  codeVerifier: string;
  expiresAt: number;
}

const globalStore = globalThis as typeof globalThis & {
  __googleOAuthPendingStates?: Map<string, PendingOAuthState>;
};

const pendingStates = (globalStore.__googleOAuthPendingStates ??= new Map());

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function base64UrlSha256(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('base64url');
}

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

export function getRedirectUri(): string {
  return `${getAppUrl()}/auth/callback`;
}

export function getGoogleClientId(): string {
  return (process.env['GOOGLE_CLIENT_ID'] || '').trim();
}

export function getGoogleClientSecret(): string {
  return (process.env['GOOGLE_CLIENT_SECRET'] || '').trim();
}

export async function getAuthConfigStatus(): Promise<AuthConfigStatus> {
  const missing: string[] = [];
  if (!getGoogleClientId()) missing.push('GOOGLE_CLIENT_ID');
  if (!getGoogleClientSecret()) missing.push('GOOGLE_CLIENT_SECRET');

  let hasActiveAdmin = false;
  try {
    hasActiveAdmin = await hasAnyActiveAdmin();
  } catch {
    hasActiveAdmin = false;
  }

  return {
    googleConfigured: missing.length === 0,
    missing,
    initialAdminConfigured: Boolean(getInitialAdminEmail()),
    hasActiveAdmin,
    redirectUri: getRedirectUri(),
  };
}

/**
 * Cookie attributes:
 * - Always HttpOnly (prevents XSS theft of session/state cookies).
 * - On HTTPS (AI Studio preview iframe & production Russian server): Secure + SameSite=None (without Partitioned).
 * - On plain HTTP localhost: Secure=false + SameSite=Lax so local development still works.
 */
export function getSessionCookieOptions(withMaxAge = true): CookieOptions {
  const secure = isHttpsApp();
  return {
    httpOnly: true,
    secure,
    sameSite: secure ? 'none' : 'lax',
    path: '/',
    ...(withMaxAge ? { maxAge: SESSION_TTL_MS } : {}),
  };
}

export function getStateCookieOptions(withMaxAge = true): CookieOptions {
  const secure = isHttpsApp();
  return {
    httpOnly: true,
    secure,
    sameSite: secure ? 'none' : 'lax',
    path: '/auth/callback',
    ...(withMaxAge ? { maxAge: STATE_TTL_MS } : {}),
  };
}

export function isAllowedRequestOrigin(
  originHeader: string | undefined,
  requestedWithHeader: string | undefined,
  hostHeader: string | undefined,
): boolean {
  const expectedOrigin = getExpectedOrigin();

  if (originHeader) {
    if (originHeader === expectedOrigin) return true;
    // Allow matching exact forwarded/local Host header for reverse-proxy deployments where APP_URL differs in local dev
    if (hostHeader) {
      try {
        const parsedOrigin = new URL(originHeader);
        if (parsedOrigin.host === hostHeader && !isHttpsApp()) {
          return true;
        }
      } catch {
        return false;
      }
    }
    return false;
  }

  // Allow non-browser / same-origin programmatic requests only when explicit custom CSRF header is sent
  return requestedWithHeader === 'XMLHttpRequest';
}

export function createGoogleAuthorizationUrl(): {
  url: string;
  stateCookieValue: string;
} {
  const clientId = getGoogleClientId();
  if (!clientId) {
    throw new Error('GOOGLE_CLIENT_ID is not configured on the server.');
  }

  const now = Date.now();
  for (const [k, v] of pendingStates.entries()) {
    if (v.expiresAt <= now) pendingStates.delete(k);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldest = pendingStates.keys().next().value;
    if (!oldest) break;
    pendingStates.delete(oldest);
  }

  const state = crypto.randomBytes(32).toString('hex');
  const browserNonce = crypto.randomBytes(32).toString('hex');
  const oidcNonce = crypto.randomBytes(24).toString('base64url');
  const codeVerifier = crypto.randomBytes(48).toString('base64url');
  const codeChallenge = base64UrlSha256(codeVerifier);

  pendingStates.set(state, {
    nonceHash: sha256Hex(browserNonce),
    oidcNonce,
    codeVerifier,
    expiresAt: now + STATE_TTL_MS,
  });

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: getRedirectUri(),
    response_type: 'code',
    scope: 'openid email profile',
    state,
    nonce: oidcNonce,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
    access_type: 'online',
  });

  return {
    url: `${GOOGLE_AUTHORIZE_URL}?${params.toString()}`,
    stateCookieValue: browserNonce,
  };
}

export function consumeOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined,
): { oidcNonce: string; codeVerifier: string } | null {
  if (!incomingState || !cookieNonce) return null;
  const entry = pendingStates.get(incomingState);
  if (!entry) return null;
  pendingStates.delete(incomingState); // Single-use CSRF protection
  if (entry.expiresAt <= Date.now()) return null;

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  if (
    expectedBuf.length !== actualBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, actualBuf)
  ) {
    return null;
  }

  return { oidcNonce: entry.oidcNonce, codeVerifier: entry.codeVerifier };
}

export interface VerifiedGoogleIdentity {
  sub: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
}

/**
 * Exchanges authorization code for Google tokens on the server and strictly verifies the Google ID Token:
 * - Signature (Google JWKS via google-auth-library)
 * - Issuer (accounts.google.com / https://accounts.google.com)
 * - Audience (GOOGLE_CLIENT_ID)
 * - Expiration (exp)
 * - Nonce (prevents ID token replay)
 * - email_verified === true
 * - sub (non-empty Google Subject ID)
 */
export async function exchangeAndVerifyGoogleCode(
  code: string,
  expectedOidcNonce: string,
  codeVerifier: string,
): Promise<VerifiedGoogleIdentity> {
  const clientId = getGoogleClientId();
  const clientSecret = getGoogleClientSecret();
  if (!clientId || !clientSecret) {
    throw new Error('Google OAuth credentials are not configured on the server.');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);

  let tokenData: { id_token?: string; error?: string; error_description?: string };
  try {
    const tokenResp = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: getRedirectUri(),
        code_verifier: codeVerifier,
      }),
      signal: controller.signal,
    });

    const rawText = await tokenResp.text();
    try {
      tokenData = JSON.parse(rawText) as { id_token?: string; error?: string; error_description?: string };
    } catch {
      throw new Error('Google token endpoint returned a non-JSON response.');
    }

    if (!tokenResp.ok || !tokenData.id_token) {
      throw new Error(tokenData.error_description || tokenData.error || 'Token exchange failed');
    }
  } finally {
    clearTimeout(timer);
  }

  const oauthClient = new OAuth2Client(clientId);
  const ticket = await oauthClient.verifyIdToken({
    idToken: tokenData.id_token,
    audience: clientId,
  });

  const payload = ticket.getPayload();
  if (!payload) {
    throw new Error('Invalid Google ID Token payload.');
  }

  if (!payload.iss || !VALID_GOOGLE_ISSUERS.has(payload.iss)) {
    throw new Error('Invalid Google ID Token issuer.');
  }

  const audMatches =
    payload.aud === clientId ||
    (Array.isArray(payload.aud) && payload.aud.includes(clientId));
  if (!audMatches) {
    throw new Error('Invalid Google ID Token audience.');
  }

  if (!payload.exp || payload.exp * 1000 <= Date.now()) {
    throw new Error('Google ID Token has expired.');
  }

  if (!payload.nonce || payload.nonce !== expectedOidcNonce) {
    throw new Error('Google ID Token nonce mismatch.');
  }

  if (!payload.sub || typeof payload.sub !== 'string') {
    throw new Error('Missing Google Subject ID (sub).');
  }

  if (!payload.email || typeof payload.email !== 'string') {
    throw new Error('Google account did not return an email address.');
  }

  if (payload.email_verified !== true) {
    const err = new Error('Google email address is not verified.');
    (err as Error & { code?: string }).code = 'email_unverified';
    throw err;
  }

  return {
    sub: payload.sub,
    email: payload.email.trim().toLowerCase(),
    name: payload.name ? payload.name.trim() : null,
    avatarUrl: payload.picture ? payload.picture.trim() : null,
  };
}

export function renderOAuthCallbackHtml(
  success: boolean,
  errorCode?: string,
  errorMessage?: string,
): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS' }
    : {
        type: 'OAUTH_AUTH_ERROR',
        errorCode: errorCode || 'auth_failed',
        error: errorMessage || 'Не удалось выполнить вход через Google.',
      };

  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const escapedStatus = success
    ? 'Вход выполнен успешно. Это окно закроется автоматически.'
    : 'Не удалось выполнить вход. Вы можете закрыть это окно и попробовать снова.';

  return `<!doctype html>
<html lang="ru">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Авторизация Google</title>
  </head>
  <body style="font-family: system-ui, sans-serif; padding: 2rem; color: #0f172a; background: #f8fafc;">
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          try {
            window.opener.postMessage(msg, window.location.origin);
          } catch (e) {}
          window.close();
        } else {
          var target = msg.type === 'OAUTH_AUTH_SUCCESS'
            ? '/'
            : '/?auth_error=' + encodeURIComponent(msg.errorCode || 'auth_failed');
          window.location.href = target;
        }
      })();
    </script>
    <p>${escapedStatus}</p>
  </body>
</html>`;
}
