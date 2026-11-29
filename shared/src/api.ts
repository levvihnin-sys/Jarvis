// REST API кабинета заведения и публичных данных карты.
import { z } from 'zod';
import type { InterestId } from './interests';
import { interestSchema } from './schemas';

export const VENUE_CATEGORIES = [
  { id: 'restaurant', label: 'Ресторан', emoji: '🍽️' },
  { id: 'cafe', label: 'Кафе', emoji: '☕' },
  { id: 'bar', label: 'Бар', emoji: '🍸' },
  { id: 'club', label: 'Клуб', emoji: '🎉' },
  { id: 'gym', label: 'Спортзал', emoji: '🏋️' },
  { id: 'train', label: 'Поезд', emoji: '🚆' },
  { id: 'coworking', label: 'Коворкинг', emoji: '💻' },
  { id: 'hotel', label: 'Отель', emoji: '🏨' },
  { id: 'airport', label: 'Аэропорт', emoji: '✈️' },
  { id: 'campus', label: 'Кампус', emoji: '🎓' },
  { id: 'other', label: 'Другое', emoji: '📍' },
] as const;
export type VenueCategory = (typeof VENUE_CATEGORIES)[number]['id'];
export const venueCategorySchema = z.enum(
  VENUE_CATEGORIES.map((c) => c.id) as [VenueCategory, ...VenueCategory[]],
);

export function venueCategoryLabel(id: string): string {
  const c = VENUE_CATEGORIES.find((x) => x.id === id);
  return c ? `${c.emoji} ${c.label}` : id;
}

// ── Авторизация владельца заведения ─────────────────────────────────────────

export const credentialsSchema = z.object({
  email: z.email().max(200),
  password: z.string().min(8, 'Пароль — минимум 8 символов').max(128),
});
export type Credentials = z.infer<typeof credentialsSchema>;

export interface Account {
  id: string;
  email: string;
  /** есть хоть одно право модерации (Telegram-версия) */
  isAdmin?: boolean;
  /** owner — владелец сервиса, admin — администратор с набором прав */
  role?: 'owner' | 'admin' | null;
  permissions?: AdminPermission[];
}

// ── Команда администраторов ─────────────────────────────────────────────────

export const ADMIN_PERMISSIONS = [
  { id: 'venues.review', label: 'Проверять заявки заведений', hint: 'Подтверждать, отклонять, возвращать на проверку' },
  { id: 'venues.suspend', label: 'Блокировать заведения', hint: 'Скрывать и разблокировать подтверждённые заведения' },
  { id: 'users.bans', label: 'Снимать баны пользователей', hint: 'Видеть автоматические баны по жалобам и снимать их' },
] as const;
export type AdminPermission = (typeof ADMIN_PERMISSIONS)[number]['id'];
export const adminPermissionSchema = z.enum(['venues.review', 'venues.suspend', 'users.bans']);

export const ADMIN_ROLE_PRESETS = [
  { id: 'moderator', label: 'Модератор', permissions: ['venues.review'] },
  { id: 'senior', label: 'Старший модератор', permissions: ['venues.review', 'venues.suspend', 'users.bans'] },
] as const satisfies readonly { id: string; label: string; permissions: readonly AdminPermission[] }[];

export const permissionsInputSchema = z.object({
  permissions: z.array(adminPermissionSchema).min(1, 'Выберите хотя бы одно право').max(10),
  /** подпись для себя: «Аня, модератор Москвы» */
  label: z.string().trim().max(60).optional(),
});

export interface AdminMember {
  tgId: number;
  name: string;
  username: string | null;
  label: string | null;
  permissions: AdminPermission[];
  addedAt: number;
}

export interface AdminInvite {
  code: string;
  link: string;
  label: string | null;
  permissions: AdminPermission[];
  expiresAt: number;
}

export interface TeamResponse {
  owner: { tgId: number; name: string; username: string | null } | null;
  admins: AdminMember[];
  invites: AdminInvite[];
}

export interface UserBan {
  tgId: number;
  until: number;
}

export interface AuthResponse {
  token: string;
  account: Account;
}

// ── Заведение ───────────────────────────────────────────────────────────────

// ── Проверка реквизитов ─────────────────────────────────────────────────────

/** Проверка ИНН по контрольным числам (10 цифр — организация, 12 — ИП/физлицо). */
export function isValidInn(inn: string): boolean {
  if (!/^\d{10}$|^\d{12}$/.test(inn)) return false;
  const d = inn.split('').map(Number);
  const check = (coef: number[]) => (coef.reduce((s, c, i) => s + c * d[i]!, 0) % 11) % 10;
  if (d.length === 10) return check([2, 4, 10, 3, 5, 9, 4, 6, 8]) === d[9];
  return check([7, 2, 4, 10, 3, 5, 9, 4, 6, 8]) === d[10] && check([3, 7, 2, 4, 10, 3, 5, 9, 4, 6, 8]) === d[11];
}

export const innSchema = z
  .string()
  .trim()
  .regex(/^\d{10}$|^\d{12}$/, 'ИНН — 10 цифр (организация) или 12 (ИП)')
  .refine(isValidInn, 'ИНН не прошёл проверку контрольной суммы');

export const phoneSchema = z
  .string()
  .trim()
  .regex(/^\+?[0-9][0-9\s\-()]{6,19}$/, 'Телефон в формате +7 999 123-45-67');

