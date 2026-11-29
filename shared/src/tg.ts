// Протокол Telegram-версии «Рядом» (Mini App ↔ Cloudflare Worker).
//
// Отличия от нативного приложения:
//  • личность — аккаунт Telegram (подписанный initData), но собеседники видят только
//    псевдоним (pid) — контакт раскрывается при взаимной симпатии;
//  • «отметка»: человек остаётся видимым в зоне выбранное время, даже закрыв Mini App,
//    а бот присылает уведомления («вам помахали», «взаимно!»);
//  • переписка — в обычном Telegram после взаимной симпатии.

import { z } from 'zod';
import type { PublicVenue } from './api';
import type { Precision } from './geo';
import type { InterestId } from './interests';
import { profileSchema, reportReasonSchema, type Avatar } from './schemas';
import { toHex, utf8Encode } from './encoding';

export const TG_PROTOCOL_VERSION = 1;
export const TG_WS_PATH = '/api/tg/ws';

/**
 * Параметры подключения (query string):
 *   initData — подписанные данные Telegram;
 *   net=wifi|cellular|unknown;
 *   qr=<id заведения> — из QR / start_param;
 *   loc=<lat>,<lon> — необязательно, огрублено до GEO_POINT_GRID_M на устройстве (запасной способ при VPN).
 */

export const CHECKIN_OPTIONS = [
  { minutes: 0, label: 'Пока открыто' },
  { minutes: 30, label: '30 минут' },
  { minutes: 60, label: '1 час' },
  { minutes: 120, label: '2 часа' },
  { minutes: 240, label: '4 часа' },
] as const;
export const CHECKIN_MAX_MINUTES = 480;
export const CHECKIN_DEFAULT_MINUTES = 60;

/** Псевдоним человека в зоне: стабилен для пары (бот, пользователь), не раскрывает Telegram ID */
export const pidSchema = z.string().regex(/^[A-Za-z0-9_-]{16}$/);

