import type { MapDO } from './map';
import type { RegistryDO } from './registry';
import type { ZoneDO } from './zone';

export interface Env {
  /** нет в варианте со встроенной статикой (wrangler.embedded.jsonc) */
  ASSETS?: Fetcher;
  ZONE: DurableObjectNamespace<ZoneDO>;
  REGISTRY: DurableObjectNamespace<RegistryDO>;
  MAP: DurableObjectNamespace<MapDO>;
  BOT_USERNAME: string;
  TELEGRAM_API: string;
  MIN_GROUP: string;
  REPORT_THRESHOLD: string;
  BAN_HOURS: string;
  TELEGRAM_BOT_TOKEN: string;
  WEBHOOK_SECRET: string;
  ZONE_SECRET: string;
  /** username владельца сервиса (без @): его Telegram ID закрепится при первом появлении */
  OWNER_USERNAME?: string;
  /** или явный Telegram ID владельца */
  OWNER_TG_ID?: string;
  /** сколько разных жалоб гостей скрывают заведение до повторной проверки */
  VENUE_REPORT_THRESHOLD?: string;
  /** только для локальных тестов: заголовок, из которого брать IP клиента */
  DEV_IP_HEADER?: string;
}

export const registry = (env: Env) => env.REGISTRY.get(env.REGISTRY.idFromName('registry'));
export const mapStore = (env: Env) => env.MAP.get(env.MAP.idFromName('map'));
export const zoneStub = (env: Env, key: string) => env.ZONE.get(env.ZONE.idFromName(key));
