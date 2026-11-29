// Демо-режим: открыто в обычном браузере (пустой initData) или с ?mock=1.
// Подменяет Telegram WebApp, WebSocket-сервер зоны и HTTP API карты — без Worker'а.
//
// Параметры адресной строки:
//   ?mock=1             принудительно включить демо
//   &platform=ios       платформа (по умолчанию android) — на iOS без QR спросим про Wi‑Fi
//   &qr=1               открыть «по QR» заведения (qr=bad — неизвестное заведение → 4404)
//   &net=cellular       мобильный интернет; &zone=network — сеть без заведения
//   &empty=1            в зоне никого
//   &theme=dark|light   цветовая схема (по умолчанию — как в системе)
//   &tgtheme=1          подставить themeParams как в Telegram (иначе запасная палитра)
//   &deny=4401|4403|4409  сервер отказывает с этим кодом
//   &geo=denied         нет доступа к геопозиции
//   &vpn=1              сервер «видит» VPN: без геолокации человек один, с loc — зона «рядом с вами»
//   &geo=1              начать с включённой настройкой «Искать людей рядом по геолокации»
//   &geovenue=1         по геолокации нашлось заведение (зона заведения, via: 'geo')
//   &qrscan=bad         сканер QR «видит» чужой код (иначе — ссылку на «Зерно»)
import {
  GEO_RADIUS_M,
  coarsenLocation,
  tgClientMessageSchema,
  tgLocationSchema,
  venueReportSchema,
  type PublicVenue,
  type TgClientMessage,
  type TgMapPerson,
  type TgMatch,
  type TgMe,
  type TgPeer,
  type TgServerMessage,
  type TgZone,
} from '@ryadom/shared';
import type { SocketLike } from './connection';
import type { DeviceStorage, LocationManager, ThemeParams, WebApp } from './telegram';

const params = new URLSearchParams(window.location.search);

export function shouldMock(): boolean {
  return params.get('mock') === '1' || !window.Telegram?.WebApp?.initData;
}

// ── Данные ─────────────────────────────────────────────────────────────────

const MIN = 60_000;
const now = Date.now();
const at = (h: number, m = 0) => {
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d.getTime();
};

const VENUE: PublicVenue = {
  id: 'zerno-cafe-01',
  name: 'Кофейня «Зерно»',
  category: 'cafe',
  description:
    'Спешелти-кофе, домашняя выпечка и большой общий стол. По вторникам — настолки, по четвергам — разговорный английский. Wi‑Fi: Zerno_Guest.',
  address: 'Москва, ул. Маросейка, 6',
  lat: 55.75735,
  lon: 37.63455,
  events: [
    {
      id: 'ev-boardgames',
      venueId: 'zerno-cafe-01',
      title: 'Вечер настолок',
      description: 'Каркассон, Кодовые имена и Диксит. Приходите одни — найдём компанию за столом.',
      startsAt: now - 40 * MIN,
      endsAt: now + 2 * 60 * MIN,
      interests: ['play', 'chat'],
    },
    {
      id: 'ev-english',
      venueId: 'zerno-cafe-01',
      title: 'Разговорный английский',
      description: 'Свободная беседа с носителем, уровень от B1. Первый капучино за счёт заведения.',
      startsAt: Math.max(now + 3 * 60 * MIN, at(19, 30)),
      endsAt: Math.max(now + 4.5 * 60 * MIN, at(21)),
      interests: ['language', 'networking'],
    },
  ],
};

const OTHER_VENUES: PublicVenue[] = [
  {
    id: 'polka-bar-0001',
    name: 'Бар «Полка»',
    category: 'bar',
    description: 'Книжный бар: коктейли и тихая музыка.',
    address: 'Москва, Лубянский пр., 11',
    lat: 55.75605,
    lon: 37.63195,
    events: [
      {
        id: 'ev-quiz',
        venueId: 'polka-bar-0001',
        title: 'Квиз «Что? Где? Полка!»',
        description: 'Команды до 6 человек, можно собраться на месте.',
        startsAt: at(20),
        endsAt: at(22, 30),
        interests: ['play', 'chat'],
      },
    ],
  },
  {
    id: 'tochka-cowork1',
    name: 'Коворкинг «Точка»',
    category: 'coworking',
    description: 'Открытое пространство и переговорки.',
    address: 'Москва, Покровка, 3',
    lat: 55.75915,
    lon: 37.6392,
    events: [],
  },
  {
    id: 'puls-gym-00001',
    name: 'Спортзал «Пульс»',
    category: 'gym',
    description: 'Зал, групповые тренировки, сауна.',
    address: 'Москва, Старосадский пер., 8',
    lat: 55.7552,
    lon: 37.6398,
    events: [],
  },
];

