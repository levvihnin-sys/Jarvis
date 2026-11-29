// Модерация заведений: администраторы получают карточку заявки в боте и подтверждают/отклоняют кнопками.
import {
  REJECT_REASONS,
  venueCategoryLabel,
  type AdminPermission,
  type AdminVenue,
  type TgUser,
  type Venue,
  type VenueStatus,
} from '@ryadom/shared';
import { botCall, escapeHtml, openAppButton, sendMessage } from './bot';
import { registry, zoneStub, type Env } from './env';

/** OWNER_TG_ID — явный владелец (необязательно, иначе по OWNER_USERNAME) */
export function envOwnerId(env: Env): number | undefined {
  const n = Number(env.OWNER_TG_ID);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

export async function accessOf(env: Env, tgId: number | null | undefined) {
  if (tgId == null) return { role: null, permissions: [] as AdminPermission[] };
  return registry(env).access(tgId, envOwnerId(env));
}

export async function can(env: Env, tgId: number | null | undefined, perm: AdminPermission): Promise<boolean> {
  return (await accessOf(env, tgId)).permissions.includes(perm);
}

/** Закрепить владельца при первом появлении человека с OWNER_USERNAME */
export async function ensureOwner(env: Env, user: TgUser): Promise<void> {
  if (!env.OWNER_USERNAME && !env.OWNER_TG_ID) return;
  await registry(env).ensureOwner(user, env.OWNER_USERNAME, envOwnerId(env));
}

/** Город, страна и провайдер запроса по данным Cloudflare — для сверки с адресом заведения */
export function geoOf(req: Request): string | null {
  const cf = (req as Request & { cf?: { city?: string; country?: string; asOrganization?: string } }).cf;
  if (!cf) return null;
  const place = [cf.city, cf.country].filter(Boolean).join(', ');
  const s = [place, cf.asOrganization].filter(Boolean).join(' · ');
  return s || null;
}

type InlineKeyboard = { text: string; callback_data?: string; url?: string; web_app?: { url: string } }[][];

const reviewKeyboard = (origin: string, id: string): InlineKeyboard => [
  [
    { text: '✅ Подтвердить', callback_data: `v:ok:${id}` },
    { text: '❌ Отклонить', callback_data: `v:no:${id}` },
  ],
  [{ text: 'Открыть в админке', web_app: { url: `${origin}/cabinet/#/admin` } }],
];

const rejectKeyboard = (id: string): InlineKeyboard => [
  ...REJECT_REASONS.map((r) => [{ text: r.label, callback_data: `v:nr:${id}:${r.id}` }]),
  [{ text: '← Назад', callback_data: `v:back:${id}` }],
];

function card(v: AdminVenue, title: string): string {
  const lines = [
    `${title}`,
    `<b>${escapeHtml(v.name)}</b> · ${escapeHtml(venueCategoryLabel(v.category))}`,
  ];
  if (v.address || v.lat !== null) {
    const map = v.lat !== null && v.lon !== null ? ` · <a href="https://yandex.ru/maps/?pt=${v.lon},${v.lat}&z=17&l=map">на карте</a>` : '';
    lines.push(`📍 ${escapeHtml(v.address || 'без адреса')}${map}`);
  }
  lines.push(v.inn ? `🧾 ИНН <code>${v.inn}</code> · <a href="https://www.rusprofile.ru/search?query=${v.inn}">проверить</a>` : '🧾 ИНН не указан');
  if (v.phone) lines.push(`📞 ${escapeHtml(v.phone)}`);
  const owner = v.owner.username ? `@${escapeHtml(v.owner.username)}` : `<a href="tg://user?id=${v.owner.tgId}">${escapeHtml(v.owner.name)}</a>`;
  lines.push(`👤 Владелец: ${owner} (id ${v.owner.tgId})`);
  if (v.submittedFrom) lines.push(`🌐 Заявка подана из: ${escapeHtml(v.submittedFrom)}`);
  for (const n of v.networks) lines.push(`📶 Wi‑Fi ${escapeHtml(n.ssid ?? 'любой SSID')} · ${escapeHtml(n.addressLabel)}${n.geo ? ` (${escapeHtml(n.geo)})` : ''}`);
  if (v.reports) lines.push(`⚠️ Жалоб гостей: ${v.reports}`);
  if (v.description) lines.push(`\n${escapeHtml(v.description.slice(0, 300))}`);
  return lines.join('\n');
}

export async function notifyAdmins(env: Env, origin: string, venueId: string, kind: 'new' | 'resubmit' | 'reports'): Promise<void> {
  const perms: AdminPermission[] = kind === 'reports' ? ['venues.review', 'venues.suspend'] : ['venues.review'];
  const ids = await registry(env).recipients(perms, envOwnerId(env));
  if (!ids.length) return;
  const v = await registry(env).adminVenue(venueId);
  if (!v) return;
  const title =
    kind === 'new' ? '🆕 <b>Новое заведение на проверку</b>' : kind === 'resubmit' ? '🔁 <b>Повторная проверка</b>' : '⚠️ <b>Заведение скрыто по жалобам гостей</b>';
  await Promise.all(
    ids.map((chat) =>
      botCall(env, 'sendMessage', {
        chat_id: chat,
        text: card(v, title),
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        reply_markup: { inline_keyboard: reviewKeyboard(origin, v.id) },
      }),
    ),
  );
}

export async function notifyOwner(env: Env, origin: string, ownerTg: number, venue: Venue): Promise<void> {
  const name = escapeHtml(venue.name);
  const status = venue.moderation?.status;
  if (status === 'verified') {
    await sendMessage(env, ownerTg, `✅ Заведение <b>${name}</b> подтверждено. Гости видят его в «Рядом», на карте и по QR.`, openAppButton(`${origin}/cabinet/`, 'Открыть кабинет'));
  } else if (status === 'rejected' || status === 'suspended') {
    const note = venue.moderation?.note ? `: ${escapeHtml(venue.moderation.note)}` : '';
    const what = status === 'rejected' ? 'не прошло проверку' : 'заблокировано модератором';
    await sendMessage(
      env,
      ownerTg,
      `❌ Заведение <b>${name}</b> ${what}${note}.\nИсправьте данные в кабинете и отправьте на проверку снова.`,
      openAppButton(`${origin}/cabinet/`, 'Открыть кабинет'),
    );
  }
}

/** Смена статуса (бот или админка): обновить зону заведения и сообщить владельцу */
export async function applyStatus(
  env: Env,
  origin: string,
  venueId: string,
  status: VenueStatus,
  note: string | null,
  adminTg: number,
): Promise<Venue | null> {
  const res = await registry(env).setStatus(venueId, status, note, adminTg);
  if (!res) return null;
  await zoneStub(env, `venue:${venueId}`).refreshVenue();
  await notifyOwner(env, origin, res.ownerTg, res.venue);
  return res.venue;
}

export interface CallbackQuery {
  id: string;
  from: { id: number; username?: string; first_name?: string };
  data?: string;
  message?: { chat: { id: number }; message_id: number; text?: string };
}

export async function handleModerationCallback(env: Env, origin: string, q: CallbackQuery): Promise<void> {
  const answer = (text: string) => botCall(env, 'answerCallbackQuery', { callback_query_id: q.id, text });
  if (!(await can(env, q.from.id, 'venues.review'))) return void (await answer('Нет права проверять заявки'));
  const [, action, venueId, reasonId] = (q.data ?? '').split(':');
  if (!venueId || !q.message) return void (await answer('Неизвестное действие'));
  const where = { chat_id: q.message.chat.id, message_id: q.message.message_id };
  const who = q.from.username ? `@${q.from.username}` : (q.from.first_name ?? 'модератор');

  if (action === 'no') {
    await botCall(env, 'editMessageReplyMarkup', { ...where, reply_markup: { inline_keyboard: rejectKeyboard(venueId) } });
    return void (await answer('Выберите причину'));
  }
  if (action === 'back') {
    await botCall(env, 'editMessageReplyMarkup', { ...where, reply_markup: { inline_keyboard: reviewKeyboard(origin, venueId) } });
    return void (await answer(''));
  }
  let status: VenueStatus;
  let note: string | null = null;
  if (action === 'ok') status = 'verified';
  else if (action === 'nr') {
    status = 'rejected';
    note = REJECT_REASONS.find((r) => r.id === reasonId)?.label ?? 'Отклонено модератором';
  } else return void (await answer('Неизвестное действие'));

  const venue = await applyStatus(env, origin, venueId, status, note, q.from.id);
  if (!venue) return void (await answer('Заведение не найдено'));
  const verdict = status === 'verified' ? `✅ Подтверждено (${escapeHtml(who)})` : `❌ Отклонено (${escapeHtml(who)}): ${escapeHtml(note ?? '')}`;
  const v = await registry(env).adminVenue(venueId);
  await botCall(env, 'editMessageText', {
    ...where,
    text: `${v ? card(v, '🗂 <b>Заявка рассмотрена</b>') : escapeHtml(venue.name)}\n\n${verdict}`,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
  });
  await answer(status === 'verified' ? 'Подтверждено' : 'Отклонено');
}
