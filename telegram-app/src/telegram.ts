// Минимальные типы Telegram WebApp (https://core.telegram.org/bots/webapps) и помощники:
// тема → CSS-переменные, вибрация, системная кнопка «Назад».
import { useEffect, useRef } from 'react';

export interface WebAppUser {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
  photo_url?: string;
  language_code?: string;
  is_premium?: boolean;
}

export interface WebAppInitDataUnsafe {
  user?: WebAppUser;
  start_param?: string;
  auth_date?: number;
  hash?: string;
  query_id?: string;
}

export interface ThemeParams {
  bg_color?: string;
  text_color?: string;
  hint_color?: string;
  link_color?: string;
  button_color?: string;
  button_text_color?: string;
  secondary_bg_color?: string;
  header_bg_color?: string;
  accent_text_color?: string;
  section_bg_color?: string;
  section_header_text_color?: string;
  subtitle_text_color?: string;
  destructive_text_color?: string;
  bottom_bar_bg_color?: string;
}

export interface BackButton {
  isVisible: boolean;
  show(): BackButton;
  hide(): BackButton;
  onClick(cb: () => void): BackButton;
  offClick(cb: () => void): BackButton;
}

export interface MainButton {
  text: string;
  isVisible: boolean;
  isActive: boolean;
  setText(text: string): MainButton;
  show(): MainButton;
  hide(): MainButton;
  enable(): MainButton;
  disable(): MainButton;
  showProgress(leaveActive?: boolean): MainButton;
  hideProgress(): MainButton;
  onClick(cb: () => void): MainButton;
  offClick(cb: () => void): MainButton;
}

