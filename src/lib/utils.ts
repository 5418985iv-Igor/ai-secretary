export function getTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysIso(baseIso: string, days: number): string {
  const dt = new Date(`${baseIso}T12:00:00`);
  dt.setDate(dt.getDate() + days);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatDateTimeRu(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(dt);
}

export function formatDateRu(isoDate: string): string {
  const normalized = isoDate.length === 10 ? `${isoDate}T12:00:00` : isoDate;
  const dt = new Date(normalized);
  if (Number.isNaN(dt.getTime())) return isoDate;
  const today = getTodayIso();
  const tomorrow = addDaysIso(today, 1);
  const justDate = isoDate.slice(0, 10);
  if (justDate === today) return 'Сегодня';
  if (justDate === tomorrow) return 'Завтра';
  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'short',
  }).format(dt);
}

export function formatFullDateTodayRu(): string {
  return new Intl.DateTimeFormat('ru-RU', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(new Date());
}

export function getGreetingRu(displayName?: string | null): string {
  const hour = new Date().getHours();
  let prefix = 'Добрый день';
  if (hour >= 5 && hour < 12) prefix = 'Доброе утро';
  else if (hour >= 18 && hour < 23) prefix = 'Добрый вечер';
  else if (hour >= 23 || hour < 5) prefix = 'Доброй ночи';
  const firstName = displayName?.trim().split(/\s+/)[0];
  return firstName ? `${prefix}, ${firstName}` : prefix;
}

export function isTaskActive(status: string): boolean {
  return status === 'new' || status === 'in_progress' || status === 'deferred';
}

export function isTaskOverdue(dueDate: string | null, status: string): boolean {
  if (!dueDate || !isTaskActive(status)) return false;
  return dueDate < getTodayIso();
}

export interface GeoSnapshot {
  latitude: number;
  longitude: number;
  locationLabel: string;
}

export async function requestBrowserGeolocation(timeoutMs = 6000): Promise<GeoSnapshot | null> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    return null;
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        clearTimeout(timer);
        const lat = Number(pos.coords.latitude.toFixed(5));
        const lon = Number(pos.coords.longitude.toFixed(5));
        resolve({
          latitude: lat,
          longitude: lon,
          locationLabel: `${lat.toFixed(4)}, ${lon.toFixed(4)}`,
        });
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
      { enableHighAccuracy: false, timeout: timeoutMs, maximumAge: 180000 },
    );
  });
}

export interface BrowserSpeechRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((ev: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export function getSpeechRecognitionCtor(): (new () => BrowserSpeechRecognition) | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: new () => BrowserSpeechRecognition;
    webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function cn(...classes: (string | false | null | undefined)[]): string {
  return classes.filter(Boolean).join(' ');
}