const ME_PID = 'mockMe0000000000';
const MAX = 'pMax00000000000a';
const LENA = 'pLena0000000000b';
const ARTEM = 'pArtem000000000c';

const PEERS: TgPeer[] = [
  {
    id: MAX,
    profile: {
      nickname: 'Макс',
      age: 29,
      gender: 'm',
      status: 'У окна, ноутбук с наклейками',
      bio: 'Продуктовый дизайнер. Ищу, с кем обсудить кофе и стартапы. Бегаю по выходным.',
      avatar: { emoji: '🦊', color: '#FF9F1C' },
      interests: ['coffee', 'networking', 'chat'],
      tags: ['дизайн', 'бег'],
    },
    since: now - 25 * MIN,
    until: null,
    live: true,
    via: 'network',
  },
  {
    id: LENA,
    profile: {
      nickname: 'Лена',
      age: 26,
      gender: 'f',
      status: 'Столик 4, с книгой',
      bio: 'Учу испанский, люблю долгие прогулки и хорошие книги.',
      avatar: { emoji: '🌸', color: '#FF5C7A' },
      interests: ['chat', 'language', 'walk'],
      tags: ['книги', 'испанский'],
    },
    since: now - 50 * MIN,
    until: now + 52 * MIN,
    live: false,
    via: 'qr',
  },
  {
    id: ARTEM,
    profile: {
      nickname: 'Артём',
      age: 31,
      gender: 'm',
      status: 'Большой стол, играем в «Каркассон»',
      avatar: { emoji: '🐻', color: '#1E88E5' },
      interests: ['play', 'eat'],
      tags: ['настолки'],
    },
    since: now - 10 * MIN,
    until: now + 110 * MIN,
    live: true,
    via: 'network',
  },
];

/** люди «рядом с вами» по геолокации (VPN / мобильная сеть) */
const GEO_PEERS: TgPeer[] = [
  { ...PEERS[0]!, via: 'geo', profile: { ...PEERS[0]!.profile, status: 'Летняя веранда, синяя куртка' } },
  { ...PEERS[1]!, via: 'geo', profile: { ...PEERS[1]!.profile, status: 'На лавочке у входа, с книгой' } },
];

const CONTACTS: Record<string, TgMatch['contact']> = {
  [MAX]: { tgId: 100200300, username: 'max_designs', name: 'Максим' },
};

function mapPeople(): TgMapPerson[] {
  const base = [
    { id: LENA, nickname: 'Лена', avatar: { emoji: '🌸', color: '#FF5C7A' }, interests: ['chat', 'language'], status: 'Столик 4, с книгой', lat: 55.7574, lon: 37.6346, precision: 'block' },
    { id: 'pNika00000000001', nickname: 'Ника', avatar: { emoji: '🐱', color: '#8E24AA' }, interests: ['walk', 'coffee'], lat: 55.7612, lon: 37.6301, precision: 'area' },
    { id: 'pOleg00000000002', nickname: 'Олег', avatar: { emoji: '🚲', color: '#17A066' }, interests: ['sport'], status: 'Ищу партнёра по сквошу', lat: 55.7551, lon: 37.6392, precision: 'block' },
    { id: 'pSonya0000000003', nickname: 'Соня', avatar: { emoji: '🎧', color: '#00ACC1' }, interests: ['chat', 'eat'], lat: 55.7536, lon: 37.6273, precision: 'block' },
  ] as const;
  return base.map((p) => {
    const c = coarsenLocation(p.lat, p.lon, p.precision);
    return { ...p, interests: [...p.interests], ...c };
  });
}

// ── Сервер зоны ────────────────────────────────────────────────────────────

const server = {
  likes: new Set<string>(),
  matches: [] as TgMatch[],
  blocked: new Set<string>(),
  notify: true,
  minutes: 60,
  until: null as number | null,
};

function meMsg(): TgMe {
  return {
    until: server.until,
    likes: [...server.likes],
    matches: server.matches,
    notify: server.notify,
    minutes: server.minutes,
  };
}

class FakeSocket implements SocketLike {
  readyState = 0;
  onopen: SocketLike['onopen'] = null;
  onmessage: SocketLike['onmessage'] = null;
  onclose: SocketLike['onclose'] = null;
  onerror: SocketLike['onerror'] = null;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private net: string;
  private qr: string | null;
  private loc: string | null;
  /** сервер отказал — как настоящий Worker, ничего кроме error не шлём */
  private rejecting = false;

