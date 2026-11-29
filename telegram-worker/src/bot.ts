// Бот: команды, уведомления и первичная настройка (webhook, команды, кнопка меню).
import type { Env } from './env';
import { registry, zoneStub } from './env';
import { json } from './http';
import { ADMIN_PERMISSIONS, type TgUser } from '@ryadom/shared';
import { accessOf, ensureOwner, envOwnerId, handleModerationCallback, type CallbackQuery } from './moderation';

type InlineButton = { text: string; url?: string; web_app?: { url: string } };

export async function botCall<T = unknown>(env: Env, method: string, body: unknown): Promise<{ ok: boolean; result?: T; description?: string }> {
  try {
    const res = await fetch(`${env.TELEGRAM_API}/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return (await res.json()) as { ok: boolean; result?: T; description?: string };
  } catch (e) {
    console.warn('telegram call failed', method, String(e));
    return { ok: false, description: String(e) };
  }
}

export const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function sendMessage(env: Env, chatId: number, html: string, buttons?: InlineButton[][]) {
  return botCall(env, 'sendMessage', {
    chat_id: chatId,
    text: html,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    ...(buttons ? { reply_markup: { inline_keyboard: buttons } } : {}),
  });
}

export const openAppButton = (appUrl: string, text = 'Открыть «Рядом»'): InlineButton[][] => [[{ text, web_app: { url: appUrl } }]];

// ── Тексты ────────────────────────────────────────────────────────────────

const WELCOME = `👋 <b>Рядом</b> — знакомства с теми, кто прямо сейчас в том же месте: кафе, поезд, спортзал.

• Видно только людям в той же Wi‑Fi сети или тем, кто отсканировал QR заведения.
• Помашите 👋 или нажмите «Хочу познакомиться». Если симпатия взаимная, я пришлю вам контакты друг друга.
• Анкета хранится на вашем телефоне.`;

const HELP = `<b>Как это работает</b>
1. Откройте «Рядом» в кафе, поезде или спортзале — подключившись к их Wi‑Fi или по QR на столике.
2. Отметьтесь на 30 минут – 4 часа: вас увидят, даже если вы закроете приложение.
3. «👋» — я сообщу человеку, что вы помахали. «Хочу познакомиться» — тайно; если взаимно, пришлю обоим контакты.

/leave — снять отметку
/privacy — что мы храним
/cabinet — кабинет заведения`;

const PRIVACY = `<b>Что мы храним</b>
• Анкета — на вашем устройстве. Сервер держит её только пока действует ваша отметка.
• Собеседники видят псевдоним и анкету. Ваш Telegram-контакт они получат, только если симпатия взаимная.
• Сеть определяется по адресу подключения; GPS используется, только если вы сами включите карту, и огрубляется до района.
• Заведения видят только обезличенное число гостей (от 3 человек).`;

// ── Webhook ──────────────────────────────────────────────────────────────

interface Update {
  message?: { chat: { id: number; type: string }; from?: TgUser; text?: string };
  callback_query?: CallbackQuery;
}

export async function handleWebhook(env: Env, req: Request, origin: string): Promise<Response> {
  if (req.headers.get('x-telegram-bot-api-secret-token') !== env.WEBHOOK_SECRET) {
    return json({ error: 'forbidden', message: 'Неверный секрет webhook' }, 403);
  }
  const update = (await req.json().catch(() => null)) as Update | null;
  if (update?.callback_query) {
    await handleModerationCallback(env, origin, update.callback_query);
    return json({ ok: true });
  }
  const msg = update?.message;
  if (!msg || msg.chat.type !== 'private' || !msg.from) return json({ ok: true });
  const text = (msg.text ?? '').trim();
  const [rawCommand, arg] = text.split(/\s+/, 2);
  const command = rawCommand?.split('@')[0]?.toLowerCase() ?? '';
  const chat = msg.chat.id;
  if (msg.from.first_name) await ensureOwner(env, msg.from);

  if (command === '/start' && arg?.startsWith('adm_')) {
    const res = await registry(env).acceptInvite(arg.slice(4), msg.from, envOwnerId(env));
    if (!res.ok) {
      await sendMessage(env, chat, `⚠️ ${escapeHtml(res.reason)}`);
    } else {
      const list = ADMIN_PERMISSIONS.filter((p) => res.permissions.includes(p.id)).map((p) => `• ${p.label}`).join('\n');
      await sendMessage(env, chat, `🛡 Вы назначены администратором «Рядом».\nВаши права:\n${list}`, openAppButton(`${origin}/cabinet/#/admin`, 'Открыть админку'));
      const who = msg.from.username ? `@${escapeHtml(msg.from.username)}` : escapeHtml(msg.from.first_name);
      await sendMessage(env, res.createdBy, `✅ ${who} принял(а) приглашение${res.label ? ` («${escapeHtml(res.label)}»)` : ''}.\nПрава:\n${list}`);
    }
  } else if (command === '/start' && arg !== 'cabinet') {
    await sendMessage(env, chat, WELCOME, openAppButton(origin));
  } else if (command === '/cabinet' || command === '/start') {
    await sendMessage(
      env,
      chat,
      '🏪 <b>Кабинет заведения</b>\nПривяжите Wi‑Fi, добавьте события и распечатайте QR для столиков. Вход — через ваш Telegram.',
      openAppButton(`${origin}/cabinet/`, 'Открыть кабинет'),
    );
  } else if (command === '/leave') {
    const zoneKey = await registry(env).presenceZone(msg.from.id);
    if (zoneKey) await zoneStub(env, zoneKey).removeByTg(msg.from.id);
    await sendMessage(env, chat, zoneKey ? '✅ Отметка снята — вас больше не видно.' : 'Сейчас у вас нет активной отметки.');
  } else if (command === '/privacy') {
    await sendMessage(env, chat, PRIVACY);
  } else if (command === '/whoami') {
    const access = await accessOf(env, msg.from.id);
    const role = access.role === 'owner' ? '\nРоль: 👑 владелец' : access.role === 'admin' ? '\nРоль: 🛡 администратор' : '';
    await sendMessage(env, chat, `Ваш Telegram ID: <code>${msg.from.id}</code>${role}`);
  } else if (command === '/admin') {
    if ((await accessOf(env, msg.from.id)).permissions.length > 0) {
      await sendMessage(env, chat, '🛡 <b>Модерация заведений</b>', openAppButton(`${origin}/cabinet/#/admin`, 'Открыть админку'));
    } else {
      await sendMessage(env, chat, 'Команда доступна только администраторам.');
    }
  } else {
    await sendMessage(env, chat, HELP, openAppButton(origin));
  }
  return json({ ok: true });
}

/** Однократная настройка после деплоя: GET /api/tg/setup?key=<WEBHOOK_SECRET> */
export async function setupBot(env: Env, origin: string): Promise<Response> {
  const results = {
    setWebhook: await botCall(env, 'setWebhook', {
      url: `${origin}/api/tg/webhook`,
      secret_token: env.WEBHOOK_SECRET,
      allowed_updates: ['message', 'callback_query'],
      drop_pending_updates: true,
    }),
    setMyCommands: await botCall(env, 'setMyCommands', {
      commands: [
        { command: 'start', description: 'Открыть «Рядом»' },
        { command: 'leave', description: 'Снять отметку' },
        { command: 'cabinet', description: 'Кабинет заведения' },
        { command: 'help', description: 'Как это работает' },
        { command: 'privacy', description: 'Что мы храним' },
      ],
    }),
    setChatMenuButton: await botCall(env, 'setChatMenuButton', {
      menu_button: { type: 'web_app', text: 'Открыть', web_app: { url: origin } },
    }),
  };
  const ok = Object.values(results).every((r) => r.ok);
  return json({ ok, origin, results }, ok ? 200 : 502);
}