export interface HapticFeedback {
  impactOccurred(style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft'): HapticFeedback;
  notificationOccurred(type: 'error' | 'success' | 'warning'): HapticFeedback;
  selectionChanged(): HapticFeedback;
}

export interface DeviceStorage {
  setItem(key: string, value: string, cb?: (err: string | null, ok?: boolean) => void): DeviceStorage;
  getItem(key: string, cb: (err: string | null, value?: string | null) => void): DeviceStorage;
  removeItem(key: string, cb?: (err: string | null, ok?: boolean) => void): DeviceStorage;
  clear(cb?: (err: string | null, ok?: boolean) => void): DeviceStorage;
}

export interface LocationData {
  latitude: number;
  longitude: number;
  altitude: number | null;
  course: number | null;
  speed: number | null;
  horizontal_accuracy: number | null;
  vertical_accuracy: number | null;
  course_accuracy: number | null;
  speed_accuracy: number | null;
}

export interface LocationManager {
  isInited: boolean;
  isLocationAvailable: boolean;
  isAccessRequested: boolean;
  isAccessGranted: boolean;
  init(cb?: () => void): LocationManager;
  getLocation(cb: (data: LocationData | null) => void): LocationManager;
  openSettings(): LocationManager;
}

export interface ScanQrPopupParams {
  /** подпись под рамкой сканера (до 64 символов) */
  text?: string;
}

export type WebAppEvent =
  | 'themeChanged'
  | 'viewportChanged'
  | 'activated'
  | 'deactivated'
  | 'backButtonClicked'
  | 'locationManagerUpdated'
  | 'qrTextReceived'
  | 'scanQrPopupClosed';

export interface WebApp {
  initData: string;
  initDataUnsafe: WebAppInitDataUnsafe;
  version: string;
  platform: string;
  colorScheme: 'light' | 'dark';
  themeParams: ThemeParams;
  isExpanded: boolean;
  viewportHeight: number;
  viewportStableHeight: number;
  isVersionAtLeast(version: string): boolean;
  ready(): void;
  expand(): void;
  close(): void;
  setHeaderColor?(color: string): void;
  setBackgroundColor?(color: string): void;
  setBottomBarColor?(color: string): void;
  disableVerticalSwipes?(): void;
  BackButton: BackButton;
  MainButton: MainButton;
  HapticFeedback: HapticFeedback;
  DeviceStorage?: DeviceStorage;
  LocationManager?: LocationManager;
  openTelegramLink(url: string): void;
  openLink(url: string): void;
  showAlert(message: string, cb?: () => void): void;
  showConfirm(message: string, cb?: (ok: boolean) => void): void;
  /** Bot API 6.4+: сканер QR. Колбэк вызывается на каждый распознанный код; true — закрыть сканер. */
  showScanQrPopup?(params: ScanQrPopupParams, cb?: (text: string) => boolean | void): void;
  closeScanQrPopup?(): void;
  onEvent(type: WebAppEvent, cb: () => void): void;
  offEvent(type: WebAppEvent, cb: () => void): void;
}

declare global {
  interface Window {
    Telegram?: { WebApp: WebApp };
    /** демо-режим (src/mock.ts) */
    __ryadomMock?: boolean;
  }
}

export function tg(): WebApp {
  const w = window.Telegram?.WebApp;
  if (!w) throw new Error('Telegram WebApp SDK не загружен');
  return w;
}

export function atLeast(version: string): boolean {
  try {
    return tg().isVersionAtLeast(version);
  } catch {
    return false;
  }
}

export function tgUser(): WebAppUser | null {
  return window.Telegram?.WebApp?.initDataUnsafe?.user ?? null;
}

// ── Тема ────────────────────────────────────────────────────────────────────

const PALETTE = {
  light: {
    bg: '#F4F3F8',
    card: '#FFFFFF',
    text: '#17161C',
    hint: '#6C6A78',
    accent: '#6C4CF1',
    accentText: '#FFFFFF',
    danger: '#D93B4A',
    success: '#17A066',
    link: '#6C4CF1',
  },
  dark: {
    bg: '#0E0D13',
    card: '#1A1922',
    text: '#F3F2F7',
    hint: '#A09DAE',
    accent: '#8467FF',
    accentText: '#FFFFFF',
    danger: '#FF6B78',
    success: '#3CCB8C',
    link: '#B7A6FF',
  },
};

function parseHex(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  let h = m[1]!;
  if (h.length === 3) h = h.replace(/./g, (c) => c + c);
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function withAlpha(hex: string, alpha: number): string {
  const rgb = parseHex(hex);
  return rgb ? `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})` : hex;
}

function luminance(hex: string): number {
  const rgb = parseHex(hex);
  if (!rgb) return 1;
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const valid = (c: string | undefined): string | undefined => (c && parseHex(c) ? c : undefined);

/** Переводит themeParams Telegram в CSS-переменные приложения (с запасной палитрой). */
export function applyTheme(): void {
  const w = window.Telegram?.WebApp;
  const p: ThemeParams = w?.themeParams ?? {};
  const bgGuess = valid(p.bg_color);
  const dark = bgGuess ? luminance(bgGuess) < 0.25 : w?.colorScheme === 'dark';
  const base = dark ? PALETTE.dark : PALETTE.light;

  // Страница — secondary_bg (как в настройках Telegram), карточки — section_bg / bg.
  const card = valid(p.section_bg_color) ?? valid(p.bg_color) ?? base.card;
  let bg = valid(p.secondary_bg_color) ?? (bgGuess ? undefined : base.bg);
  if (!bg) bg = dark ? '#000000' : '#EFEFF4';
  const text = valid(p.text_color) ?? base.text;
  const hint = valid(p.hint_color) ?? valid(p.subtitle_text_color) ?? base.hint;
  const accent = valid(p.button_color) ?? base.accent;
  const accentText = valid(p.button_text_color) ?? base.accentText;
  const accentInk = valid(p.accent_text_color) ?? valid(p.link_color) ?? (dark ? base.link : accent);

  const vars: Record<string, string> = {
    '--bg': bg,
    '--card': card,
    '--text': text,
    '--hint': hint,
    '--accent': accent,
    '--accent-text': accentText,
    '--accent-ink': accentInk,
    '--link': valid(p.link_color) ?? base.link,
    '--danger': valid(p.destructive_text_color) ?? base.danger,
    '--success': base.success,
    '--chip': withAlpha(accent, dark ? 0.24 : 0.11),
    '--soft': withAlpha(accent, dark ? 0.14 : 0.07),
    '--border': withAlpha(text, dark ? 0.12 : 0.09),
    '--backdrop': dark ? 'rgba(0, 0, 0, 0.6)' : 'rgba(18, 16, 30, 0.38)',
    '--shadow': dark ? '0 2px 12px rgba(0,0,0,.45)' : '0 2px 12px rgba(30, 20, 80, .08)',
  };
  const root = document.documentElement;
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
  root.dataset.scheme = dark ? 'dark' : 'light';
  document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', dark ? 'dark' : 'light');

  if (w && atLeast('6.1')) {
    try {
      w.setHeaderColor?.(bg);
      w.setBackgroundColor?.(bg);
      if (atLeast('7.10')) w.setBottomBarColor?.(card);
    } catch {
      /* старые клиенты */
    }
  }
}

// ── Вибрация ───────────────────────────────────────────────────────────────

function haptic(fn: (h: HapticFeedback) => void): void {
  if (!atLeast('6.1')) return;
  try {
    fn(tg().HapticFeedback);
  } catch {
    /* нет вибро — не страшно */
  }
}

export const haptics = {
  tap: () => haptic((h) => h.impactOccurred('light')),
  medium: () => haptic((h) => h.impactOccurred('medium')),
  select: () => haptic((h) => h.selectionChanged()),
  success: () => haptic((h) => h.notificationOccurred('success')),
  warning: () => haptic((h) => h.notificationOccurred('warning')),
  error: () => haptic((h) => h.notificationOccurred('error')),
};

// ── Системные диалоги и ссылки ──────────────────────────────────────────────

export function confirmDialog(message: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (atLeast('6.2')) {
      try {
        tg().showConfirm(message, (ok) => resolve(Boolean(ok)));
        return;
      } catch {
        /* упадём на window.confirm */
      }
    }
    resolve(window.confirm(message));
  });
}

export function alertDialog(message: string): Promise<void> {
  return new Promise((resolve) => {
    if (atLeast('6.2')) {
      try {
        tg().showAlert(message, () => resolve());
        return;
      } catch {
        /* ниже */
      }
    }
    window.alert(message);
    resolve();
  });
}

/** Сканер QR есть в этом клиенте (Bot API 6.4+, телефоны и планшеты). */
export function canScanQr(): boolean {
  const w = window.Telegram?.WebApp;
  if (!w?.showScanQrPopup || !atLeast('6.4')) return false;
  // в Telegram Desktop и веб-версиях камеры-сканера нет
  return !/^(tdesktop|unigram|web|weba|webk|unknown)$/.test(w.platform);
}

/** Открывает сканер QR. false — сканера в клиенте нет. */
export function scanQr(text: string, onText: (text: string) => boolean): boolean {
  if (!canScanQr()) return false;
  try {
    tg().showScanQrPopup!({ text }, onText);
    return true;
  } catch {
    return false;
  }
}

export function closeScanQr(): void {
  try {
    tg().closeScanQrPopup?.();
  } catch {
    /* уже закрыт */
  }
}

export function openTelegramLink(url: string): void {
  try {
    tg().openTelegramLink(url);
  } catch {
    window.open(url, '_blank', 'noopener');
  }
}

// ── Кнопка «Назад» ─────────────────────────────────────────────────────────

/** Показывает системную кнопку «Назад», пока передан обработчик. */
export function useBackButton(onBack: (() => void) | null): void {
  const ref = useRef(onBack);
  ref.current = onBack;
  const active = onBack !== null;
  useEffect(() => {
    if (!active || !atLeast('6.1')) return;
    const bb = tg().BackButton;
    const handler = () => ref.current?.();
    bb.onClick(handler);
    bb.show();
    return () => {
      bb.offClick(handler);
      bb.hide();
    };
  }, [active]);
}

/** BackButton есть в клиенте — тогда свою кнопку «Назад» в интерфейсе не рисуем. */
export function hasNativeBack(): boolean {
  return atLeast('6.1') && !window.__ryadomMock;
}

export function isMock(): boolean {
  return Boolean(window.__ryadomMock);
}

/** Подготовка Mini App: ready, expand, тема, отключение свайпа вниз (мешает карте). */
export function initTelegram(): void {
  const w = window.Telegram?.WebApp;
  applyTheme();
  if (!w) return;
  try {
    w.ready();
    w.expand();
    if (atLeast('7.7')) w.disableVerticalSwipes?.();
    w.onEvent('themeChanged', applyTheme);
  } catch {
    /* вне Telegram */
  }
}