/** Профиль: как в приложении, но фото — ссылка на аватар Telegram (если человек разрешил) */
export const tgProfileSchema = profileSchema.extend({
  photo: z
    .string()
    .max(512)
    .regex(/^https:\/\/[^\s"'<>]+$/)
    .optional(),
});
export type TgProfile = z.infer<typeof tgProfileSchema>;

const minutesSchema = z.number().int().min(0).max(CHECKIN_MAX_MINUTES);

export const tgClientMessageSchema = z.discriminatedUnion('t', [
  z.object({
    t: z.literal('hello'),
    v: z.literal(TG_PROTOCOL_VERSION),
    profile: tgProfileSchema,
    /** присылать ли уведомления через бота */
    notify: z.boolean(),
    /** сколько минут оставаться видимым после закрытия (0 — только пока открыто) */
    minutes: minutesSchema,
    /** псевдонимы заблокированных (список хранится на устройстве) */
    blocked: z.array(pidSchema).max(300),
  }),
  z.object({
    t: z.literal('update'),
    profile: tgProfileSchema.optional(),
    notify: z.boolean().optional(),
    minutes: minutesSchema.optional(),
  }),
  z.object({ t: z.literal('leave') }),
  z.object({ t: z.literal('like'), to: pidSchema, on: z.boolean() }),
  z.object({ t: z.literal('wave'), to: pidSchema }),
  z.object({ t: z.literal('block'), id: pidSchema, on: z.boolean() }),
  z.object({ t: z.literal('report'), id: pidSchema, reason: reportReasonSchema, note: z.string().max(300).optional() }),
  z.object({ t: z.literal('ping') }),
]);
export type TgClientMessage = z.infer<typeof tgClientMessageSchema>;

/** Как человек попал в зону: по адресу Wi‑Fi сети, по QR заведения или по геолокации */
export type TgVia = 'network' | 'qr' | 'geo';

export interface TgZone {
  /** непрозрачный идентификатор зоны */
  id: string;
  /** geo — «рядом с вами» по геолокации (видны люди в радиусе radiusM) */
  kind: 'network' | 'venue' | 'geo';
  via: TgVia;
  /** тип подключения, который сообщил клиент */
  netType: 'wifi' | 'cellular' | 'unknown';
  venue: PublicVenue | null;
  /** адрес выглядит как VPN или хостинг: по Wi‑Fi сети людей рядом не найти */
  vpnSuspected: boolean;
  /** радиус для зоны по геолокации, м */
  radiusM: number | null;
}

export interface TgPeer {
  id: string;
  profile: TgProfile;
  since: number;
  /** до какого момента отметка; null — пока приложение открыто */
  until: number | null;
  /** приложение открыто прямо сейчас */
  live: boolean;
  via: TgVia;
}

export interface TgContact {
  tgId: number;
  username: string | null;
  name: string;
}

export interface TgMatch {
  peer: string;
  nickname: string;
  avatar: Avatar;
  contact: TgContact;
  at: number;
}

export interface TgMe {
  until: number | null;
  /** кому я поставил «хочу познакомиться» */
  likes: string[];
  matches: TgMatch[];
  notify: boolean;
  minutes: number;
}

export type TgServerMessage =
  | { t: 'welcome'; you: string; zone: TgZone; peers: TgPeer[]; me: TgMe; botUsername: string }
  | { t: 'zone'; zone: TgZone }
  | { t: 'peers'; peers: TgPeer[] }
  | { t: 'peer'; peer: TgPeer }
  | { t: 'peer_left'; id: string }
  | { t: 'me'; me: TgMe }
  | { t: 'wave'; from: string; nickname: string; at: number }
  | { t: 'match'; match: TgMatch }
  | { t: 'left' }
  | { t: 'error'; code: string; message: string }
  | { t: 'pong'; time: number };

// ── Карта (HTTP, заголовок X-Init-Data) ─────────────────────────────────────

export const tgLocationSchema = z.object({
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  precision: z.enum(['area', 'block']),
  /** что показать на карте — берётся из анкеты на устройстве */
  card: tgProfileSchema.pick({ nickname: true, avatar: true, interests: true, status: true }),
});

export interface TgMapPerson {
  id: string;
  nickname: string;
  avatar: Avatar;
  interests: InterestId[];
  status?: string;
  lat: number;
  lon: number;
  precision: Precision;
}

export interface TgMapResponse {
  people: TgMapPerson[];
  venues: PublicVenue[];
  /** я сам показываюсь на карте (без этого людей не видно) */
  sharing: boolean;
}

// ── Проверка initData ───────────────────────────────────────────────────────
// https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app

export interface TgUser {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
  photo_url?: string;
  language_code?: string;
  is_premium?: boolean;
}

export interface TgInitData {
  user: TgUser;
  authDate: number;
  startParam: string | null;
  queryId: string | null;
}

async function hmacSha256(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  // копии на собственном ArrayBuffer — так их принимают типы WebCrypto во всех окружениях
  const k = await crypto.subtle.importKey('raw', new Uint8Array(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, new Uint8Array(data)));
}

function dataCheckString(params: URLSearchParams): string {
  return [...params.entries()]
    .filter(([k]) => k !== 'hash')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}

async function initDataHash(params: URLSearchParams, botToken: string): Promise<string> {
  const secret = await hmacSha256(utf8Encode('WebAppData'), utf8Encode(botToken));
  return toHex(await hmacSha256(secret, utf8Encode(dataCheckString(params))));
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Проверяет подпись initData. null — подделка, просрочено или нет пользователя. */
export async function validateInitData(
  initData: string,
  botToken: string,
  maxAgeSeconds: number,
  nowMs: number = Date.now(),
): Promise<TgInitData | null> {
  if (!initData || initData.length > 4096 || !botToken) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash || !/^[0-9a-f]{64}$/.test(hash)) return null;
  if (!safeEqual(await initDataHash(params, botToken), hash)) return null;
  const authDate = Number(params.get('auth_date'));
  if (!Number.isFinite(authDate) || nowMs / 1000 - authDate > maxAgeSeconds || authDate - nowMs / 1000 > 300) return null;
  let user: TgUser;
  try {
    user = JSON.parse(params.get('user') ?? '') as TgUser;
  } catch {
    return null;
  }
  if (!user || typeof user.id !== 'number' || typeof user.first_name !== 'string') return null;
  return { user, authDate, startParam: params.get('start_param'), queryId: params.get('query_id') };
}

/** Подписать initData тестовым токеном (тесты и локальная разработка). */
export async function signInitData(
  fields: { user: TgUser; auth_date?: number; start_param?: string; query_id?: string },
  botToken: string,
): Promise<string> {
  const params = new URLSearchParams();
  params.set('auth_date', String(fields.auth_date ?? Math.floor(Date.now() / 1000)));
  params.set('user', JSON.stringify(fields.user));
  if (fields.start_param) params.set('start_param', fields.start_param);
  if (fields.query_id) params.set('query_id', fields.query_id);
  params.set('hash', await initDataHash(params, botToken));
  return params.toString();
}

/** Ссылка, по которой гость заведения открывает Mini App (для QR на столике). */
export function venueStartLink(botUsername: string, venueId: string): string {
  return `https://t.me/${botUsername}?startapp=v_${venueId}`;
}

export function venueIdFromStartParam(startParam: string | null | undefined): string | null {
  const m = /^v_([A-Za-z0-9_-]{8,32})$/.exec(startParam ?? '');
  return m ? m[1]! : null;
}
