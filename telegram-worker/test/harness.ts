// Локальный стенд: настоящий Worker в `wrangler dev` (workerd) + поддельный Telegram Bot API.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { signInitData, type TgProfile, type TgServerMessage, type TgUser } from '@ryadom/shared';

export const BOT_TOKEN = '777000:TEST-token-for-local-tests';
export const WEBHOOK_SECRET = 'test-webhook-secret';
export const ADMIN_TG_ID = 4242;
export const OWNER_USERNAME = 'ryadom_owner';
const ROOT = path.resolve(import.meta.dirname, '..');

export interface TelegramCall {
  method: string;
  body: Record<string, unknown>;
}

export interface Stand {
  url: string;
  calls: TelegramCall[];
  stop(): Promise<void>;
}

export async function startStand(): Promise<Stand> {
  const calls: TelegramCall[] = [];
  const tgServer: Server = createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      const method = (req.url ?? '').split('/').pop() ?? '';
      calls.push({ method, body: data ? JSON.parse(data) : {} });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result: { message_id: calls.length } }));
    });
  });
  await new Promise<void>((r) => tgServer.listen(0, '127.0.0.1', r));
  const tgPort = (tgServer.address() as { port: number }).port;

  if (!existsSync(path.join(ROOT, 'public/index.html'))) {
    mkdirSync(path.join(ROOT, 'public'), { recursive: true });
    writeFileSync(path.join(ROOT, 'public/index.html'), '<!doctype html><title>Рядом</title>');
  }
  const port = 18000 + Math.floor(Math.random() * 2000);
  const persist = mkdtempSync(path.join(tmpdir(), 'ryadom-tg-'));
  const vars = {
    TELEGRAM_BOT_TOKEN: BOT_TOKEN,
    WEBHOOK_SECRET,
    ZONE_SECRET: 'test-zone-secret',
    DEV_IP_HEADER: 'x-test-ip',
    TELEGRAM_API: `http://127.0.0.1:${tgPort}`,
    REPORT_THRESHOLD: '2',
    VENUE_REPORT_THRESHOLD: '2',
    OWNER_USERNAME,
  };
  const args = ['wrangler', 'dev', '--port', String(port), '--ip', '127.0.0.1', '--persist-to', persist, '--log-level', 'warn'];
  for (const [k, v] of Object.entries(vars)) args.push('--var', `${k}:${v}`);
  const proc: ChildProcess = spawn('npx', args, {
    cwd: ROOT,
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  let log = '';
  proc.stdout?.on('data', (d) => (log += d));
  proc.stderr?.on('data', (d) => (log += d));
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 90_000;
  for (;;) {
    try {
      if ((await fetch(`${url}/api/health`)).ok) break;
    } catch {
      /* ещё стартует */
    }
    if (Date.now() > deadline || proc.exitCode !== null) throw new Error(`wrangler dev did not start:\n${log}`);
    await new Promise((r) => setTimeout(r, 300));
  }
  return {
    url,
    calls,
    async stop() {
      try {
        process.kill(-proc.pid!, 'SIGTERM');
      } catch {
        /* уже завершён */
      }
      await new Promise<void>((r) => tgServer.close(() => r()));
    },
  };
}

let nextId = 1000;
export function makeUser(first_name: string, extra: Partial<TgUser> = {}): TgUser {
  return { id: nextId++, first_name, username: `${first_name.toLowerCase()}_${nextId}`, ...extra };
}

export const profile = (nickname: string, extra: Partial<TgProfile> = {}): TgProfile => ({
  nickname,
  avatar: { emoji: '🙂', color: '#6C4CF1' },
  interests: ['chat'],
  tags: [],
  ...extra,
});

export interface ClientOpts {
  ip: string;
  net?: 'wifi' | 'cellular' | 'unknown';
  qr?: string;
  initData?: string;
  startParam?: string;
  /** широта,долгота (запасной способ при VPN) */
  loc?: string;
  /** провайдер, как его видит Cloudflare (VPN — хостинг) */
  asorg?: string;
}

/** Клиент Mini App: подключение, сообщения, ожидание событий. */
export class TgClient {
  readonly messages: TgServerMessage[] = [];
  private waiters: { pred: (m: TgServerMessage) => boolean; resolve: (m: TgServerMessage) => void }[] = [];
  ws!: WebSocket;
  closeCode: number | null = null;
  private closed: Promise<number>;
  private resolveClosed!: (c: number) => void;

  constructor(
    private readonly stand: Stand,
    readonly user: TgUser,
    private readonly opts: ClientOpts,
  ) {
    this.closed = new Promise((r) => (this.resolveClosed = r));
  }

  async open(): Promise<void> {
    const initData = this.opts.initData ?? (await signInitData({ user: this.user, start_param: this.opts.startParam }, BOT_TOKEN));
    const q = new URLSearchParams({ initData, net: this.opts.net ?? 'wifi' });
    if (this.opts.qr) q.set('qr', this.opts.qr);
    if (this.opts.loc) q.set('loc', this.opts.loc);
    const headers: Record<string, string> = { 'x-test-ip': this.opts.ip };
    if (this.opts.asorg) headers['x-test-asorg'] = this.opts.asorg;
    this.ws = new WebSocket(`${this.stand.url.replace('http', 'ws')}/api/tg/ws?${q}`, { headers });
    this.ws.on('message', (d) => {
      const m = JSON.parse(String(d)) as TgServerMessage;
      this.messages.push(m);
      for (const w of [...this.waiters]) {
        if (w.pred(m)) {
          this.waiters.splice(this.waiters.indexOf(w), 1);
          w.resolve(m);
        }
      }
    });
    this.ws.on('close', (code) => {
      this.closeCode = code;
      this.resolveClosed(code);
    });
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
  }

  async hello(p: TgProfile, minutes = 60, extra: { notify?: boolean; blocked?: string[] } = {}) {
    const welcome = this.next('welcome');
    this.send({ t: 'hello', v: 1, profile: p, notify: extra.notify ?? true, minutes, blocked: extra.blocked ?? [] });
    return welcome;
  }

  send(msg: unknown) {
    this.ws.send(JSON.stringify(msg));
  }

  next<T extends TgServerMessage['t']>(t: T, pred: (m: Extract<TgServerMessage, { t: T }>) => boolean = () => true, timeout = 5000) {
    return new Promise<Extract<TgServerMessage, { t: T }>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout waiting for ${t}`)), timeout);
      this.waiters.push({
        pred: (m) => m.t === t && pred(m as Extract<TgServerMessage, { t: T }>),
        resolve: (m) => {
          clearTimeout(timer);
          resolve(m as Extract<TgServerMessage, { t: T }>);
        },
      });
    });
  }

  async expectNo(t: TgServerMessage['t'], ms = 300) {
    const before = this.messages.length;
    await new Promise((r) => setTimeout(r, ms));
    const got = this.messages.slice(before).filter((m) => m.t === t);
    if (got.length) throw new Error(`unexpected ${t}: ${JSON.stringify(got[0])}`);
  }

  waitClose(timeout = 5000): Promise<number> {
    return Promise.race([this.closed, new Promise<number>((_, rej) => setTimeout(() => rej(new Error('timeout waiting close')), timeout))]);
  }

  close() {
    this.ws.close();
    return this.waitClose();
  }
}

export async function api<T = unknown>(
  stand: Stand,
  method: string,
  p: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: T }> {
  const res = await fetch(stand.url + p, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
