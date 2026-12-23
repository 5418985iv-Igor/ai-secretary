/**
 * Client-side auth helpers for email + password + numeric verification code
 * with HttpOnly cookie server-side sessions.
 * No tokens, secrets, passwords, or roles are ever stored in localStorage or sessionStorage.
 */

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

export function mapAuthErrorMessage(errorCode?: string | null, fallback?: string | null): string {
  switch (errorCode) {
    case 'not_allowed':
      return fallback || 'Доступ запрещён. Ваш email не добавлен в белый список — обратитесь к администратору.';
    case 'user_blocked':
    case 'USER_BLOCKED':
      return 'Ваш аккаунт заблокирован администратором.';
    case 'ACCESS_REVOKED':
      return 'Ваш email удалён из белого списка. Доступ к приложению отозван.';
    case 'SESSION_EXPIRED':
      return 'Сессия истекла или была завершена. Войдите снова.';
    case 'SMTP_NOT_CONFIGURED':
      return fallback || 'Отправка писем с кодом подтверждения ещё не настроена на сервере.';
    case 'MAIL_SEND_FAILED':
      return fallback || 'Не удалось отправить письмо с кодом. Проверьте настройки SMTP.';
    case 'INVALID_CREDENTIALS':
      return 'Неверный email или пароль.';
    case 'ALREADY_REGISTERED':
      return fallback || 'Этот email уже зарегистрирован. Выполните вход или сбросьте пароль.';
    case 'NEEDS_PASSWORD_SETUP':
      return fallback || 'Для этого аккаунта ещё не задан пароль. Перейдите в «Регистрация» и подтвердите email.';
    case 'NEEDS_REGISTRATION':
      return fallback || 'Учётная запись не найдена. Зарегистрируйтесь с этим email.';
    case 'INVALID_CODE':
    case 'INVALID_CODE_FORMAT':
    case 'CODE_EXPIRED':
    case 'CODE_NOT_FOUND':
    case 'CODE_TOO_MANY_ATTEMPTS':
    case 'CODE_COOLDOWN':
    case 'RATE_LIMITED':
    case 'LOGIN_LOCKED':
      return fallback || 'Не удалось проверить код подтверждения.';
    default:
      return fallback || 'Не удалось выполнить вход. Попробуйте ещё раз.';
  }
}
