// WebSocket-клиент зоны: hello → welcome, переподключение, ping, состояние для UI.
import {
  TG_WS_PATH,
  type TgClientMessage,
  type TgMatch,
  type TgMe,
  type TgPeer,
  type TgServerMessage,
  type TgZone,
} from '@ryadom/shared';
import { session } from './storage';
import { createStore } from './store';

export type NetType = 'wifi' | 'cellular' | 'unknown';

export type ConnStatus =
  /** ещё не запускали (нет анкеты) */
  | 'idle'
  /** iOS: ждём ответа «Вы подключены к Wi‑Fi этого места?» */
  | 'ask_wifi'
  /** iOS: человек ответил «Нет» — в сетевую зону не подключаемся */
  | 'no_wifi'
  | 'connecting'
  | 'online'
  /** связь потеряна, скоро повторим */
  | 'retrying'
  /** сервер отказал (4401/4403/4409) — без автоповтора */
  | 'stopped'
  /** человек нажал «Уйти» */
  | 'left';

export interface Wave {
  from: string;
  nickname: string;
  at: number;
}

export interface ConnState {
  status: ConnStatus;
  /** код закрытия, из-за которого остановились */
  stopCode: number | null;
  /** понятная человеку причина остановки / ошибки */
  reason: string | null;
  retryAt: number | null;
  you: string | null;
  botUsername: string | null;
  zone: TgZone | null;
  peers: Record<string, TgPeer>;
  me: TgMe | null;
  waves: Wave[];
  qr: string | null;
  net: NetType;
}

export type ConnEvent =
  | { type: 'wave'; wave: Wave }
  | { type: 'match'; match: TgMatch }
  | { type: 'error'; code: string; message: string }
  | { type: 'notice'; text: string };

