// Точка входа Cloudflare Worker «Рядом» для Telegram.
import {
  eventInputSchema,
  hashSsid,
  isBBoxValid,
  networkInputSchema,
  networkKeyFromIp,
  networkKeyFromUserInput,
  describeNetworkKey,
  tgLocationSchema,
  venueIdFromStartParam,
  venueInputSchema,
  type AuthResponse,
  type BBox,
  type InterestId,
  type TgMapResponse,
  type VenueStats,
  type WhoAmIResponse,
} from '@ryadom/shared';
import { z } from 'zod';
import { handleWebhook, setupBot } from './bot';
import { mapStore, registry, zoneStub, type Env } from './env';
import { HttpError, errorResponse, json, noContent, notFound, parse, readJson, unauthorized } from './http';
import { assignZone, clientIp, displayName, pidFor, verifyInitData } from './identity';
import type { SessionInfo } from './zone';

export { MapDO } from './map';
export { RegistryDO } from './registry';
export { ZoneDO } from './zone';

const NET_TYPES = new Set(['wifi', 'cellular', 'unknown']);
const VENUE_ID_RE = /^[A-Za-z0-9_-]{8,32}$/;

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS ? env.ASSETS.fetch(req) : new Response('Not found', { status: 404 });
    try {
      return await route(req, url, env, ctx);
    } catch (e) {
      return errorResponse(e);
    }
  },
} satisfies ExportedHandler<Env>;

async function route(req: Request, url: URL, env: Env, ctx: ExecutionContext): Promise<Response> {
  const path = url.pathname;
  const method = req.method;
  const origin = url.origin;

  if (path === '/api/health') return json({ ok: true });
  if (path === '/api/tg/config') return json({ botUsername: env.BOT_USERNAME });
  if (path === '/api/whoami') {
    const key = networkKeyFromIp(clientIp(env, req));
    return json({ networkKey: key, addressLabel: key ? describeNetworkKey(key) : null } satisfies WhoAmIResponse);
  }

  // ── Telegram ───────────────────────────────────────────────────────────
  if (path === '/api/tg/ws') return connectZone(req, url, env, origin);
  if (path === '/api/tg/webhook' && method === 'POST') return handleWebhook(env, req, origin);
  if (path === '/api/tg/setup') {
    if (!env.WEBHOOK_SECRET || url.searchParams.get('key') !== env.WEBHOOK_SECRET) throw new HttpError(403, 'forbidden', 'Неверный ключ');
    return setupBot(env, origin);
  }

  // ── Карта ──────────────────────────────────────────────────────────────
  if (path === '/api/tg/map' || path === '/api/tg/map/location') {
    const init = await verifyInitData(env, req.headers.get('x-init-data'));
    if (!init) throw unauthorized('Откройте приложение заново');
    const pid = await pidFor(env, init.user.id);
    const map = mapStore(env);
    if (path === '/api/tg/map/location') {
      if (method === 'PUT') {
        const loc = parse(tgLocationSchema, await readJson(req));
        await map.put(pid, loc.lat, loc.lon, loc.precision, loc.card);
        return noContent();
      }
      if (method === 'DELETE') {
        await map.remove(pid);
        return noContent();
      }
    } else if (method === 'GET') {
      const bbox = parseBBox(url);
      const sharing = await map.isSharing(pid);
      const [people, venues] = await Promise.all([sharing ? map.query(bbox, pid) : [], registry(env).publicVenuesInBBox(bbox)]);
      return json({ people, venues, sharing } satisfies TgMapResponse);
    }
  }

  // ── Публичные заведения ────────────────────────────────────────────────
  if (path === '/api/venues' && method === 'GET') return json({ venues: await registry(env).publicVenuesInBBox(parseBBox(url)) });
  const pub = /^\/api\/venues\/([^/]+)$/.exec(path);
  if (pub && method === 'GET') {
    const v = await registry(env).publicVenue(decodeURIComponent(pub[1]!));
    if (!v) throw notFound();
    return json(v);
  }

  // ── Авторизация владельца (только Telegram) ────────────────────────────
  if (path === '/api/auth/methods') return json({ telegram: true, password: false, botUsername: env.BOT_USERNAME });
  if (path === '/api/auth/telegram' && method === 'POST') {
    const { initData } = parse(z.object({ initData: z.string().max(4096) }), await readJson(req));
    const init = await verifyInitData(env, initData);
    if (!init) throw unauthorized('Откройте кабинет заново через бота');
    const body: AuthResponse = await registry(env).loginTelegram(init.user);
    return json(body);
  }
  if ((path === '/api/auth/login' || path === '/api/auth/register') && method === 'POST') {
    throw new HttpError(400, 'telegram_only', `Вход в кабинет — через Telegram: откройте @${env.BOT_USERNAME} → /cabinet`);
  }
  if (path === '/api/auth/logout' && method === 'POST') {
    const token = bearer(req);
    if (token) await registry(env).logout(token);
    return noContent();
  }
  if (path === '/api/auth/me') return json({ account: await requireAccount(env, req) });

  // ── Кабинет ────────────────────────────────────────────────────────────
  if (path.startsWith('/api/cabinet/')) return cabinet(req, url, env, ctx);

  throw notFound();
}

