// Состояние приложения на устройстве (анкета, настройки, блокировки) и действия над ним.
import {
  TG_PROTOCOL_VERSION,
  pidSchema,
  tgProfileSchema,
  type PublicVenue,
  type TgClientMessage,
  type TgPeer,
  type TgProfile,
  venueIdFromStartParam,
} from '@ryadom/shared';
import * as connection from './connection';
import { deleteLocation } from './api';
import { clearAll, DEFAULT_SETTINGS, loadAll, save, type BlockedPeer, type Settings } from './storage';
import { createStore } from './store';
import { closeScanQr, haptics, scanQr, tgUser } from './telegram';

export interface AppState {
  ready: boolean;
  adult: boolean;
  /** анкета без фото: фото из Telegram подставляется при отправке (настройка showTgPhoto) */
  profile: TgProfile | null;
  settings: Settings;
  blocked: BlockedPeer[];
}

export const app = createStore<AppState>({
  ready: false,
  adult: false,
  profile: null,
  settings: DEFAULT_SETTINGS,
  blocked: [],
});

/** Ссылка на фото Telegram, если её примет сервер. */
export function telegramPhoto(): string | undefined {
  const url = tgUser()?.photo_url;
  if (!url) return undefined;
  return tgProfileSchema.shape.photo.safeParse(url).success ? url : undefined;
}

/** Анкета, как её видят другие. */
export function effectiveProfile(s: AppState = app.get()): TgProfile | null {
  if (!s.profile) return null;
  const { photo: _drop, ...rest } = s.profile;
  const photo = s.settings.showTgPhoto ? telegramPhoto() : undefined;
  return photo ? { ...rest, photo } : rest;
}

export function buildHello(): Extract<TgClientMessage, { t: 'hello' }> | null {
  const s = app.get();
  const profile = effectiveProfile(s);
  if (!profile) return null;
  return {
    t: 'hello',
    v: TG_PROTOCOL_VERSION,
    profile,
    notify: s.settings.notify,
    minutes: s.settings.minutes,
    blocked: s.blocked
      .map((b) => b.pid)
      .filter((pid) => pidSchema.safeParse(pid).success)
      .slice(-300),
  };
}

export async function boot(): Promise<void> {
  const stored = await loadAll();
  app.set({ ...stored, ready: true });
  if (stored.profile && stored.adult) connection.start();
}

export async function confirmAdult(v: boolean): Promise<void> {
  app.set({ adult: v });
  await save.adult(v);
}

export async function saveProfile(p: TgProfile, showTgPhoto: boolean): Promise<void> {
  const { photo: _drop, ...profile } = p;
  const settings = { ...app.get().settings, showTgPhoto };
  app.set({ profile, settings });
  await Promise.all([save.profile(profile), save.settings(settings)]);
  const st = connection.conn.get().status;
  if (st === 'idle') connection.start();
  else connection.send({ t: 'update', profile: effectiveProfile()! });
}

export async function updateSettings(patch: Partial<Settings>): Promise<void> {
  const prev = app.get().settings;
  const settings = { ...prev, ...patch };
  app.set({ settings });
  await save.settings(settings);
  const update: Extract<TgClientMessage, { t: 'update' }> = { t: 'update' };
  if (patch.notify !== undefined && patch.notify !== prev.notify) update.notify = settings.notify;
  if (patch.minutes !== undefined && patch.minutes !== prev.minutes) update.minutes = settings.minutes;
  if (patch.showTgPhoto !== undefined && patch.showTgPhoto !== prev.showTgPhoto) {
    const p = effectiveProfile();
    if (p) update.profile = p;
  }
  if (Object.keys(update).length > 1) connection.send(update);
  if (patch.geoNearby !== undefined && patch.geoNearby !== prev.geoNearby) connection.geoChanged();
}

/** «Искать по геолокации» из подсказки на «Здесь»: включить настройку и переподключиться. */
export function enableGeoSearch(): Promise<void> {
  return updateSettings({ geoNearby: true });
}

/**
 * Id заведения из текста QR-кода «Рядом»: ссылка вида https://t.me/<бот>?startapp=v_<id>
 * (или tg://resolve?…&startapp=v_<id>), на крайний случай — сам start_param.
 */