/** То, что нужно от WebSocket (настоящий или демо-сокет из mock.ts). */
export interface SocketLike {
  readonly readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number; reason: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type SocketFactory = (url: string) => SocketLike;

export interface ConnConfig {
  initData: string;
  platform: string;
  qr: string | null;
  socketFactory: SocketFactory;
  /** Текущий hello из анкеты и настроек на устройстве. */
  hello: () => Extract<TgClientMessage, { t: 'hello' }> | null;
}

const OPEN = 1;
const PING_MS = 25_000;
const SILENCE_MS = 70_000;
const MAX_BACKOFF_MS = 30_000;

/** Коды закрытия от Worker'а (см. docs/TELEGRAM.md). */
export const CLOSE_REASONS: Record<number, string> = {
  4401: 'Сессия Telegram устарела. Закройте Mini App и откройте её снова из чата с ботом.',
  4403: 'Доступ временно ограничен из‑за жалоб. Попробуйте позже.',
  4404: 'Заведение из QR-кода не найдено — подключаемся по Wi‑Fi сети.',
  4409: '«Рядом» открыто на другом устройстве или в другой вкладке.',
};

export const conn = createStore<ConnState>({
  status: 'idle',
  stopCode: null,
  reason: null,
  retryAt: null,
  you: null,
  botUsername: null,
  zone: null,
  peers: {},
  me: null,
  waves: [],
  qr: null,
  net: 'unknown',
});

const listeners = new Set<(e: ConnEvent) => void>();
export function onConnEvent(fn: (e: ConnEvent) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const emit = (e: ConnEvent) => listeners.forEach((l) => l(e));

// ── Тип сети ────────────────────────────────────────────────────────────────

interface NetworkInformationLike extends EventTarget {
  type?: string;
}

function networkInfo(): NetworkInformationLike | null {
  return (navigator as Navigator & { connection?: NetworkInformationLike }).connection ?? null;
}

export function detectNet(): NetType {
  const t = networkInfo()?.type;
  return t === 'wifi' ? 'wifi' : t === 'cellular' ? 'cellular' : 'unknown';
}

// ── Внутреннее состояние ───────────────────────────────────────────────────

let cfg: ConnConfig | null = null;
let socket: SocketLike | null = null;
let generation = 0;
let attempt = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let pingTimer: ReturnType<typeof setInterval> | null = null;
let lastMessageAt = 0;
let netOverride: NetType | null = null;
let leaveTimer: ReturnType<typeof setTimeout> | null = null;
let leaving = false;

const WIFI_ANSWER_KEY = 'ios-wifi';

export function configure(c: ConnConfig): void {
  cfg = c;
  conn.set({ qr: c.qr, net: detectNet() });
}

function wsUrl(net: NetType): string {
  const u = new URL(TG_WS_PATH, window.location.href);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.searchParams.set('initData', cfg?.initData ?? '');
  u.searchParams.set('net', net);
  const qr = conn.get().qr;
  if (qr) u.searchParams.set('qr', qr);
  return u.toString();
}

function clearTimers(): void {
  if (retryTimer) clearTimeout(retryTimer);
  if (pingTimer) clearInterval(pingTimer);
  if (leaveTimer) clearTimeout(leaveTimer);
  retryTimer = pingTimer = leaveTimer = null;
}

function dropSocket(): void {
  generation++;
  const s = socket;
  socket = null;
  if (s) {
    s.onopen = s.onmessage = s.onclose = s.onerror = null;
    try {
      s.close(1000, 'client');
    } catch {
      /* уже закрыт */
    }
  }
}

function currentNet(): NetType {
  return netOverride ?? detectNet();
}

/** Нужно ли на iOS спросить про Wi‑Fi: на iOS тип сети браузеру не виден. */
function needsWifiQuestion(): boolean {
  return cfg?.platform === 'ios' && !conn.get().qr && detectNet() === 'unknown';
}

export function start(): void {
  if (!cfg) return;
  const st = conn.get().status;
  if (st === 'connecting' || st === 'online') return;
  if (needsWifiQuestion()) {
    const answer = session.get(WIFI_ANSWER_KEY);
    if (answer === null) {
      conn.set({ status: 'ask_wifi' });
      return;
    }
    if (answer === 'no') {
      conn.set({ status: 'no_wifi' });
      return;
    }
    netOverride = 'wifi';
  }
  attempt = 0;
  connect();
}

/** Ответ на вопрос «Вы подключены к Wi‑Fi этого места?» */
export function answerWifi(yes: boolean): void {
  session.set(WIFI_ANSWER_KEY, yes ? 'yes' : 'no');
  if (yes) {
    netOverride = 'wifi';
    attempt = 0;
    connect();
  } else {
    netOverride = null;
    clearTimers();
    dropSocket();
    conn.set({ status: 'no_wifi', zone: null, peers: {}, me: null });
  }
}

function connect(): void {
  if (!cfg) return;
  leaving = false;
  clearTimers();
  dropSocket();
  const hello = cfg.hello();
  if (!hello) {
    conn.set({ status: 'idle' });
    return;
  }
  const net = currentNet();
  conn.set({ status: 'connecting', net, reason: null, stopCode: null, retryAt: null });
  const gen = generation;
  let s: SocketLike;
  try {
    s = cfg.socketFactory(wsUrl(net));
  } catch {
    scheduleRetry();
    return;
  }
  socket = s;
  s.onopen = () => {
    if (gen !== generation) return;
    lastMessageAt = Date.now();
    const h = cfg?.hello();
    if (h) s.send(JSON.stringify(h));
    pingTimer = setInterval(() => {
      if (Date.now() - lastMessageAt > SILENCE_MS) {
        // сервер молчит — соединение, скорее всего, мёртвое
        dropSocket();
        scheduleRetry();
        return;
      }
      send({ t: 'ping' });
    }, PING_MS);
  };
  s.onmessage = (ev) => {
    if (gen !== generation) return;
    lastMessageAt = Date.now();
    if (typeof ev.data !== 'string') return;
    let msg: TgServerMessage;
    try {
      msg = JSON.parse(ev.data) as TgServerMessage;
    } catch {
      return;
    }
    handle(msg);
  };
  s.onclose = (ev) => {
    if (gen !== generation) return;
    socket = null;
    if (pingTimer) clearInterval(pingTimer);
    pingTimer = null;
    onClosed(ev.code);
  };
  s.onerror = () => {
    /* за ошибкой всегда следует close */
  };
}

function onClosed(code: number): void {
  if (leaving) {
    finishLeave();
    return;
  }
  const st = conn.get().status;
  if (st === 'left' || st === 'stopped' || st === 'no_wifi') return;
  if (code === 4404 && conn.get().qr) {
    // неизвестное заведение в QR — один раз пробуем по сети
    conn.set({ qr: null });
    emit({ type: 'notice', text: CLOSE_REASONS[4404]! });
    if (needsWifiQuestion() && session.get(WIFI_ANSWER_KEY) === null) {
      conn.set({ status: 'ask_wifi', zone: null, peers: {} });
      return;
    }
    attempt = 0;
    connect();
    return;
  }
  if (code === 4401 || code === 4403 || code === 4409 || code === 4404) {
    conn.set((s) => ({
      status: 'stopped',
      stopCode: code,
      reason: CLOSE_REASONS[code] ?? s.reason,
      peers: {},
      retryAt: null,
    }));
    return;
  }
  scheduleRetry();
}

function scheduleRetry(): void {
  if (retryTimer) clearTimeout(retryTimer);
  const base = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** attempt);
  const delay = Math.round(base * (0.8 + Math.random() * 0.4));
  attempt = Math.min(attempt + 1, 10);
  conn.set({ status: 'retrying', retryAt: Date.now() + delay });
  retryTimer = setTimeout(() => {
    retryTimer = null;
    connect();
  }, delay);
}

function handle(msg: TgServerMessage): void {
  switch (msg.t) {
    case 'welcome': {
      attempt = 0;
      const peers: Record<string, TgPeer> = {};
      for (const p of msg.peers) peers[p.id] = p;
      conn.set({
        status: 'online',
        you: msg.you,
        zone: msg.zone,
        peers,
        me: msg.me,
        botUsername: msg.botUsername,
        reason: null,
        retryAt: null,
      });
      break;
    }
    case 'zone':
      conn.set({ zone: msg.zone });
      break;
    case 'peers': {
      const peers: Record<string, TgPeer> = {};
      for (const p of msg.peers) peers[p.id] = p;
      conn.set({ peers });
      break;
    }
    case 'peer':
      if (msg.peer.id === conn.get().you) break;
      conn.set((s) => ({ peers: { ...s.peers, [msg.peer.id]: msg.peer } }));
      break;
    case 'peer_left':
      conn.set((s) => {
        if (!s.peers[msg.id]) return {};
        const peers = { ...s.peers };
        delete peers[msg.id];
        return { peers };
      });
      break;
    case 'me':
      conn.set({ me: msg.me });
      break;
    case 'wave': {
      const wave: Wave = { from: msg.from, nickname: msg.nickname, at: msg.at };
      conn.set((s) => ({ waves: [...s.waves.filter((w) => w.from !== wave.from), wave].slice(-30) }));
      emit({ type: 'wave', wave });
      break;
    }
    case 'match':
      conn.set((s) =>
        s.me
          ? {
              me: {
                ...s.me,
                matches: [...s.me.matches.filter((m) => m.peer !== msg.match.peer), msg.match],
              },
            }
          : {},
      );
      emit({ type: 'match', match: msg.match });
      break;
    case 'left':
      finishLeave();
      break;
    case 'error':
      // перед закрытием 44xx сервер присылает error — сохраним текст как причину
      conn.set({ reason: msg.message || null });
      emit({ type: 'error', code: msg.code, message: msg.message });
      break;
    case 'pong':
      break;
  }
}

function finishLeave(): void {
  leaving = false;
  clearTimers();
  dropSocket();
  // me оставляем: «Взаимно» с контактами остаётся видно и после ухода
  conn.set({ status: 'left', peers: {}, retryAt: null });
}

// ── Действия ───────────────────────────────────────────────────────────────

export function send(msg: TgClientMessage): boolean {
  if (!socket || socket.readyState !== OPEN) return false;
  try {
    socket.send(JSON.stringify(msg));
    return true;
  } catch {
    return false;
  }
}

export function isOnline(): boolean {
  return conn.get().status === 'online' && !!socket && socket.readyState === OPEN;
}

/** Ручное переподключение (кнопка «Повторить», возврат в приложение, смена сети). */
export function reconnect(): void {
  if (!cfg) return;
  const st = conn.get().status;
  if (st === 'ask_wifi' || st === 'no_wifi') return;
  attempt = 0;
  connect();
}

/** «Уйти»: снять отметку. Сервер отвечает `left`. */
export function leave(): void {
  if (!send({ t: 'leave' })) {
    finishLeave();
    return;
  }
  leaving = true;
  leaveTimer = setTimeout(finishLeave, 3000);
}

/** Отметиться снова после «Уйти» или после остановки. */
export function rejoin(): void {
  conn.set({ status: 'idle', stopCode: null, reason: null });
  start();
}

/** Полная остановка (удаление данных). */
export function shutdown(): void {
  clearTimers();
  dropSocket();
  netOverride = null;
  conn.set({ status: 'idle', zone: null, peers: {}, me: null, waves: [], you: null, reason: null, stopCode: null });
}

export function like(pid: string, on: boolean): boolean {
  if (!send({ t: 'like', to: pid, on })) return false;
  conn.set((s) =>
    s.me ? { me: { ...s.me, likes: on ? [...new Set([...s.me.likes, pid])] : s.me.likes.filter((x) => x !== pid) } } : {},
  );
  return true;
}

export function wave(pid: string): boolean {
  return send({ t: 'wave', to: pid });
}

export function blockPeer(pid: string, on: boolean): boolean {
  const ok = send({ t: 'block', id: pid, on });
  if (on) {
    conn.set((s) => {
      if (!s.peers[pid]) return {};
      const peers = { ...s.peers };
      delete peers[pid];
      return { peers };
    });
  }
  return ok;
}

// ── Подписки на окружение ───────────────────────────────────────────────────

let envBound = false;

/** Переподключаемся при возврате в приложение, появлении сети и смене типа сети. */
export function bindEnvironment(): void {
  if (envBound) return;
  envBound = true;
  const wake = () => {
    if (conn.get().status === 'retrying') reconnect();
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') wake();
  });
  window.addEventListener('online', wake);
  try {
    window.Telegram?.WebApp?.onEvent('activated', wake);
  } catch {
    /* старый клиент */
  }
  const ni = networkInfo();
  let lastType = detectNet();
  ni?.addEventListener('change', () => {
    const t = detectNet();
    if (t === lastType) return;
    lastType = t;
    conn.set({ net: t });
    const st = conn.get().status;
    // другая сеть — другая зона
    if (st === 'online' || st === 'retrying' || st === 'connecting') reconnect();
  });
}
