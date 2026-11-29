// Зона = одна Wi‑Fi сеть или одно заведение. Отдельный Durable Object на каждую зону.
// Хранит отметки присутствующих (анкета, срок, симпатии) — только пока отметка действует.
// WebSocket'ы в режиме гибернации: простой зоны не тарифицируется.
import { DurableObject } from 'cloudflare:workers';
import {
  GEO_RADIUS_M,
  distanceMeters,
  tgClientMessageSchema,
  type LatLon,
  type InterestId,
  type TgClientMessage,
  type TgMatch,
  type TgMe,
  type TgPeer,
  type TgProfile,
  type TgServerMessage,
  type TgVia,
  type TgZone,
} from '@ryadom/shared';
import { escapeHtml, openAppButton, sendMessage } from './bot';
import { registry, type Env } from './env';

export interface SessionInfo {
  pid: string;
  tg: { id: number; username: string | null; name: string };
  key: string;
  zone: Omit<TgZone, 'venue'> & { venueId: string | null };
  origin: string;
  /** точка 50 м — только в зонах «рядом по геолокации» */
  point: LatLon | null;
}

interface Presence {
  pid: string;
  tg: SessionInfo['tg'];
  profile: TgProfile;
  notify: boolean;
  minutes: number;
  since: number;
  /** null — виден, только пока приложение открыто */
  until: number | null;
  via: TgVia;
  blocked: string[];
  likes: string[];
  matches: TgMatch[];
  waves: Record<string, number>;
  /** в зонах «рядом»: видны только люди ближе GEO_RADIUS_M */
  point?: LatLon | null;
}

interface Attachment {
  pid: string;
  tg: SessionInfo['tg'];
  via: TgVia;
  netType: TgZone['netType'];
  vpn?: boolean;
  point?: LatLon | null;
  joined: boolean;
  replaced?: boolean;
}

interface Meta {
  key: string;
  zone: SessionInfo['zone'];
  origin: string;
}