  constructor(url: string) {
    const u = new URL(url);
    this.net = u.searchParams.get('net') ?? 'unknown';
    this.qr = u.searchParams.get('qr');
    const loc = u.searchParams.get('loc');
    // как Worker: «lat,lon», не больше 6 знаков после точки (огрубление — на устройстве)
    this.loc = loc && /^-?\d{1,2}(\.\d{1,6})?,-?\d{1,3}(\.\d{1,6})?$/.test(loc) ? loc : null;
    if (loc && !this.loc) console.error('[mock] некорректный loc', loc);
    console.info('[mock] WebSocket', u.pathname, { net: this.net, qr: this.qr, loc: this.loc });
    const deny = Number(params.get('deny'));
    this.rejecting = deny === 4401 || deny === 4403 || deny === 4409 || (!!this.qr && this.qr !== VENUE.id);
    this.later(350, () => {
      this.readyState = 1;
      this.onopen?.({});
      if (deny === 4401 || deny === 4403 || deny === 4409) {
        const text: Record<number, string> = {
          4401: 'initData просрочен',
          4403: 'Временный бан',
          4409: 'Открыто в другом месте',
        };
        this.push({ t: 'error', code: String(deny), message: text[deny]! });
        this.later(50, () => this.close(deny));
      } else if (this.qr && this.qr !== VENUE.id) {
        this.push({ t: 'error', code: 'unknown_venue', message: 'Заведение не найдено' });
        this.later(50, () => this.close(4404));
      }
    });
  }

  private later(ms: number, fn: () => void): void {
    const t = setTimeout(() => {
      this.timers.delete(t);
      fn();
    }, ms);
    this.timers.add(t);
  }

  private push(msg: TgServerMessage): void {
    if (this.readyState !== 1) return;
    this.later(0, () => this.onmessage?.({ data: JSON.stringify(msg) }));
  }

  private zone(): TgZone {
    const vpn = params.get('vpn') === '1';
    const cellular = this.net === 'cellular' || params.get('net') === 'cellular';
    const base = { netType: cellular ? 'cellular' : this.netType(), vpnSuspected: vpn, radiusM: null } as const;
    if (this.qr === VENUE.id) return { ...base, id: 'z-venue', kind: 'venue', via: 'qr', venue: VENUE };
    // как Worker: геолокацию учитываем только при VPN или в мобильной сети
    if (vpn || cellular) {
      if (this.loc && params.get('geovenue') === '1') return { ...base, id: 'z-venue', kind: 'venue', via: 'geo', venue: VENUE };
      if (this.loc) return { ...base, id: 'z-geo', kind: 'geo', via: 'geo', venue: null, radiusM: GEO_RADIUS_M };
      return { ...base, id: vpn ? 'z-vpn' : 'z-solo', kind: 'network', via: 'network', venue: null };
    }
    if (params.get('zone') === 'network') return { ...base, id: 'z-net', kind: 'network', via: 'network', venue: null };
    return { ...base, id: 'z-venue', kind: 'venue', via: 'network', venue: VENUE };
  }

  private netType(): TgZone['netType'] {
    return this.net === 'wifi' || this.net === 'cellular' ? this.net : 'unknown';
  }

  /** все люди зоны (без учёта блокировок) */
  private everyone(zone: TgZone): TgPeer[] {
    if (zone.kind === 'network' && (zone.vpnSuspected || zone.netType === 'cellular')) return [];
    if (params.get('empty') === '1') return [];
    return zone.kind === 'geo' ? GEO_PEERS : PEERS;
  }

  private peers(zone: TgZone): TgPeer[] {
    return this.everyone(zone).filter((p) => !server.blocked.has(p.id));
  }

  private find(id: string): TgPeer | undefined {
    return this.everyone(this.zone()).find((p) => p.id === id);
  }

