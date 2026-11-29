// Хранилище на устройстве: Telegram DeviceStorage (Bot API 9.0+), иначе localStorage.
// Анкета, настройки и блокировки живут только здесь — на сервер уходят при подключении.
import { tgProfileSchema, type Precision, type TgProfile, CHECKIN_DEFAULT_MINUTES, CHECKIN_MAX_MINUTES } from '@ryadom/shared';
import { atLeast, type DeviceStorage } from './telegram';

const PREFIX = 'ryadom.';
const KEYS = ['profile', 'settings', 'blocked', 'adult'] as const;
type Key = (typeof KEYS)[number];

interface KV {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

function deviceStorage(): DeviceStorage | null {
  const ds = window.Telegram?.WebApp?.DeviceStorage;
  return ds && atLeast('9.0') ? ds : null;
}

const local: KV = {
  async get(key) {
    try {
      return window.localStorage.getItem(PREFIX + key);
    } catch {
      return null;
    }
  },
  async set(key, value) {
    try {
      window.localStorage.setItem(PREFIX + key, value);
    } catch {
      /* приватный режим / запрет — живём без сохранения */
    }
  },
  async remove(key) {
    try {
      window.localStorage.removeItem(PREFIX + key);
    } catch {
      /* ignore */
    }
  },
};

function device(ds: DeviceStorage): KV {
  return {
    get: (key) =>
      new Promise((resolve) => {
        try {
          ds.getItem(PREFIX + key, (err, value) => (err ? local.get(key).then(resolve) : resolve(value ?? null)));
        } catch {
          void local.get(key).then(resolve);
        }
      }),
    set: (key, value) =>
      new Promise((resolve) => {
        try {
          ds.setItem(PREFIX + key, value, (err) => (err ? local.set(key, value).then(resolve) : resolve()));
        } catch {
          void local.set(key, value).then(resolve);
        }
      }),
    remove: (key) =>
      new Promise((resolve) => {
        try {
          ds.removeItem(PREFIX + key, () => resolve());
        } catch {
          resolve();
        }
      }),
  };
}

function kv(): KV {
  const ds = deviceStorage();
  return ds ? device(ds) : local;
}

async function readJson(key: Key): Promise<unknown> {
  const raw = await kv().get(key);
  if (raw == null || raw === '') return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

async function writeJson(key: Key, value: unknown): Promise<void> {
  await kv().set(key, JSON.stringify(value));
}

// ── Типизированные данные ───────────────────────────────────────────────────

export interface Settings {
  /** сколько минут оставаться видимым после закрытия (0 — пока открыто) */
  minutes: number;
  /** уведомления от бота */
  notify: boolean;
  /** показывать фото из Telegram в анкете */
  showTgPhoto: boolean;
  mapPrecision: Precision;
  /** искать людей рядом по геолокации, если включён VPN или нет Wi‑Fi */
  geoNearby: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  minutes: CHECKIN_DEFAULT_MINUTES,
  notify: true,
  showTgPhoto: false,
  mapPrecision: 'area',
  geoNearby: false,
};

export interface BlockedPeer {
  pid: string;
  nickname: string;
}

export interface Stored {
  profile: TgProfile | null;
  settings: Settings;
  blocked: BlockedPeer[];
  adult: boolean;
}

function parseSettings(v: unknown): Settings {
  const s = (v && typeof v === 'object' ? v : {}) as Partial<Settings>;
  const minutes =
    typeof s.minutes === 'number' && Number.isInteger(s.minutes) && s.minutes >= 0 && s.minutes <= CHECKIN_MAX_MINUTES
      ? s.minutes
      : DEFAULT_SETTINGS.minutes;
  return {
    minutes,
    notify: typeof s.notify === 'boolean' ? s.notify : DEFAULT_SETTINGS.notify,
    showTgPhoto: typeof s.showTgPhoto === 'boolean' ? s.showTgPhoto : DEFAULT_SETTINGS.showTgPhoto,
    mapPrecision: s.mapPrecision === 'block' ? 'block' : 'area',
    geoNearby: typeof s.geoNearby === 'boolean' ? s.geoNearby : DEFAULT_SETTINGS.geoNearby,
  };
}

function parseBlocked(v: unknown): BlockedPeer[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((b): b is BlockedPeer => !!b && typeof b.pid === 'string' && typeof b.nickname === 'string')
    .slice(-300);
}

export async function loadAll(): Promise<Stored> {
  const [profile, settings, blocked, adult] = await Promise.all([
    readJson('profile'),
    readJson('settings'),
    readJson('blocked'),
    readJson('adult'),
  ]);
  const p = tgProfileSchema.safeParse(profile);
  return {
    profile: p.success ? p.data : null,
    settings: parseSettings(settings),
    blocked: parseBlocked(blocked),
    adult: adult === true,
  };
}

export const save = {
  profile: (p: TgProfile) => writeJson('profile', p),
  settings: (s: Settings) => writeJson('settings', s),
  blocked: (b: BlockedPeer[]) => writeJson('blocked', b),
  adult: (v: boolean) => writeJson('adult', v),
};

/** Стирает всё, что приложение хранит на устройстве. */
export async function clearAll(): Promise<void> {
  const store = kv();
  await Promise.all(KEYS.map((k) => store.remove(k)));
  await Promise.all(KEYS.map((k) => local.remove(k)));
}

// ── Сессия (вопрос про Wi‑Fi на iOS задаём раз за сессию) ──────────────────

const memorySession = new Map<string, string>();

export const session = {
  get(key: string): string | null {
    try {
      return window.sessionStorage.getItem(PREFIX + key);
    } catch {
      return memorySession.get(key) ?? null;
    }
  },
  set(key: string, value: string): void {
    try {
      window.sessionStorage.setItem(PREFIX + key, value);
    } catch {
      memorySession.set(key, value);
    }
  },
};