export const venueInputSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    category: venueCategorySchema,
    description: z.string().max(1000),
    address: z.string().max(200),
    lat: z.number().min(-90).max(90).nullable(),
    lon: z.number().min(-180).max(180).nullable(),
    published: z.boolean(),
    /** ИНН и телефон заведения — для проверки модератором (обязательны в Telegram-версии) */
    inn: innSchema.nullable().optional(),
    phone: phoneSchema.nullable().optional(),
  })
  .refine((v) => (v.lat === null) === (v.lon === null), {
    message: 'Укажите обе координаты или ни одной',
    path: ['lat'],
  });
export type VenueInput = z.infer<typeof venueInputSchema>;

// ── Модерация ──────────────────────────────────────────────────────────────

export const VENUE_STATUSES = [
  { id: 'pending', label: 'На проверке', hint: 'Гости пока не видят заведение. Обычно проверка занимает до суток.' },
  { id: 'verified', label: 'Подтверждено', hint: 'Заведение видно гостям, на карте и по QR.' },
  { id: 'rejected', label: 'Отклонено', hint: 'Исправьте данные и отправьте на проверку снова.' },
  { id: 'suspended', label: 'Заблокировано', hint: 'Заведение скрыто модератором.' },
] as const;
export type VenueStatus = (typeof VENUE_STATUSES)[number]['id'];
export const venueStatusSchema = z.enum(['pending', 'verified', 'rejected', 'suspended']);

/** Причины отклонения (кнопки в боте и в админке) */
export const REJECT_REASONS = [
  { id: 'inn', label: 'ИНН не соответствует заведению' },
  { id: 'fake', label: 'Похоже на фейк или мошенничество' },
  { id: 'address', label: 'Не удалось подтвердить адрес' },
  { id: 'incomplete', label: 'Недостаточно данных' },
] as const;

export interface VenueModeration {
  status: VenueStatus;
  /** причина отклонения или блокировки */
  note: string | null;
  submittedAt: number | null;
  reviewedAt: number | null;
}

export interface Venue extends VenueInput {
  id: string;
  createdAt: number;
  /** нет у Node-сервера (там заведения публикуются сразу) */
  moderation?: VenueModeration;
}

/** Заявка глазами модератора */
export interface AdminVenue extends Venue {
  moderation: VenueModeration;
  owner: { tgId: number; name: string; username: string | null };
  networks: (VenueNetwork & { geo: string | null })[];
  /** откуда подана заявка (город и провайдер по данным Cloudflare) */
  submittedFrom: string | null;
  reports: number;
}

export const moderationInputSchema = z.object({
  status: venueStatusSchema,
  note: z.string().trim().max(300).nullable(),
});

export const VENUE_REPORT_REASONS = [
  { id: 'fake', label: 'Такого заведения нет / фейк' },
  { id: 'scam', label: 'Мошенничество' },
  { id: 'wrong', label: 'Неверные данные или адрес' },
] as const;
export const venueReportSchema = z.object({
  venueId: z.string().regex(/^[A-Za-z0-9_-]{8,32}$/),
  reason: z.enum(['fake', 'scam', 'wrong']),
});

// ── Wi‑Fi сети заведения ────────────────────────────────────────────────────
// Сеть заведения = публичный адрес (или префикс), через который выходит его Wi‑Fi,
// плюс (необязательно) SSID. Владелец добавляет сеть, находясь в ней: сервер
// подставит адрес автоматически.

export const networkInputSchema = z.object({
  ssid: z.string().trim().min(1).max(32).nullable(),
  /** IP или префикс сети. null — взять адрес, с которого пришёл запрос. */
  address: z.string().trim().max(64).nullable(),
});
export type NetworkInput = z.infer<typeof networkInputSchema>;

export interface VenueNetwork {
  id: string;
  venueId: string;
  ssid: string | null;
  /** Ключ сети (см. networkKeyFromIp) */
  networkKey: string;
  /** Человекочитаемый адрес/префикс */
  addressLabel: string;
  createdAt: number;
}

export interface WhoAmIResponse {
  networkKey: string | null;
  addressLabel: string | null;
}

// ── События ─────────────────────────────────────────────────────────────────

export const EVENT_MAX_DURATION_MS = 14 * 24 * 3600 * 1000;

export const eventInputSchema = z
  .object({
    title: z.string().trim().min(2).max(100),
    description: z.string().max(1000),
    startsAt: z.number().int().positive(),
    endsAt: z.number().int().positive(),
    interests: z.array(interestSchema).max(5),
  })
  .refine((e) => e.endsAt > e.startsAt, { message: 'Окончание позже начала', path: ['endsAt'] })
  .refine((e) => e.endsAt - e.startsAt <= EVENT_MAX_DURATION_MS, {
    message: 'Событие не длиннее 14 дней',
    path: ['endsAt'],
  });
export type EventInput = z.infer<typeof eventInputSchema>;

export interface VenueEvent extends EventInput {
  id: string;
  venueId: string;
}

/** Заведение, как его видят пользователи (в зоне и на карте). */
export interface PublicVenue {
  id: string;
  name: string;
  category: VenueCategory;
  description: string;
  address: string;
  lat: number | null;
  lon: number | null;
  /** Текущие и ближайшие события (до 7 дней вперёд) */
  events: VenueEvent[];
}

export interface PublicVenuesResponse {
  venues: PublicVenue[];
}

/**
 * Живая статистика для кабинета. Числа показываются только если в сети
 * не меньше minGroup человек — чтобы нельзя было вычислить конкретного гостя.
 */
export interface VenueStats {
  online: number | null;
  interests: Partial<Record<InterestId, number>> | null;
  minGroup: number;
  updatedAt: number;
}

export interface ApiError {
  error: string;
  message: string;
  issues?: { path: string; message: string }[];
}