// ── WebSocket зоны ───────────────────────────────────────────────────────

/** Отказ до входа в зону: апгрейдим и закрываем с кодом — браузер не видит HTTP-статус апгрейда. */
function reject(code: string, closeCode: number, message: string): Response {
  const pair = new WebSocketPair();
  const [client, server] = [pair[0], pair[1]];
  server.accept();
  server.send(JSON.stringify({ t: 'error', code, message }));
  server.close(closeCode, code);
  return new Response(null, { status: 101, webSocket: client });
}

async function connectZone(req: Request, url: URL, env: Env, origin: string): Promise<Response> {
  if (req.headers.get('upgrade')?.toLowerCase() !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
  const init = await verifyInitData(env, url.searchParams.get('initData'));
  if (!init) return reject('unauthorized', 4401, 'Сессия Telegram устарела — откройте приложение заново');
  const reg = registry(env);
  if (await reg.bannedUntil(init.user.id)) return reject('banned', 4403, 'Доступ временно ограничен из-за жалоб');

  const netParam = url.searchParams.get('net') ?? 'unknown';
  const net = (NET_TYPES.has(netParam) ? netParam : 'unknown') as 'wifi' | 'cellular' | 'unknown';
  const qrParam = url.searchParams.get('qr');
  const qr = qrParam && VENUE_ID_RE.test(qrParam) ? qrParam : venueIdFromStartParam(init.startParam);
  const pid = await pidFor(env, init.user.id);
  const assignment = await assignZone(env, req, pid, net, qr);
  if (assignment === 'unknown_venue') return reject('unknown_venue', 4404, 'Заведение из QR-кода не найдено');

  // если человек был отмечен в другой зоне — снимаем ту отметку
  const previous = await reg.presenceZone(init.user.id);
  if (previous && previous !== assignment.key) await zoneStub(env, previous).removeByTg(init.user.id);

  const session: SessionInfo = {
    pid,
    tg: { id: init.user.id, username: init.user.username ?? null, name: displayName(init.user) },
    key: assignment.key,
    zone: assignment.zone,
    origin,
  };
  return zoneStub(env, assignment.key).fetch(
    new Request(url.toString(), { headers: { upgrade: 'websocket', 'x-ry-session': JSON.stringify(session) } }),
  );
}

// ── Кабинет заведения (тот же API, что у Node-сервера) ──────────────────

function bearer(req: Request): string | null {
  const h = req.headers.get('authorization');
  return h?.startsWith('Bearer ') ? h.slice(7).trim() || null : null;
}

async function requireAccount(env: Env, req: Request) {
  const token = bearer(req);
  if (!token) throw unauthorized();
  const account = await registry(env).sessionAccount(token);
  if (!account) throw unauthorized('Сессия истекла, откройте кабинет заново');
  return account;
}

function parseBBox(url: URL): BBox {
  const parts = (url.searchParams.get('bbox') ?? '').split(',').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n)) || !isBBoxValid(parts as BBox)) {
    throw new HttpError(400, 'validation', 'Параметр bbox: minLon,minLat,maxLon,maxLat (не больше 2°×4°)');
  }
  return parts as BBox;
}

