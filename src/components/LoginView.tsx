import { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  BookOpenCheck,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  MailCheck,
  ShieldAlert,
} from 'lucide-react';
import { ApiError, api } from '../lib/api';
import { mapAuthErrorMessage } from '../lib/auth';
import type { AuthConfigStatus, UserProfile, VerificationPurpose } from '../shared/types';
import { PWAInstallButton } from './PWAInstallButton';

interface LoginViewProps {
  onAuthenticated: (user: UserProfile) => Promise<void>;
  externalError: string | null;
  onClearExternalError: () => void;
  config?: AuthConfigStatus | null;
}

type AuthMode = 'login' | 'register' | 'reset';

interface ChallengeState {
  email: string;
  purpose: VerificationPurpose;
  message: string;
  expiresInSeconds: number;
}

export function LoginView({
  onAuthenticated,
  externalError,
  onClearExternalError,
  config,
}: LoginViewProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const [mode, setMode] = useState<AuthMode>('login');
  const [challenge, setChallenge] = useState<ChallengeState | null>(null);

  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [code, setCode] = useState('');

  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const smtpMissing = config && !config.smtpConfigured;
  const adminUnset = config && !config.initialAdminConfigured && !config.hasActiveAdmin;
  const activeError = error || externalError;

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setInterval(() => {
      setCooldown((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldown]);

  const resetMessages = () => {
    setError(null);
    setNotice(null);
    onClearExternalError();
  };

  const switchMode = (next: AuthMode) => {
    setMode(next);
    setChallenge(null);
    setCode('');
    setPassword('');
    setConfirmPassword('');
    resetMessages();
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    resetMessages();
    setBusy(true);
    try {
      const res = await api.login({ email: email.trim(), password });
      setChallenge({
        email: res.email,
        purpose: 'login',
        message: res.message,
        expiresInSeconds: res.expiresInSeconds,
      });
      setCooldown(res.resendAfterSeconds);
      setCode('');
      setNotice(res.message);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === 'NEEDS_PASSWORD_SETUP' || err.code === 'NEEDS_REGISTRATION') {
          setMode('register');
          setPassword('');
          setConfirmPassword('');
          setError(mapAuthErrorMessage(err.code, err.message));
          return;
        }
        setError(mapAuthErrorMessage(err.code, err.message));
      } else {
        setError('Не удалось выполнить вход. Попробуйте ещё раз.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    resetMessages();
    if (password.length < 8) {
      setError('Пароль должен содержать минимум 8 символов.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Пароли не совпадают.');
      return;
    }
    setBusy(true);
    try {
      const res = await api.register({
        email: email.trim(),
        name: name.trim() || null,
        password,
      });
      setChallenge({
        email: res.email,
        purpose: 'register',
        message: res.message,
        expiresInSeconds: res.expiresInSeconds,
      });
      setCooldown(res.resendAfterSeconds);
      setCode('');
      setNotice(res.message);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(mapAuthErrorMessage(err.code, err.message));
      } else {
        setError('Не удалось начать регистрацию. Попробуйте ещё раз.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleResetRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    resetMessages();
    setBusy(true);
    try {
      const res = await api.requestPasswordReset(email.trim());
      setChallenge({
        email: res.email,
        purpose: 'reset_password',
        message: res.message,
        expiresInSeconds: res.expiresInSeconds,
      });
      setCooldown(res.resendAfterSeconds);
      setCode('');
      setPassword('');
      setConfirmPassword('');
      setNotice(res.message);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(mapAuthErrorMessage(err.code, err.message));
      } else {
        setError('Не удалось отправить код для сброса пароля.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleVerifySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!challenge) return;
    resetMessages();

    const cleanCode = code.replace(/\D/g, '');
    if (cleanCode.length !== 6) {
      setError('Введите 6-значный числовой код из письма.');
      return;
    }

    if (challenge.purpose === 'reset_password') {
      if (password.length < 8) {
        setError('Новый пароль должен содержать минимум 8 символов.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Пароли не совпадают.');
        return;
      }
    }

    setBusy(true);
    try {
      if (challenge.purpose === 'reset_password') {
        const res = await api.confirmPasswordReset({
          email: challenge.email,
          code: cleanCode,
          newPassword: password,
        });
        await onAuthenticated(res.user);
      } else {
        const res = await api.verifyCode({
          email: challenge.email,
          purpose: challenge.purpose,
          code: cleanCode,
        });
        await onAuthenticated(res.user);
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(mapAuthErrorMessage(err.code, err.message));
      } else {
        setError('Не удалось подтвердить код. Попробуйте ещё раз.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleResendCode = async () => {
    if (!challenge || cooldown > 0 || resending) return;
    resetMessages();
    setResending(true);
    try {
      const res = await api.resendCode({
        email: challenge.email,
        purpose: challenge.purpose,
      });
      setCooldown(res.resendAfterSeconds);
      setNotice(res.message);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(mapAuthErrorMessage(err.code, err.message));
      } else {
        setError('Не удалось отправить код повторно.');
      }
    } finally {
      setResending(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 grid lg:grid-cols-12 items-stretch">
      <div className="lg:col-span-6 flex flex-col justify-between p-8 sm:p-12 lg:p-16">
        <div className="flex items-center justify-between gap-4">
          <span className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Мой AI-секретарь
          </span>
          <PWAInstallButton variant="login" />
        </div>

        <div className="max-w-md w-full py-10 lg:py-0">
          <p className="text-sm text-slate-500 dark:text-slate-400 mb-3">
            Second Brain · Вход по email с подтверждением кодом
          </p>
          <h1 className="text-3xl sm:text-4xl font-semibold leading-[1.15] tracking-tight text-slate-900 dark:text-slate-100 mb-3">
            {challenge
              ? challenge.purpose === 'reset_password'
                ? 'Сброс пароля'
                : 'Подтвердите вход'
              : mode === 'register'
                ? 'Создание аккаунта'
                : mode === 'reset'
                  ? 'Восстановление пароля'
                  : 'Вход в систему'}
          </h1>
          <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300 mb-6">
            {challenge
              ? `Мы отправили 6-значный числовой код на адрес ${challenge.email}. Код действителен ${Math.round(
                  challenge.expiresInSeconds / 60,
                )} мин.`
              : 'Доступ разрешён только для адресов электронной почты, добавленных администратором в белый список.'}
          </p>

          {/* Mode Tabs */}
          {!challenge && mode !== 'reset' && (
            <div className="flex items-center gap-6 border-b border-slate-200 dark:border-slate-800 mb-6">
              <button
                type="button"
                onClick={() => switchMode('login')}
                className={`pb-2.5 text-sm font-medium border-b-2 -mb-px transition-colors cursor-pointer ${
                  mode === 'login'
                    ? 'border-slate-900 dark:border-blue-500 text-slate-900 dark:text-slate-100'
                    : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                Вход
              </button>
              <button
                type="button"
                onClick={() => switchMode('register')}
                className={`pb-2.5 text-sm font-medium border-b-2 -mb-px transition-colors cursor-pointer ${
                  mode === 'register'
                    ? 'border-slate-900 dark:border-blue-500 text-slate-900 dark:text-slate-100'
                    : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                Регистрация / пароль
              </button>
            </div>
          )}

          {/* Alerts */}
          <div className="space-y-3 mb-5">
            {activeError && (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/50 px-4 py-3 text-sm text-red-800 dark:text-red-300"
              >
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{activeError}</span>
              </div>
            )}

            {notice && !activeError && (
              <div
                role="status"
                className="flex items-start gap-2.5 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-3 text-sm text-emerald-800 dark:text-emerald-300"
              >
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{notice}</span>
              </div>
            )}

            {smtpMissing && (
              <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/40 px-4 py-3 text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <p className="font-medium">Отправка писем (SMTP) не настроена на сервере.</p>
                  <p className="mt-1">
                    Укажите переменные окружения{' '}
                    <span className="font-mono">{config.missingSmtp.join(', ')}</span> (а также{' '}
                    <span className="font-mono">SMTP_PORT, SMTP_USER, SMTP_PASS</span> при необходимости).
                  </p>
                </div>
              </div>
            )}

            {adminUnset && !smtpMissing && (
              <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/40 px-4 py-3 text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <p className="font-medium">Не задан первоначальный администратор.</p>
                  <p className="mt-1">
                    Укажите <span className="font-mono">INITIAL_ADMIN_EMAIL</span> в серверных переменных окружения и перезапустите приложение.
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Step 2: Numeric Email Code Verification */}
          {challenge ? (
            <form onSubmit={handleVerifySubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="otp-code"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Код из письма (6 цифр)
                </label>
                <div className="relative">
                  <MailCheck
                    className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2"
                    aria-hidden="true"
                  />
                  <input
                    id="otp-code"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    autoFocus
                    maxLength={6}
                    required
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="000000"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 pl-10 pr-4 py-3 text-lg font-mono tracking-[0.35em] text-slate-900 dark:text-slate-100 placeholder:tracking-[0.2em] placeholder:text-slate-300 dark:placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-slate-900/20 dark:focus:ring-blue-500/30"
                  />
                </div>
              </div>

              {challenge.purpose === 'reset_password' && (
                <>
                  <div>
                    <label
                      htmlFor="reset-new-password"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      Новый пароль (минимум 8 символов)
                    </label>
                    <input
                      id="reset-new-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      required
                      minLength={8}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Введите новый пароль"
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-900/20 dark:focus:ring-blue-500/30"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="reset-confirm-password"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      Повторите новый пароль
                    </label>
                    <input
                      id="reset-confirm-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      required
                      minLength={8}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Повторите новый пароль"
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-900/20 dark:focus:ring-blue-500/30"
                    />
                  </div>
                </>
              )}

              <button
                type="submit"
                disabled={busy || code.length !== 6}
                className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-medium text-white bg-slate-900 dark:bg-blue-600 rounded-lg hover:bg-slate-800 dark:hover:bg-blue-500 transition-colors disabled:opacity-55 cursor-pointer min-h-[44px]"
              >
                <span>
                  {busy
                    ? 'Проверка кода…'
                    : challenge.purpose === 'reset_password'
                      ? 'Сохранить пароль и войти'
                      : 'Подтвердить и войти'}
                </span>
                {!busy && <ArrowRight className="w-4 h-4" aria-hidden="true" />}
              </button>

              <div className="flex items-center justify-between gap-3 pt-1 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setChallenge(null);
                    setCode('');
                    resetMessages();
                  }}
                  className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Изменить email</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleResendCode()}
                  disabled={cooldown > 0 || resending}
                  className="font-medium text-slate-900 dark:text-blue-400 hover:underline disabled:opacity-50 disabled:no-underline cursor-pointer"
                >
                  {resending
                    ? 'Отправка…'
                    : cooldown > 0
                      ? `Отправить снова (${cooldown} с)`
                      : 'Отправить код снова'}
                </button>
              </div>
            </form>
          ) : mode === 'login' ? (
            /* Step 1: Login Form */
            <form onSubmit={handleLoginSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="login-email"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Электронная почта
                </label>
                <input
                  id="login-email"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@company.com"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-900/20 dark:focus:ring-blue-500/30"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label
                    htmlFor="login-password"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    Пароль
                  </label>
                  <button
                    type="button"
                    onClick={() => switchMode('reset')}
                    className="text-xs text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
                  >
                    Забыли пароль?
                  </button>
                </div>
                <div className="relative">
                  <input
                    id="login-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Введите пароль"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 pl-3.5 pr-10 py-2.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-900/20 dark:focus:ring-blue-500/30"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Скрыть пароль' : 'Показать пароль'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={busy || Boolean(smtpMissing)}
                className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-medium text-white bg-slate-900 dark:bg-blue-600 rounded-lg hover:bg-slate-800 dark:hover:bg-blue-500 transition-colors disabled:opacity-55 cursor-pointer min-h-[44px]"
              >
                <span>{busy ? 'Отправка кода…' : 'Получить код на почту'}</span>
                {!busy && <ArrowRight className="w-4 h-4" aria-hidden="true" />}
              </button>

              <p className="text-xs text-slate-500 dark:text-slate-400">
                Впервые входите после обновления? Перейдите во вкладку «Регистрация / пароль», чтобы задать пароль и подтвердить почту.
              </p>
            </form>
          ) : mode === 'register' ? (
            /* Step 1: Registration / First-time password setup */
            <form onSubmit={handleRegisterSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="reg-email"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Электронная почта (из белого списка)
                </label>
                <input
                  id="reg-email"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@company.com"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-900/20 dark:focus:ring-blue-500/30"
                />
              </div>

              <div>
                <label
                  htmlFor="reg-name"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Имя (необязательно)
                </label>
                <input
                  id="reg-name"
                  type="text"
                  autoComplete="name"
                  maxLength={150}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Иван Петров"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-900/20 dark:focus:ring-blue-500/30"
                />
              </div>

              <div>
                <label
                  htmlFor="reg-password"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Пароль (минимум 8 символов)
                </label>
                <div className="relative">
                  <input
                    id="reg-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    required
                    minLength={8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Придумайте надёжный пароль"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 pl-3.5 pr-10 py-2.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-900/20 dark:focus:ring-blue-500/30"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Скрыть пароль' : 'Показать пароль'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="reg-confirm-password"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Повторите пароль
                </label>
                <input
                  id="reg-confirm-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  minLength={8}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Повторите пароль"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-900/20 dark:focus:ring-blue-500/30"
                />
              </div>

              <button
                type="submit"
                disabled={busy || Boolean(smtpMissing)}
                className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-medium text-white bg-slate-900 dark:bg-blue-600 rounded-lg hover:bg-slate-800 dark:hover:bg-blue-500 transition-colors disabled:opacity-55 cursor-pointer min-h-[44px]"
              >
                <span>{busy ? 'Отправка кода…' : 'Отправить код подтверждения'}</span>
                {!busy && <ArrowRight className="w-4 h-4" aria-hidden="true" />}
              </button>
            </form>
          ) : (
            /* Step 1: Forgot Password Request */
            <form onSubmit={handleResetRequest} className="space-y-4">
              <div>
                <label
                  htmlFor="reset-email"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Электронная почта
                </label>
                <input
                  id="reset-email"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@company.com"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-900/20 dark:focus:ring-blue-500/30"
                />
              </div>

              <button
                type="submit"
                disabled={busy || Boolean(smtpMissing)}
                className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-medium text-white bg-slate-900 dark:bg-blue-600 rounded-lg hover:bg-slate-800 dark:hover:bg-blue-500 transition-colors disabled:opacity-55 cursor-pointer min-h-[44px]"
              >
                <KeyRound className="w-4 h-4" aria-hidden="true" />
                <span>{busy ? 'Отправка кода…' : 'Отправить код для сброса'}</span>
              </button>

              <button
                type="button"
                onClick={() => switchMode('login')}
                className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Вернуться ко входу</span>
              </button>
            </form>
          )}

          <div className="mt-10 pt-6 border-t border-slate-200 dark:border-slate-800 grid grid-cols-3 gap-4 text-sm">
            <div>
              <p className="font-semibold text-slate-900 dark:text-slate-100">Белый список</p>
              <p className="text-slate-500 dark:text-slate-400 mt-1 text-xs leading-relaxed">
                Вход только для одобренных адресов
              </p>
            </div>
            <div>
              <p className="font-semibold text-slate-900 dark:text-slate-100">Код на почту</p>
              <p className="text-slate-500 dark:text-slate-400 mt-1 text-xs leading-relaxed">
                Подтверждение 6-значным кодом
              </p>
            </div>
            <div>
              <p className="font-semibold text-slate-900 dark:text-slate-100">Сессии</p>
              <p className="text-slate-500 dark:text-slate-400 mt-1 text-xs leading-relaxed">
                Контроль и завершение устройств
              </p>
            </div>
          </div>
        </div>

        <p className="text-xs text-slate-400 dark:text-slate-500">
          Все сессии хранятся на сервере и могут быть завершены в настройках аккаунта.
        </p>
      </div>

      <div className="hidden lg:block lg:col-span-6 relative bg-slate-200 dark:bg-slate-900 overflow-hidden">
        {!imgFailed ? (
          <img
            src="/src/assets/images/secretary_workspace_minimal_1797350834807.jpg"
            alt="Минималистичный рабочий стол с блокнотом и ручкой в утреннем свете"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="w-full h-full object-cover"
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center p-12 bg-gradient-to-br from-slate-100 to-slate-200 dark:from-slate-900 dark:to-slate-950 text-slate-500">
            <BookOpenCheck className="w-12 h-12 mb-4 opacity-50" aria-hidden="true" />
            <p className="text-sm font-medium">Мой AI-секретарь</p>
          </div>
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-slate-950/60 via-slate-950/10 to-transparent flex items-end p-12">
          <div className="max-w-md text-white">
            <p className="text-lg font-medium leading-snug">
              «Есть идея сделать Telegram-бота для контроля остатков. Не забыть в пятницу позвонить поставщику.»
            </p>
            <p className="text-xs text-white/80 mt-3">
              Автоматически разделяется на идею и задачу с точным сроком.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