  send(data: string): void {
    if (this.rejecting) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      parsed = null;
    }
    const r = tgClientMessageSchema.safeParse(parsed);
    if (!r.success) {
      console.error('[mock] некорректное сообщение', parsed, r.error.issues);
      this.push({ t: 'error', code: 'bad_request', message: 'Некорректное сообщение' });
      return;
    }
    this.handle(r.data);
  }

  private handle(msg: TgClientMessage): void {
    if (msg.t !== 'ping') console.info('[mock] ←', msg);
    switch (msg.t) {
      case 'hello': {
        server.notify = msg.notify;
        server.minutes = msg.minutes;
        server.until = msg.minutes ? Date.now() + msg.minutes * MIN : null;
        server.blocked = new Set(msg.blocked);
        const zone = this.zone();
        this.push({ t: 'welcome', you: ME_PID, zone, peers: this.peers(zone), me: meMsg(), botUsername: 'RyadomNow_bot' });
        break;
      }
      case 'update':
        if (msg.notify !== undefined) server.notify = msg.notify;
        if (msg.minutes !== undefined) {
          server.minutes = msg.minutes;
          server.until = msg.minutes ? Date.now() + msg.minutes * MIN : null;
        }
        this.push({ t: 'me', me: meMsg() });
        break;
      case 'leave':
        server.until = null;
        this.push({ t: 'left' });
        this.later(150, () => this.close(1000));
        break;
      case 'like': {
        if (msg.on) server.likes.add(msg.to);
        else server.likes.delete(msg.to);
        this.push({ t: 'me', me: meMsg() });
        const peer = this.find(msg.to);
        const contact = CONTACTS[msg.to];
        if (msg.on && peer && contact && !server.matches.some((m) => m.peer === msg.to)) {
          this.later(1000, () => {
            const match: TgMatch = {
              peer: peer.id,
              nickname: peer.profile.nickname,
              avatar: peer.profile.avatar,
              contact,
              at: Date.now(),
            };
            server.matches = [...server.matches, match];
            this.push({ t: 'match', match });
            this.push({ t: 'me', me: meMsg() });
          });
        }
        break;
      }
      case 'wave': {
        const peer = this.find(msg.to);
        if (peer) {
          this.later(1600, () => this.push({ t: 'wave', from: peer.id, nickname: peer.profile.nickname, at: Date.now() }));
        }
        break;
      }
      case 'block':
        if (msg.on) {
          server.blocked.add(msg.id);
          this.push({ t: 'peer_left', id: msg.id });
        } else {
          server.blocked.delete(msg.id);
          const peer = this.find(msg.id);
          if (peer) this.push({ t: 'peer', peer });
        }
        break;
      case 'report':
        console.info('[mock] жалоба принята', msg);
        break;
      case 'ping':
        this.push({ t: 'pong', time: Date.now() });
        break;
    }
  }

  close(code = 1000, reason = ''): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    setTimeout(() => this.onclose?.({ code, reason }), 0);
  }
}

// ── HTTP API ───────────────────────────────────────────────────────────────

const mapState = { sharing: false, me: null as null | { lat: number; lon: number } };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

async function fakeFetch(input: string, init?: RequestInit): Promise<Response> {
  await new Promise((r) => setTimeout(r, 200));
  const u = new URL(input, window.location.href);
  const method = (init?.method ?? 'GET').toUpperCase();
  if (u.pathname === '/api/tg/map' && method === 'GET') {
    const bbox = (u.searchParams.get('bbox') ?? '').split(',').map(Number);
    const [minLon = -180, minLat = -90, maxLon = 180, maxLat = 90] = bbox;
    const inBox = (lat: number | null, lon: number | null) =>
      lat !== null && lon !== null && lat >= minLat && lat <= maxLat && lon >= minLon && lon <= maxLon;
    const venues = [VENUE, ...OTHER_VENUES].filter((v) => inBox(v.lat, v.lon));
    const people = mapState.sharing ? mapPeople().filter((p) => inBox(p.lat, p.lon)) : [];
    return json({ people, venues, sharing: mapState.sharing });
  }
  if (u.pathname === '/api/tg/map/location' && method === 'PUT') {
    const r = tgLocationSchema.safeParse(JSON.parse(String(init?.body ?? 'null')));
    if (!r.success) {
      console.error('[mock] некорректная локация', r.error.issues);
      return json({ error: 'bad_request', message: 'Некорректные координаты' }, 400);
    }
    mapState.sharing = true;
    mapState.me = { lat: r.data.lat, lon: r.data.lon };
    console.info('[mock] PUT location', r.data);
    return new Response(null, { status: 204 });
  }
  if (u.pathname === '/api/tg/map/location' && method === 'DELETE') {
    mapState.sharing = false;
    mapState.me = null;
    return new Response(null, { status: 204 });
  }
  const venue = /^\/api\/venues\/([^/]+)$/.exec(u.pathname);
  if (venue && method === 'GET') {
    const v = [VENUE, ...OTHER_VENUES].find((x) => x.id === decodeURIComponent(venue[1]!));
    return v ? json(v) : json({ error: 'not_found', message: 'Заведение не найдено' }, 404);
  }
  if (u.pathname === '/api/tg/venue-report' && method === 'POST') {
    const r = venueReportSchema.safeParse(JSON.parse(String(init?.body ?? 'null')));
    if (!r.success) {
      console.error('[mock] некорректная жалоба на заведение', r.error.issues);
      return json({ error: 'validation', message: 'Некорректная жалоба' }, 400);
    }
    if (![VENUE, ...OTHER_VENUES].some((v) => v.id === r.data.venueId)) {
      return json({ error: 'not_found', message: 'Заведение не найдено' }, 404);
    }
    console.info('[mock] POST venue-report', r.data);
    return new Response(null, { status: 204 });
  }
  if (u.pathname === '/api/tg/config') return json({ botUsername: 'RyadomNow_bot' });
  return json({ error: 'not_found', message: 'Нет такого метода' }, 404);
}