async function cabinet(req: Request, url: URL, env: Env, ctx: ExecutionContext): Promise<Response> {
  const account = await requireAccount(env, req);
  const reg = registry(env);
  const method = req.method;
  const parts = url.pathname.replace(/^\/api\/cabinet\//, '').split('/').map(decodeURIComponent);
  const refresh = (venueId: string) => ctx.waitUntil(zoneStub(env, `venue:${venueId}`).refreshVenue());

  if (parts[0] !== 'venues') throw notFound();
  if (parts.length === 1) {
    if (method === 'GET') return json({ venues: await reg.listVenues(account.id) });
    if (method === 'POST') return json(await reg.createVenue(account.id, parse(venueInputSchema, await readJson(req))), 201);
    throw notFound();
  }
  const venue = await reg.ownedVenue(account.id, parts[1]!);
  if (!venue) throw notFound();

  if (parts.length === 2) {
    if (method === 'GET') return json(venue);
    if (method === 'PUT') {
      const input = parse(venueInputSchema, await readJson(req));
      await reg.updateVenue(venue.id, input);
      refresh(venue.id);
      return json({ ...venue, ...input });
    }
    if (method === 'DELETE') {
      await reg.deleteVenue(venue.id);
      refresh(venue.id);
      return noContent();
    }
  }

  const section = parts[2];
  const itemId = parts[3];
  if (section === 'networks') {
    if (!itemId && method === 'GET') return json({ networks: await reg.listNetworks(venue.id) });
    if (!itemId && method === 'POST') {
      const input = parse(networkInputSchema, await readJson(req));
      const key = input.address ? networkKeyFromUserInput(input.address) : networkKeyFromIp(clientIp(env, req));
      if (!key) {
        throw new HttpError(400, 'validation', 'Не удалось распознать адрес сети', [
          { path: 'address', message: 'Укажите IPv4-адрес, IPv6-префикс /64 или частную подсеть /24' },
        ]);
      }
      const net = await reg.createNetwork(venue.id, input.ssid, input.ssid ? hashSsid(input.ssid) : null, key);
      if (net === 'conflict') throw new HttpError(409, 'conflict', 'Эта сеть (адрес + SSID) уже привязана к заведению');
      return json(net, 201);
    }
    if (itemId && method === 'DELETE') {
      if (!(await reg.deleteNetwork(venue.id, itemId))) throw notFound();
      return noContent();
    }
  }
  if (section === 'events') {
    if (!itemId && method === 'GET') return json({ events: await reg.listEvents(venue.id) });
    if (!itemId && method === 'POST') {
      const ev = await reg.createEvent(venue.id, parse(eventInputSchema, await readJson(req)));
      refresh(venue.id);
      return json(ev, 201);
    }
    if (itemId && method === 'PUT') {
      const ev = await reg.updateEvent(venue.id, itemId, parse(eventInputSchema, await readJson(req)));
      if (!ev) throw notFound();
      refresh(venue.id);
      return json(ev);
    }
    if (itemId && method === 'DELETE') {
      if (!(await reg.deleteEvent(venue.id, itemId))) throw notFound();
      refresh(venue.id);
      return noContent();
    }
  }
  if (section === 'stats' && method === 'GET') {
    const min = Number(env.MIN_GROUP || 3);
    const s = await zoneStub(env, `venue:${venue.id}`).stats();
    if (s.online < min) return json({ online: null, interests: null, minGroup: min, updatedAt: Date.now() } satisfies VenueStats);
    const interests: Partial<Record<InterestId, number>> = {};
    for (const [k, v] of Object.entries(s.interests) as [InterestId, number][]) if (v >= min) interests[k] = v;
    return json({ online: s.online, interests, minGroup: min, updatedAt: Date.now() } satisfies VenueStats);
  }
  throw notFound();
}
