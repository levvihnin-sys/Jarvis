// Кто пришёл и в какую зону он попадает.
import {
  networkKeyFromIp,
  toBase64Url,
  utf8Encode,
  validateInitData,
  type TgInitData,
  type TgUser,
  type TgVia,
  type TgZone,
} from '@ryadom/shared';
import { registry, type Env } from './env';

/** initData живёт сутки: Mini App открыт долго, но старую подпись не принимаем */
export const INIT_DATA_MAX_AGE = 24 * 3600;

export async function verifyInitData(env: Env, initData: string | null): Promise<TgInitData | null> {
  if (!initData || !env.TELEGRAM_BOT_TOKEN) return null;
  return validateInitData(initData, env.TELEGRAM_BOT_TOKEN, INIT_DATA_MAX_AGE);
}

async function hmac(secret: string, message: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', utf8Encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, utf8Encode(message)));
}

/** Псевдоним человека: стабилен, но по нему нельзя восстановить Telegram ID */
export async function pidFor(env: Env, tgId: number): Promise<string> {
  return toBase64Url(await hmac(env.ZONE_SECRET, `pid|${tgId}`)).slice(0, 16);
}

export async function zonePublicId(env: Env, key: string): Promise<string> {
  return toBase64Url(await hmac(env.ZONE_SECRET, `zone|${key}`)).slice(0, 16);
}

/** IP клиента: на Cloudflare — CF-Connecting-IP (его не подделать). В тестах — заголовок из DEV_IP_HEADER. */
export function clientIp(env: Env, req: Request): string {
  if (env.DEV_IP_HEADER) {
    const v = req.headers.get(env.DEV_IP_HEADER);
    if (v) return v;
  }
  return req.headers.get('cf-connecting-ip') ?? '0.0.0.0';
}

export interface ZoneAssignment {
  key: string;
  zone: Omit<TgZone, 'venue'> & { venueId: string | null };
}

/**
 * Зона:
 *  • QR заведения → зона заведения;
 *  • мобильный интернет → зона из одного себя (CGNAT объединяет случайных людей);
 *  • иначе ключ сети; если сеть привязана к заведению — зона заведения.
 */
export async function assignZone(
  env: Env,
  req: Request,
  pid: string,
  netType: 'wifi' | 'cellular' | 'unknown',
  qrVenueId: string | null,
): Promise<ZoneAssignment | 'unknown_venue'> {
  const reg = registry(env);
  let via: TgVia = 'network';
  let venueId: string | null = null;
  let key: string;
  if (qrVenueId) {
    if (!(await reg.venueExists(qrVenueId))) return 'unknown_venue';
    venueId = qrVenueId;
    via = 'qr';
    key = `venue:${venueId}`;
  } else if (netType === 'cellular') {
    key = `cell:${pid}`;
  } else {
    const ip = clientIp(env, req);
    const networkKey = networkKeyFromIp(ip) ?? `raw:${ip}`;
    venueId = await reg.venueIdForNetwork(networkKey);
    key = venueId ? `venue:${venueId}` : `net:${networkKey}`;
  }
  return {
    key,
    zone: {
      id: await zonePublicId(env, key),
      kind: venueId ? 'venue' : 'network',
      via,
      netType,
      venueId,
    },
  };
}

export const displayName = (u: TgUser) => [u.first_name, u.last_name].filter(Boolean).join(' ').slice(0, 64);