// ── Telegram WebApp ────────────────────────────────────────────────────────

const TG_LIGHT: ThemeParams = {
  bg_color: '#ffffff',
  secondary_bg_color: '#f0f0f0',
  section_bg_color: '#ffffff',
  text_color: '#000000',
  hint_color: '#999999',
  subtitle_text_color: '#999999',
  link_color: '#2481cc',
  button_color: '#2481cc',
  button_text_color: '#ffffff',
  accent_text_color: '#2481cc',
  destructive_text_color: '#cc2929',
};

const TG_DARK: ThemeParams = {
  bg_color: '#212d3b',
  secondary_bg_color: '#151e27',
  section_bg_color: '#1d2733',
  text_color: '#ffffff',
  hint_color: '#7d8b99',
  subtitle_text_color: '#7e8b98',
  link_color: '#5eabe1',
  button_color: '#5288c1',
  button_text_color: '#ffffff',
  accent_text_color: '#64b5ef',
  destructive_text_color: '#ee686f',
};

function versionAtLeast(have: string, want: string): boolean {
  const a = have.split('.').map(Number);
  const b = want.split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return true;
}

function memoryStorage(): DeviceStorage {
  const m = new Map<string, string>();
  // ?geo=1 — как будто настройку «по геолокации» уже включили
  if (params.get('geo') === '1') m.set('ryadom.settings', JSON.stringify({ geoNearby: true }));
  const ds: DeviceStorage = {
    setItem(k, v, cb) {
      m.set(k, v);
      setTimeout(() => cb?.(null, true), 0);
      return ds;
    },
    getItem(k, cb) {
      setTimeout(() => cb(null, m.get(k) ?? null), 0);
      return ds;
    },
    removeItem(k, cb) {
      m.delete(k);
      setTimeout(() => cb?.(null, true), 0);
      return ds;
    },
    clear(cb) {
      m.clear();
      setTimeout(() => cb?.(null, true), 0);
      return ds;
    },
  };
  return ds;
}

function fakeLocationManager(): LocationManager {
  const denied = params.get('geo') === 'denied';
  const lm: LocationManager = {
    isInited: false,
    isLocationAvailable: false,
    isAccessRequested: false,
    isAccessGranted: false,
    init(cb) {
      setTimeout(() => {
        lm.isInited = true;
        lm.isLocationAvailable = true;
        cb?.();
      }, 100);
      return lm;
    },
    getLocation(cb) {
      setTimeout(() => {
        lm.isAccessRequested = true;
        lm.isAccessGranted = !denied;
        cb(
          denied
            ? null
            : {
                latitude: 55.75741,
                longitude: 37.63478,
                altitude: null,
                course: null,
                speed: null,
                horizontal_accuracy: 30,
                vertical_accuracy: null,
                course_accuracy: null,
                speed_accuracy: null,
              },
        );
      }, 300);
      return lm;
    },
    openSettings() {
      window.alert('Здесь Telegram открыл бы настройки доступа к геопозиции.');
      return lm;
    },
  };
  return lm;
}

