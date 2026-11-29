// Кто пришёл и в какую зону он попадает.
import {
  GEO_POINT_GRID_M,
  GEO_RADIUS_M,
  GEO_VENUE_RADIUS_M,
  GEO_ZONE_CELL_M,
  coarsenMeters,
  networkKeyFromIp,
  toBase64Url,
  utf8Encode,
  validateInitData,
  type LatLon,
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
  /** точка (50 м) — только для зон «рядом по геолокации» */
  point: LatLon | null;
}

/** Провайдеры-хостинги и VPN: с таких адресов «одну Wi‑Fi сеть» не определить */
const VPN_HINTS = [
  'vpn', 'hosting', 'host', 'datacenter', 'data center', 'cloud', 'server', 'colo', 'vps', 'digitalocean', 'hetzner',
  'ovh', 'amazon', 'aws', 'google', 'microsoft', 'azure', 'linode', 'akamai', 'vultr', 'choopa', 'contabo', 'm247',
  'datacamp', 'leaseweb', 'scaleway', 'g-core', 'gcore', 'selectel', 'timeweb', 'aeza', 'hostkey', 'ipxo', 'clouvider',
  'packethub', 'oracle', 'alibaba', 'tencent', 'cloudflare', 'zenlayer', 'worldstream', 'tzulo', 'cdn77', 'datapacket',
];

function asOrganization(env: Env, req: Request): string {
  if (env.DEV_IP_HEADER) {
    const v = req.headers.get('x-test-asorg');
    if (v) return v;
  }
  return (req as Request & { cf?: { asOrganization?: string } }).cf?.asOrganization ?? '';
}

export function vpnSuspected(env: Env, req: Request): boolean {
  const org = asOrganization(env, req).toLowerCase();
  return org !== '' && VPN_HINTS.some((h) => org.includes(h));
}

/**
 * Зона:
 *  1. QR заведения → зона заведения;
 *  2. мобильный интернет или VPN (адрес не говорит о месте):
 *     • есть геолокация → подтверждённое заведение ближе 100 м, иначе зона «рядом» (ячейка 500 м, видно в радиусе 150 м);
 *     • нет геолокации → зона из одного себя (через CGNAT/VPN-сервер выходят тысячи незнакомых людей);
 *  3. иначе ключ Wi‑Fi сети; если сеть привязана к заведению — зона заведения.
 */
export async function assignZone(
  env: Env,
  req: Request,
  pid: string,
  netType: 'wifi' | 'cellular' | 'unknown',
  qrVenueId: string | null,
  loc: LatLon | null,
): Promise<ZoneAssignment | 'unknown_venue'> {
  const reg = registry(env);
  const vpn = vpnSuspected(env, req);
  let via: TgVia = 'network';
  let venueId: string | null = null;
  let kind: TgZone['kind'] = 'network';
  let point: LatLon | null = null;
  let key: string;
  if (qrVenueId) {
    if (!(await reg.venueExists(qrVenueId))) return 'unknown_venue';
    venueId = qrVenueId;
    via = 'qr';
    key = `venue:${venueId}`;
  } else if (netType === 'cellular' || vpn) {
    if (loc) {
      const p = coarsenMeters(loc.lat, loc.lon, GEO_POINT_GRID_M);
      via = 'geo';
      venueId = await reg.nearestVenue(p.lat, p.lon, GEO_VENUE_RADIUS_M);
      if (venueId) {
        key = `venue:${venueId}`;
      } else {
        const cell = coarsenMeters(p.lat, p.lon, GEO_ZONE_CELL_M);
        key = `geo:${cell.lat},${cell.lon}`;
        kind = 'geo';
        point = p;
      }
    } else {
      key = `${vpn ? 'vpn' : 'cell'}:${pid}`;
    }
  } else {
    const ip = clientIp(env, req);
    const networkKey = networkKeyFromIp(ip) ?? `raw:${ip}`;
    venueId = await reg.venueIdForNetwork(networkKey);
    key = venueId ? `venue:${venueId}` : `net:${networkKey}`;
  }
  if (venueId) kind = 'venue';
  return {
    key,
    point,
    zone: {
      id: await zonePublicId(env, key),
      kind,
      via,
      netType,
      venueId,
      vpnSuspected: vpn,
      radiusM: kind === 'geo' ? GEO_RADIUS_M : null,
    },
  };
}

export const displayName = (u: TgUser) => [u.first_name, u.last_name].filter(Boolean).join(' ').slice(0, 64);
