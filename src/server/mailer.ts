import nodemailer, { type Transporter } from 'nodemailer';
import type { VerificationPurpose } from '../shared/types.ts';

function envStr(key: string): string {
  return (process.env[key] || '').trim();
}

export function getSmtpConfig() {
  const host = envStr('SMTP_HOST');
  const portRaw = envStr('SMTP_PORT');
  const port = portRaw ? Number(portRaw) : 465;
  const user = envStr('SMTP_USER');
  const pass = envStr('SMTP_PASS');
  const from = envStr('SMTP_FROM') || user;
  const secureEnv = envStr('SMTP_SECURE').toLowerCase();
  const secure =
    secureEnv === 'true' ? true : secureEnv === 'false' ? false : port === 465;
  const rejectUnauthorized =
    envStr('SMTP_TLS_REJECT_UNAUTHORIZED').toLowerCase() !== 'false';

  const missing: string[] = [];
  if (!host) missing.push('SMTP_HOST');
  if (!from) missing.push('SMTP_FROM');
  if (user && !pass) missing.push('SMTP_PASS');
  if (!user && pass) missing.push('SMTP_USER');

  return {
    configured: missing.length === 0,
    missing,
    host,
    port: Number.isFinite(port) && port > 0 ? port : 465,
    secure,
    user,
    pass,
    from,
    rejectUnauthorized,
  };
}

let cachedTransporter: Transporter | null = null;
let cachedTransporterKey = '';

function getTransporter() {
  const cfg = getSmtpConfig();
  if (!cfg.configured) {
    throw new Error(
      `Отправка писем не настроена на сервере. Укажите переменные: ${cfg.missing.join(', ')}.`,
    );
  }
  const key = JSON.stringify({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    user: cfg.user,
    from: cfg.from,
    rejectUnauthorized: cfg.rejectUnauthorized,
  });
  if (!cachedTransporter || cachedTransporterKey !== key) {
    cachedTransporter = nodemailer.createTransport({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.secure,
      auth: cfg.user ? { user: cfg.user, pass: cfg.pass } : undefined,
      tls: { rejectUnauthorized: cfg.rejectUnauthorized },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
    });
    cachedTransporterKey = key;
  }
  return { transporter: cachedTransporter, from: cfg.from };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildEmailContent(params: {
  purpose: VerificationPurpose;
  code: string;
  ttlMinutes: number;
  deviceLabel?: string | null;
}) {
  const { purpose, code, ttlMinutes, deviceLabel } = params;

  const titles: Record<VerificationPurpose, string> = {
    register: 'Подтверждение регистрации',
    login: 'Код подтверждения входа',
    reset_password: 'Код для сброса пароля',
  };

  const descriptions: Record<VerificationPurpose, string> = {
    register:
      'Чтобы завершить регистрацию и подтвердить ваш адрес электронной почты в «Мой AI-секретарь», введите этот код:',
    login:
      'Вы выполняете вход в аккаунт «Мой AI-секретарь». Для подтверждения личности введите этот код:',
    reset_password:
      'Поступил запрос на сброс пароля для вашего аккаунта «Мой AI-секретарь». Введите этот код, чтобы задать новый пароль:',
  };

  const title = titles[purpose];
  const description = descriptions[purpose];
  const safeDevice = deviceLabel ? escapeHtml(deviceLabel) : null;

  const textLines = [
    title,
    '',
    description,
    '',
    `Код подтверждения: ${code}`,
    '',
    `Код действителен ${ttlMinutes} мин. Никому не сообщайте этот код.`,
  ];
  if (deviceLabel) {
    textLines.push(`Устройство: ${deviceLabel}`);
  }
  textLines.push('', 'Если вы не запрашивали этот код, просто проигнорируйте письмо.');

  const html = `<!doctype html>
<html lang="ru">
  <body style="margin:0;padding:24px;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;">
    <div style="max-width:480px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;padding:32px;">
      <p style="margin:0 0 8px;font-size:13px;font-weight:600;color:#64748b;letter-spacing:0.02em;">Мой AI-секретарь</p>
      <h1 style="margin:0 0 16px;font-size:22px;font-weight:600;color:#0f172a;">${escapeHtml(title)}</h1>
      <p style="margin:0 0 24px;font-size:15px;line-height:1.5;color:#334155;">${escapeHtml(description)}</p>
      <div style="margin:0 0 24px;padding:18px 20px;background:#f1f5f9;border:1px solid #cbd5e1;border-radius:10px;text-align:center;">
        <span style="font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:32px;font-weight:700;letter-spacing:0.28em;color:#0f172a;">${escapeHtml(code)}</span>
      </div>
      <p style="margin:0 0 8px;font-size:13px;line-height:1.5;color:#475569;">Код действителен <strong>${ttlMinutes} мин.</strong> Никому не сообщайте этот код.</p>
      ${safeDevice ? `<p style="margin:0 0 8px;font-size:12px;color:#64748b;">Устройство: ${safeDevice}</p>` : ''}
      <hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0 16px;" />
      <p style="margin:0;font-size:12px;line-height:1.5;color:#94a3b8;">Если вы не запрашивали этот код, просто проигнорируйте письмо — ваш аккаунт останется в безопасности.</p>
    </div>
  </body>
</html>`;

  return {
    subject: `${code} — ${title} (Мой AI-секретарь)`,
    text: textLines.join('\n'),
    html,
  };
}

export async function sendVerificationCodeEmail(params: {
  to: string;
  purpose: VerificationPurpose;
  code: string;
  ttlMinutes: number;
  deviceLabel?: string | null;
}): Promise<void> {
  const { transporter, from } = getTransporter();
  const content = buildEmailContent({
    purpose: params.purpose,
    code: params.code,
    ttlMinutes: params.ttlMinutes,
    deviceLabel: params.deviceLabel,
  });

  await transporter.sendMail({
    from,
    to: params.to,
    subject: content.subject,
    text: content.text,
    html: content.html,
  });
}
