import { useEffect, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

// Module-level store so beforeinstallprompt is never lost when switching tabs
let sharedDeferredPrompt: BeforeInstallPromptEvent | null = null;
let sharedIsInstalled = false;
let initialized = false;
const listeners = new Set<() => void>();

function notifyListeners() {
  for (const listener of listeners) {
    listener();
  }
}

function detectStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: fullscreen)').matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

function detectIOS(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = window.navigator.userAgent.toLowerCase();
  return /iphone|ipad|ipod/.test(ua);
}

function initListenersOnce() {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;
  sharedIsInstalled = detectStandalone();

  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    sharedDeferredPrompt = e as BeforeInstallPromptEvent;
    notifyListeners();
  });

  window.addEventListener('appinstalled', () => {
    sharedIsInstalled = true;
    sharedDeferredPrompt = null;
    notifyListeners();
  });

  const mq = window.matchMedia('(display-mode: standalone)');
  if (typeof mq.addEventListener === 'function') {
    mq.addEventListener('change', (e) => {
      if (e.matches) {
        sharedIsInstalled = true;
        sharedDeferredPrompt = null;
        notifyListeners();
      }
    });
  }
}

export function usePWAInstall() {
  initListenersOnce();

  const [, forceUpdate] = useState(0);
  const [isIOS] = useState<boolean>(() => detectIOS());

  useEffect(() => {
    const onChange = () => forceUpdate((n) => n + 1);
    listeners.add(onChange);
    // Sync in case standalone state changed before mount
    const currentStandalone = detectStandalone();
    if (currentStandalone && !sharedIsInstalled) {
      sharedIsInstalled = true;
      onChange();
    }
    return () => {
      listeners.delete(onChange);
    };
  }, []);

  const install = async (): Promise<boolean> => {
    if (!sharedDeferredPrompt) return false;
    const promptEvent = sharedDeferredPrompt;
    try {
      await promptEvent.prompt();
      const { outcome } = await promptEvent.userChoice;
      if (outcome === 'accepted') {
        sharedIsInstalled = true;
        sharedDeferredPrompt = null;
        notifyListeners();
        return true;
      }
    } catch {
      // Prompt can fail if dismissed or invoked twice
    }
    sharedDeferredPrompt = null;
    notifyListeners();
    return false;
  };

  return {
    isInstallable: Boolean(sharedDeferredPrompt),
    isInstalled: sharedIsInstalled,
    isIOS,
    install,
  };
}
