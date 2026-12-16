/**
 * Client-side auth helpers for self-hosted Google OAuth 2.0 + HttpOnly cookie sessions.
 * No tokens, secrets, or roles are ever stored in localStorage or sessionStorage.
 */

export function isTrustedOAuthOrigin(origin: string): boolean {
  return origin === window.location.origin;
}

export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('X-Requested-With', 'XMLHttpRequest');
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(input, {
    ...init,
    credentials: 'include',
    headers,
  });
}

export async function requestGoogleAuthUrl(): Promise<string> {
  const res = await authFetch('/api/auth/google/url');
  const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
  if (!res.ok || !data.url) {
    throw new Error(data.error || 'Не удалось получить ссылку авторизации Google.');
  }
  return data.url;
}

export function mapAuthErrorMessage(errorCode?: string | null, fallback?: string | null): string {
  switch (errorCode) {
    case 'not_allowed':
      return fallback || 'Доступ запрещён. Ваш Gmail-адрес не добавлен в белый список — обратитесь к администратору.';
    case 'user_blocked':
      return 'Ваш аккаунт заблокирован администратором.';
    case 'ACCESS_REVOKED':
      return 'Ваш email удалён из белого списка. Доступ к приложению отозван.';
    case 'USER_BLOCKED':
      return 'Ваш аккаунт заблокирован администратором.';
    case 'sub_mismatch':
      return 'Этот email уже привязан к другому аккаунту Google. Обратитесь к администратору.';
    case 'email_unverified':
      return 'Ваш email-адрес не подтверждён в Google.';
    case 'oauth_not_configured':
      return fallback || 'Авторизация Google OAuth ещё не настроена на сервере.';
    case 'invalid_state':
      return 'Ошибка проверки безопасности при входе. Попробуйте нажать кнопку ещё раз.';
    case 'access_denied':
      return 'Вход через Google отменён.';
    default:
      return fallback || 'Не удалось выполнить вход через Google. Попробуйте ещё раз.';
  }
}