const WAVE_COOLDOWN_MS = 10 * 60 * 1000;
/** «Кофейня «Зерно»» → не оборачиваем название, если кавычки в нём уже есть */
const quoted = (name: string) => (/[«"]/.test(name) ? name : `«${name}»`);
const MAX_PEERS = 300;
const OPEN = 1;

export class ZoneDO extends DurableObject<Env> {
  // ── Подключение ───────────────────────────────────────────────────────

  override async fetch(req: Request): Promise<Response> {
    const s = JSON.parse(req.headers.get('x-ry-session') ?? 'null') as SessionInfo | null;
    if (!s) return new Response('bad session', { status: 400 });
    const meta = await this.ctx.storage.get<Meta>('meta');
    if (!meta || meta.origin !== s.origin || meta.zone.venueId !== s.zone.venueId) {
      await this.ctx.storage.put<Meta>('meta', { key: s.key, zone: s.zone, origin: s.origin });
    }
    for (const old of this.ctx.getWebSockets(s.pid)) {
      const att = old.deserializeAttachment() as Attachment;
      old.serializeAttachment({ ...att, replaced: true });
      this.send(old, { t: 'error', code: 'replaced', message: 'Приложение открыто в другом месте' });
      try {
        old.close(4409, 'replaced');
      } catch {
        /* уже закрыт */
      }
    }
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server, [s.pid]);
    server.serializeAttachment({
      pid: s.pid,
      tg: s.tg,
      via: s.zone.via,
      netType: s.zone.netType,
      vpn: s.zone.vpnSuspected,
      point: s.point,
      joined: false,
    } satisfies Attachment);
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== 'string' || raw.length > 64 * 1024) return ws.close(4400, 'bad frame');
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      return this.send(ws, { t: 'error', code: 'bad_message', message: 'Некорректный JSON' });
    }
    const parsed = tgClientMessageSchema.safeParse(data);
    if (!parsed.success) {
      const i = parsed.error.issues[0];
      return this.send(ws, { t: 'error', code: 'bad_message', message: `Некорректное сообщение: ${i?.path.join('.')} ${i?.message}` });
    }
    const att = ws.deserializeAttachment() as Attachment;
    const msg = parsed.data;
    if (msg.t !== 'hello' && msg.t !== 'ping' && !att.joined) {
      return this.send(ws, { t: 'error', code: 'not_ready', message: 'Сначала hello' });
    }
    await this.handle(ws, att, msg);
  }

  override async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try {
      // завершаем close-handshake (иначе клиент ждёт ответа до таймаута)
      ws.close(code === 1005 || code === 1006 ? 1000 : code, 'bye');
    } catch {
      /* уже закрыт */
    }
    await this.onDisconnect(ws);
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    await this.onDisconnect(ws);
  }

  private async onDisconnect(ws: WebSocket): Promise<void> {
    const att = ws.deserializeAttachment() as Attachment | null;
    if (!att || att.replaced) return;
    if (this.liveSockets(att.pid, ws).length > 0) return;
    const p = await this.getP(att.pid);
    if (!p) return;
    if (p.until === null || p.until <= Date.now()) {
      await this.removePresence(p);
    } else {
      await this.broadcastPeer(p, ws);
    }
  }

  // ── Сообщения ─────────────────────────────────────────────────────────

  private async handle(ws: WebSocket, att: Attachment, msg: TgClientMessage): Promise<void> {
    const now = Date.now();
    switch (msg.t) {
      case 'ping':
        return this.send(ws, { t: 'pong', time: now });

      case 'hello': {
        const prev = await this.getP(att.pid);
        const before = prev ? await this.watchers(prev) : new Set<string>();
        const p: Presence = {
          pid: att.pid,
          tg: att.tg,
          profile: msg.profile,
          notify: msg.notify,
          minutes: msg.minutes,
          since: prev?.since ?? now,
          until: msg.minutes > 0 ? now + msg.minutes * 60_000 : null,
          via: att.via,
          blocked: [...new Set(msg.blocked)].filter((x) => x !== att.pid),
          likes: prev?.likes ?? [],
          matches: prev?.matches ?? [],
          waves: prev?.waves ?? {},
          point: att.point ?? null,
        };
        await this.putP(p);
        ws.serializeAttachment({ ...att, joined: true });
        const meta = await this.meta();
        await registry(this.env).setPresence(p.tg.id, meta.key, p.until);
        await this.scheduleAlarm();
        const all = await this.allP();
        const peers = [...all.values()].filter((o) => this.visible(p, o, all)).slice(0, MAX_PEERS).map((o) => this.toPeer(o));
        this.send(ws, { t: 'welcome', you: p.pid, zone: await this.zoneInfo(meta, att), peers, me: this.me(p), botUsername: this.env.BOT_USERNAME });
        const after = await this.watchers(p);
        for (const pid of before) if (!after.has(pid)) this.sendTo(pid, { t: 'peer_left', id: p.pid });
        await this.broadcastPeer(p);
        return;
      }

      case 'update': {
        const p = await this.getP(att.pid);
        if (!p) return this.send(ws, { t: 'error', code: 'not_ready', message: 'Отметка не найдена — откройте приложение заново' });
        if (msg.profile) p.profile = msg.profile;
        if (msg.notify !== undefined) p.notify = msg.notify;
        if (msg.minutes !== undefined) {
          p.minutes = msg.minutes;
          p.until = msg.minutes > 0 ? now + msg.minutes * 60_000 : null;
          await registry(this.env).setPresence(p.tg.id, (await this.meta()).key, p.until);
          await this.scheduleAlarm();
        }
        await this.putP(p);
        this.send(ws, { t: 'me', me: this.me(p) });
        await this.broadcastPeer(p);
        return;
      }

      case 'leave': {
        const p = await this.getP(att.pid);
        if (p) await this.removePresence(p);
        ws.serializeAttachment({ ...att, joined: false });
        return this.send(ws, { t: 'left' });
      }

      case 'like': {
        const [p, target, all] = await this.pair(att.pid, msg.to);
        if (!p || !target || !this.visible(p, target, all)) {
          return this.send(ws, { t: 'error', code: 'not_visible', message: 'Человек уже не рядом' });
        }
        p.likes = msg.on ? [...new Set([...p.likes, target.pid])] : p.likes.filter((x) => x !== target.pid);
        const mutual = msg.on && target.likes.includes(p.pid) && !p.matches.some((m) => m.peer === target.pid);
        if (mutual) {
          const mine = this.matchWith(target, now);
          const theirs = this.matchWith(p, now);
          p.matches.push(mine);
          target.matches.push(theirs);
          await this.putP(target);
          this.sendTo(p.pid, { t: 'match', match: mine });
          this.sendTo(target.pid, { t: 'match', match: theirs });
          this.notifyMatch(p, target);
          this.notifyMatch(target, p);
        }
        await this.putP(p);
        return this.send(ws, { t: 'me', me: this.me(p) });
      }

      case 'wave': {
        const [p, target, all] = await this.pair(att.pid, msg.to);
        if (!p || !target || !this.visible(p, target, all)) {
          return this.send(ws, { t: 'error', code: 'not_visible', message: 'Человек уже не рядом' });
        }
        if (now - (p.waves[target.pid] ?? 0) < WAVE_COOLDOWN_MS) {
          return this.send(ws, { t: 'error', code: 'rate_limited', message: 'Помахать одному человеку можно раз в 10 минут' });
        }
        p.waves[target.pid] = now;
        await this.putP(p);
        if (this.liveSockets(target.pid).length) {
          this.sendTo(target.pid, { t: 'wave', from: p.pid, nickname: p.profile.nickname, at: now });
        } else if (target.notify) {
          const meta = await this.meta();
          const verb = p.profile.gender === 'f' ? 'помахала' : p.profile.gender === 'm' ? 'помахал' : 'помахал(а)';
          const name = meta.zone.venueId ? await this.venueName(meta) : null;
          const where = name ? ` в ${escapeHtml(quoted(name))}` : ' — вы в одной Wi‑Fi сети';
          this.ctx.waitUntil(
            sendMessage(this.env, target.tg.id, `👋 <b>${escapeHtml(p.profile.nickname)}</b> ${verb} вам${where}.`, openAppButton(meta.origin, 'Посмотреть')),
          );
        }
        return;
      }

      case 'block': {
        const [p, target, all] = await this.pair(att.pid, msg.id);
        if (!p) return;
        const wasVisible = target ? this.visible(p, target, all) : false;
        p.blocked = msg.on ? [...new Set([...p.blocked, msg.id])].slice(-300) : p.blocked.filter((x) => x !== msg.id);
        await this.putP(p);
        if (!target) return;
        all.set(p.pid, p);
        const nowVisible = this.visible(p, target, all);
        if (wasVisible && !nowVisible) {
          this.sendTo(p.pid, { t: 'peer_left', id: target.pid });
          this.sendTo(target.pid, { t: 'peer_left', id: p.pid });
        } else if (!wasVisible && nowVisible) {
          this.sendTo(p.pid, { t: 'peer', peer: this.toPeer(target) });
          this.sendTo(target.pid, { t: 'peer', peer: this.toPeer(p) });
        }
        return;
      }

      case 'report': {
        const [p, target, all] = await this.pair(att.pid, msg.id);
        if (!p || !target) return;
        if (!this.visible(p, target, all) && !p.blocked.includes(target.pid)) return;
        const banned = await registry(this.env).report(target.tg.id, p.tg.id, msg.reason);
        if (banned) await this.removeByTg(target.tg.id, true);
        return;
      }
    }
  }

  // ── RPC для Worker'а и реестра ────────────────────────────────────────

  /** /leave из бота или бан: снять отметку человека */
  async removeByTg(tgId: number, ban = false): Promise<boolean> {
    const all = await this.allP();
    const p = [...all.values()].find((x) => x.tg.id === tgId);
    if (!p) return false;
    await this.removePresence(p);
    for (const ws of this.ctx.getWebSockets(p.pid)) {
      if (ban) {
        this.send(ws, { t: 'error', code: 'banned', message: 'Доступ временно ограничен из-за жалоб' });
        try {
          ws.close(4403, 'banned');
        } catch {
          /* закрыт */
        }
      } else {
        ws.serializeAttachment({ ...(ws.deserializeAttachment() as Attachment), joined: false });
        this.send(ws, { t: 'left' });
      }
    }
    return true;
  }

  /** Сколько людей отмечено и с какими целями (k-анонимность применяет вызывающий) */
  async stats(): Promise<{ online: number; interests: Partial<Record<InterestId, number>> }> {
    const all = await this.allP();
    const present = [...all.values()].filter((p) => this.present(p));
    const interests: Partial<Record<InterestId, number>> = {};
    for (const p of present) for (const i of p.profile.interests) interests[i] = (interests[i] ?? 0) + 1;
    return { online: present.length, interests };
  }

  /** Служебная диагностика: отметки и соединения в зоне (без анкет и Telegram ID) */
  async diag(): Promise<{ presences: { pid: string; live: boolean; until: number | null; via: TgVia }[]; sockets: number; joined: number }> {
    const all = await this.allP();
    const sockets = this.ctx.getWebSockets();
    return {
      presences: [...all.values()].map((p) => ({ pid: p.pid.slice(0, 4), live: this.liveSockets(p.pid).length > 0, until: p.until, via: p.via })),
      sockets: sockets.length,
      joined: sockets.filter((ws) => (ws.deserializeAttachment() as Attachment).joined).length,
    };
  }

  /** Заведение изменилось в кабинете — разослать новую шапку */
  async refreshVenue(): Promise<void> {
    const meta = await this.ctx.storage.get<Meta>('meta');
    if (!meta) return;
    const venue = meta.zone.venueId ? await registry(this.env).publicVenue(meta.zone.venueId) : null;
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as Attachment;
      if (att.joined) this.send(ws, { t: 'zone', zone: this.zoneFor(meta, att, venue) });
    }
  }

  // ── Будильник: истёкшие отметки ───────────────────────────────────────

  override async alarm(): Promise<void> {
    const now = Date.now();
    for (const p of (await this.allP()).values()) {
      if (p.until === null || p.until > now) continue;
      if (this.liveSockets(p.pid).length) {
        p.until = null; // приложение открыто — остаётся видимым, пока открыто
        await this.putP(p);
        this.sendTo(p.pid, { t: 'me', me: this.me(p) });
        await this.broadcastPeer(p);
      } else {
        await this.removePresence(p);
      }
    }
    await this.scheduleAlarm();
  }

  private async scheduleAlarm(): Promise<void> {
    let next = Infinity;
    for (const p of (await this.allP()).values()) if (p.until !== null) next = Math.min(next, p.until);
    if (next === Infinity) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(Math.max(next, Date.now() + 1000));
  }

  // ── Видимость и рассылка ──────────────────────────────────────────────

  private liveSockets(pid: string, except?: WebSocket): WebSocket[] {
    return this.ctx.getWebSockets(pid).filter((ws) => {
      if (ws === except || ws.readyState !== OPEN) return false;
      const att = ws.deserializeAttachment() as Attachment;
      return att.joined && !att.replaced;
    });
  }

  private present(p: Presence): boolean {
    return (p.until !== null && p.until > Date.now()) || this.liveSockets(p.pid).length > 0;
  }

  private visible(a: Presence, b: Presence, _all: Map<string, Presence>): boolean {
    if (a.pid === b.pid || a.blocked.includes(b.pid) || b.blocked.includes(a.pid)) return false;
    // зона «рядом»: ячейка большая, а видны только те, кто действительно близко
    if (a.point && b.point && distanceMeters(a.point, b.point) > GEO_RADIUS_M) return false;
    return this.present(a) && this.present(b);
  }

  /**
   * pid тех, кто сейчас видит p (с открытым приложением).
   * subjectGone — p уже уходит: важно, кто видел его до этого, а не присутствует ли он сам.
   */
  private async watchers(p: Presence, except?: WebSocket, subjectGone = false): Promise<Set<string>> {
    const all = await this.allP();
    const out = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except || ws.readyState !== OPEN) continue;
      const att = ws.deserializeAttachment() as Attachment;
      if (!att.joined || att.replaced || att.pid === p.pid) continue;
      const o = all.get(att.pid);
      if (!o) continue;
      const sees = subjectGone
        ? !o.blocked.includes(p.pid) && !p.blocked.includes(o.pid) && this.present(o)
        : this.visible(o, p, all);
      if (sees) out.add(att.pid);
    }
    return out;
  }

  private async broadcastPeer(p: Presence, except?: WebSocket): Promise<void> {
    const peer = this.toPeer(p, except);
    for (const pid of await this.watchers(p, except)) this.sendTo(pid, { t: 'peer', peer });
  }

  private async removePresence(p: Presence): Promise<void> {
    const watchers = await this.watchers(p, undefined, true);
    await this.ctx.storage.delete(`p:${p.pid}`);
    for (const pid of watchers) this.sendTo(pid, { t: 'peer_left', id: p.pid });
    const meta = await this.ctx.storage.get<Meta>('meta');
    if (meta) await registry(this.env).clearPresence(p.tg.id, meta.key);
    await this.scheduleAlarm();
  }

  private toPeer(p: Presence, except?: WebSocket): TgPeer {
    return { id: p.pid, profile: p.profile, since: p.since, until: p.until, live: this.liveSockets(p.pid, except).length > 0, via: p.via };
  }

  private me(p: Presence): TgMe {
    return { until: p.until, likes: p.likes, matches: p.matches, notify: p.notify, minutes: p.minutes };
  }

  private matchWith(other: Presence, at: number): TgMatch {
    return {
      peer: other.pid,
      nickname: other.profile.nickname,
      avatar: other.profile.avatar,
      contact: { tgId: other.tg.id, username: other.tg.username, name: other.tg.name },
      at,
    };
  }

  private notifyMatch(to: Presence, other: Presence): void {
    if (!to.notify) return;
    const nick = escapeHtml(other.profile.nickname);
    const contact = other.tg.username
      ? `@${escapeHtml(other.tg.username)}`
      : `<a href="tg://user?id=${other.tg.id}">${escapeHtml(other.tg.name || other.profile.nickname)}</a>`;
    const buttons = other.tg.username ? [[{ text: `Написать ${other.profile.nickname}`, url: `https://t.me/${other.tg.username}` }]] : undefined;
    this.ctx.waitUntil(
      sendMessage(this.env, to.tg.id, `💫 <b>Взаимно!</b> ${nick} тоже хочет познакомиться.\nНапишите: ${contact}`, buttons),
    );
  }

  private send(ws: WebSocket, msg: TgServerMessage): void {
    try {
      if (ws.readyState === OPEN) ws.send(JSON.stringify(msg));
    } catch {
      /* соединение закрывается */
    }
  }

  private sendTo(pid: string, msg: TgServerMessage): void {
    for (const ws of this.liveSockets(pid)) this.send(ws, msg);
  }

  // ── Хранилище ─────────────────────────────────────────────────────────

  private async meta(): Promise<Meta> {
    const m = await this.ctx.storage.get<Meta>('meta');
    if (!m) throw new Error('zone meta missing');
    return m;
  }

  private async zoneInfo(meta: Meta, att: Attachment): Promise<TgZone> {
    const venue = meta.zone.venueId ? await registry(this.env).publicVenue(meta.zone.venueId) : null;
    return this.zoneFor(meta, att, venue);
  }

  /** Зона общая, а способ входа (QR или сеть) и тип подключения — у каждого свои */
  private zoneFor(meta: Meta, att: Attachment, venue: TgZone['venue']): TgZone {
    return {
      id: meta.zone.id,
      kind: meta.zone.kind,
      via: att.via,
      netType: att.netType,
      venue,
      vpnSuspected: att.vpn ?? false,
      radiusM: meta.zone.kind === 'geo' ? GEO_RADIUS_M : null,
    };
  }

  private async venueName(meta: Meta): Promise<string | null> {
    return meta.zone.venueId ? ((await registry(this.env).publicVenue(meta.zone.venueId))?.name ?? null) : null;
  }

  private getP(pid: string): Promise<Presence | undefined> {
    return this.ctx.storage.get<Presence>(`p:${pid}`);
  }

  private putP(p: Presence): Promise<void> {
    return this.ctx.storage.put(`p:${p.pid}`, p);
  }

  private allP(): Promise<Map<string, Presence>> {
    return this.ctx.storage.list<Presence>({ prefix: 'p:' }).then((m) => new Map([...m.values()].map((p) => [p.pid, p])));
  }

  private async pair(a: string, b: string): Promise<[Presence | undefined, Presence | undefined, Map<string, Presence>]> {
    const all = await this.allP();
    return [all.get(a), all.get(b), all];
  }
}