function fakeWebApp(): WebApp {
  const themeParam = params.get('theme');
  const dark =
    themeParam === 'dark' || (themeParam !== 'light' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  const qr = params.get('qr');
  const startParam = qr === '1' ? `v_${VENUE.id}` : qr ? 'v_unknown-venue-0' : undefined;
  const user = { id: 424242, first_name: 'Аня', last_name: 'Демо', username: 'anya_demo', language_code: 'ru' };
  const authDate = Math.floor(Date.now() / 1000);
  const initParams = new URLSearchParams({ query_id: 'MOCK', user: JSON.stringify(user), auth_date: String(authDate) });
  if (startParam) initParams.set('start_param', startParam);
  initParams.set('hash', '0'.repeat(64));

  const handlers = new Map<string, Set<() => void>>();
  const backHandlers = new Set<() => void>();
  let scanTimer: ReturnType<typeof setTimeout> | null = null;
  const version = '9.1';
  const noop = () => {};

  const w: WebApp = {
    initData: initParams.toString(),
    initDataUnsafe: { user, start_param: startParam, auth_date: authDate, hash: '0'.repeat(64), query_id: 'MOCK' },
    version,
    platform: params.get('platform') ?? 'android',
    colorScheme: dark ? 'dark' : 'light',
    themeParams: params.get('tgtheme') === '1' ? (dark ? TG_DARK : TG_LIGHT) : {},
    isExpanded: true,
    viewportHeight: window.innerHeight,
    viewportStableHeight: window.innerHeight,
    isVersionAtLeast: (v) => versionAtLeast(version, v),
    ready: noop,
    expand: noop,
    close: () => console.info('[mock] close()'),
    setHeaderColor: noop,
    setBackgroundColor: noop,
    setBottomBarColor: noop,
    disableVerticalSwipes: noop,
    BackButton: {
      isVisible: false,
      show() {
        this.isVisible = true;
        return this;
      },
      hide() {
        this.isVisible = false;
        return this;
      },
      onClick(cb) {
        backHandlers.add(cb);
        return this;
      },
      offClick(cb) {
        backHandlers.delete(cb);
        return this;
      },
    },
    MainButton: {
      text: '',
      isVisible: false,
      isActive: true,
      setText(t) {
        this.text = t;
        return this;
      },
      show() {
        return this;
      },
      hide() {
        return this;
      },
      enable() {
        return this;
      },
      disable() {
        return this;
      },
      showProgress() {
        return this;
      },
      hideProgress() {
        return this;
      },
      onClick() {
        return this;
      },
      offClick() {
        return this;
      },
    },
    HapticFeedback: {
      impactOccurred() {
        return this;
      },
      notificationOccurred() {
        return this;
      },
      selectionChanged() {
        return this;
      },
    },
    DeviceStorage: memoryStorage(),
    LocationManager: fakeLocationManager(),
    openTelegramLink: (url) => {
      console.info('[mock] openTelegramLink', url);
      window.open(url, '_blank', 'noopener');
    },
    openLink: (url) => window.open(url, '_blank', 'noopener'),
    showAlert: (m, cb) => {
      window.alert(m);
      cb?.();
    },
    showConfirm: (m, cb) => cb?.(window.confirm(m)),
    // «камера» через секунду видит QR со столика «Зерна» (или чужой код при ?qrscan=bad)
    showScanQrPopup: (p, cb) => {
      console.info('[mock] showScanQrPopup', p);
      const text =
        params.get('qrscan') === 'bad'
          ? 'WIFI:T:WPA;S:Zerno_Guest;P:latte2024;;'
          : `https://t.me/RyadomNow_bot?startapp=v_${VENUE.id}`;
      if (scanTimer) clearTimeout(scanTimer);
      scanTimer = setTimeout(() => {
        scanTimer = null;
        const close = cb?.(text);
        console.info('[mock] QR распознан', text, close === true ? '→ сканер закрыт' : '');
      }, 900);
    },
    closeScanQrPopup: () => {
      console.info('[mock] closeScanQrPopup');
      if (scanTimer) clearTimeout(scanTimer);
      scanTimer = null;
    },
    onEvent: (type, cb) => {
      if (!handlers.has(type)) handlers.set(type, new Set());
      handlers.get(type)!.add(cb);
    },
    offEvent: (type, cb) => handlers.get(type)?.delete(cb),
  };
  return w;
}

export interface MockHandles {
  socketFactory: (url: string) => SocketLike;
  fetcher: (input: string, init?: RequestInit) => Promise<Response>;
}

export function installMock(): MockHandles {
  window.Telegram = { ...(window.Telegram ?? {}), WebApp: fakeWebApp() };
  window.__ryadomMock = true;
  console.info('[mock] Демо-режим «Рядом»: Telegram WebApp, зона и карта — ненастоящие.');
  return {
    socketFactory: (url) => new FakeSocket(url),
    fetcher: fakeFetch,
  };
}