export function venueIdFromQrText(text: string): string | null {
  const t = text.trim();
  const direct = venueIdFromStartParam(t);
  if (direct) return direct;
  let u: URL;
  try {
    u = new URL(t);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  const telegram = u.protocol === 'tg:' || host === 't.me' || host === 'telegram.me' || host === 'www.t.me';
  return telegram ? venueIdFromStartParam(u.searchParams.get('startapp')) : null;
}

/** Сканер QR Telegram → зона заведения. false — сканера в этом клиенте нет. */
export function scanVenueQr(): boolean {
  let handled = false;
  return scanQr('Наведите камеру на QR-код «Рядом» на столике', (text) => {
    // колбэк приходит на каждый распознанный код — реагируем на первый
    if (handled) return true;
    handled = true;
    closeScanQr();
    const id = venueIdFromQrText(text);
    if (!id) {
      haptics.error();
      toast('Это не QR-код «Рядом»', 'warning');
      return true;
    }
    haptics.success();
    const c = connection.conn.get();
    if (c.status === 'online' && c.zone?.venue?.id === id) {
      toast(`Вы уже здесь: ${c.zone.venue.name}`, 'success');
      return true;
    }
    connection.joinByQr(id);
    toast('📷 QR-код распознан — подключаемся к заведению', 'success', 3500, true);
    return true;
  });
}

export async function blockPeer(pid: string, nickname: string): Promise<void> {
  const blocked = [...app.get().blocked.filter((b) => b.pid !== pid), { pid, nickname }].slice(-300);
  app.set({ blocked });
  connection.blockPeer(pid, true);
  await save.blocked(blocked);
}

export async function unblockPeer(pid: string): Promise<void> {
  const blocked = app.get().blocked.filter((b) => b.pid !== pid);
  app.set({ blocked });
  connection.blockPeer(pid, false);
  await save.blocked(blocked);
}

export type ReportReason = Extract<TgClientMessage, { t: 'report' }>['reason'];

export async function reportPeer(pid: string, nickname: string, reason: ReportReason, note?: string): Promise<boolean> {
  const sent = connection.send({ t: 'report', id: pid, reason, note: note?.trim() ? note.trim().slice(0, 300) : undefined });
  await blockPeer(pid, nickname);
  return sent;
}

/** «Удалить мои данные»: снимаем отметку, убираем с карты, стираем всё на устройстве. */
export async function wipeAll(): Promise<void> {
  connection.send({ t: 'leave' });
  connection.shutdown();
  try {
    await deleteLocation();
  } catch {
    /* локация и так истечёт через 30 минут */
  }
  await clearAll();
  app.set({ profile: null, settings: DEFAULT_SETTINGS, blocked: [], adult: false });
  nav.set({ tab: 'here', routes: [] });
}

// ── Навигация и уведомления в интерфейсе ───────────────────────────────────

export type Tab = 'here' | 'map' | 'me';

export type Route =
  | { kind: 'peer'; id: string; snapshot: TgPeer }
  | { kind: 'venue'; venue: PublicVenue }
  | { kind: 'report'; id: string; nickname: string }
  | { kind: 'venue-report'; venueId: string; name: string }
  | { kind: 'edit' };

export interface Toast {
  id: number;
  text: string;
  tone: 'info' | 'success' | 'warning';
}

export interface NavState {
  tab: Tab;
  routes: Route[];
  toasts: Toast[];
}

export const nav = createStore<NavState>({ tab: 'here', routes: [], toasts: [] });

export const push = (r: Route) => nav.set((s) => ({ routes: [...s.routes, r] }));
export const pop = () => nav.set((s) => ({ routes: s.routes.slice(0, -1) }));
export const popTo = (kind: Route['kind']) =>
  nav.set((s) => {
    const i = s.routes.findIndex((r) => r.kind === kind);
    return { routes: i < 0 ? s.routes : s.routes.slice(0, i) };
  });
export const setTab = (tab: Tab) => nav.set({ tab, routes: [] });

let toastSeq = 0;
export function toast(text: string, tone: Toast['tone'] = 'info', ms = 3500, replace = false): void {
  const id = ++toastSeq;
  nav.set((s) => ({ toasts: [...(replace ? [] : s.toasts.slice(-2)), { id, text, tone }] }));
  setTimeout(() => nav.set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), ms);
}
