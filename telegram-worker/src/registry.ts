// Реестр (один Durable Object со своей SQLite): заведения, их сети и события, владельцы (вход через Telegram),
// жалобы и баны, индекс «кто в какой зоне отмечен» (для /leave). Анкет пользователей здесь нет.
import { DurableObject } from 'cloudflare:workers';
import {
  describeNetworkKey,
  toBase64Url,
  type Account,
  type BBox,
  type EventInput,
  type InterestId,
  type PublicVenue,
  type TgUser,
  type Venue,
  type VenueCategory,
  type VenueEvent,
  type VenueInput,
  type VenueNetwork,
} from '@ryadom/shared';
import type { Env } from './env';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY, tg_id INTEGER NOT NULL UNIQUE, name TEXT NOT NULL, username TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS venues (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL, category TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '',
  lat REAL, lon REAL, published INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS venues_account ON venues(account_id);
CREATE INDEX IF NOT EXISTS venues_geo ON venues(lat, lon);
CREATE TABLE IF NOT EXISTS venue_networks (
  id TEXT PRIMARY KEY, venue_id TEXT NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  ssid TEXT, ssid_hash TEXT, network_key TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS venue_networks_key ON venue_networks(network_key);
CREATE UNIQUE INDEX IF NOT EXISTS venue_networks_uniq ON venue_networks(network_key, IFNULL(ssid_hash, ''));
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY, venue_id TEXT NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL,
  interests TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS events_venue ON events(venue_id, ends_at);
CREATE TABLE IF NOT EXISTS reports (
  target_tg INTEGER NOT NULL, reporter_tg INTEGER NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY (target_tg, reporter_tg)
);
CREATE TABLE IF NOT EXISTS bans (tg_id INTEGER PRIMARY KEY, until INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS presence (tg_id INTEGER PRIMARY KEY, zone_key TEXT NOT NULL, until INTEGER);
`;

export const EVENTS_HORIZON_MS = 7 * 24 * 3600 * 1000;
const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;
const REPORT_WINDOW_MS = 24 * 3600 * 1000;

type Row = Record<string, SqlStorageValue>;

export const newId = () => toBase64Url(crypto.getRandomValues(new Uint8Array(12)));
export async function sha256(s: string): Promise<string> {
  return toBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))));
}

const toVenue = (r: Row): Venue => ({
  id: r.id as string,
  name: r.name as string,
  category: r.category as VenueCategory,
  description: r.description as string,
  address: r.address as string,
  lat: r.lat as number | null,
  lon: r.lon as number | null,
  published: r.published === 1,
  createdAt: r.created_at as number,
});

const toEvent = (r: Row): VenueEvent => ({
  id: r.id as string,
  venueId: r.venue_id as string,
  title: r.title as string,
  description: r.description as string,
  startsAt: r.starts_at as number,
  endsAt: r.ends_at as number,
  interests: JSON.parse(r.interests as string) as InterestId[],
});

const toNetwork = (r: Row): VenueNetwork => ({
  id: r.id as string,
  venueId: r.venue_id as string,
  ssid: r.ssid as string | null,
  networkKey: r.network_key as string,
  addressLabel: describeNetworkKey(r.network_key as string),
  createdAt: r.created_at as number,
});

export class RegistryDO extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec('PRAGMA foreign_keys = ON;');
    this.sql.exec(SCHEMA);
  }

  private all(query: string, ...args: SqlStorageValue[]): Row[] {
    return this.sql.exec(query, ...args).toArray() as Row[];
  }
  private first(query: string, ...args: SqlStorageValue[]): Row | undefined {
    return this.all(query, ...args)[0];
  }
  private run(query: string, ...args: SqlStorageValue[]): number {
    return this.sql.exec(query, ...args).rowsWritten;
  }

  // ── Владельцы (вход через Telegram) ─────────────────────────────────────

  async loginTelegram(user: TgUser): Promise<{ token: string; account: Account }> {
    const name = [user.first_name, user.last_name].filter(Boolean).join(' ');
    let row = this.first('SELECT id FROM accounts WHERE tg_id = ?', user.id);
    if (!row) {
      const id = newId();
      this.run('INSERT INTO accounts (id, tg_id, name, username, created_at) VALUES (?, ?, ?, ?, ?)', id, user.id, name, user.username ?? null, Date.now());
      row = { id };
    } else {
      this.run('UPDATE accounts SET name = ?, username = ? WHERE id = ?', name, user.username ?? null, row.id as string);
    }
    const token = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    this.run('DELETE FROM sessions WHERE expires_at < ?', Date.now());
    this.run('INSERT INTO sessions (token_hash, account_id, expires_at) VALUES (?, ?, ?)', await sha256(token), row.id as string, Date.now() + SESSION_TTL_MS);
    return { token, account: { id: row.id as string, email: user.username ? `@${user.username}` : name } };
  }

  async sessionAccount(token: string): Promise<Account | null> {
    const r = this.first(
      `SELECT a.id, a.name, a.username FROM sessions s JOIN accounts a ON a.id = s.account_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
      await sha256(token),
      Date.now(),
    );
    return r ? { id: r.id as string, email: r.username ? `@${r.username as string}` : (r.name as string) } : null;
  }

  async logout(token: string): Promise<void> {
    this.run('DELETE FROM sessions WHERE token_hash = ?', await sha256(token));
  }

  // ── Заведения ──────────────────────────────────────────────────────────

  listVenues(accountId: string): Venue[] {
    return this.all('SELECT * FROM venues WHERE account_id = ? ORDER BY created_at', accountId).map(toVenue);
  }

  ownedVenue(accountId: string, venueId: string): Venue | null {
    const r = this.first('SELECT * FROM venues WHERE id = ? AND account_id = ?', venueId, accountId);
    return r ? toVenue(r) : null;
  }

  createVenue(accountId: string, v: VenueInput): Venue {
    const id = newId();
    const now = Date.now();
    this.run(
      `INSERT INTO venues (id, account_id, name, category, description, address, lat, lon, published, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, accountId, v.name, v.category, v.description, v.address, v.lat, v.lon, v.published ? 1 : 0, now,
    );
    return { ...v, id, createdAt: now };
  }

  updateVenue(venueId: string, v: VenueInput): void {
    this.run(
      `UPDATE venues SET name = ?, category = ?, description = ?, address = ?, lat = ?, lon = ?, published = ? WHERE id = ?`,
      v.name, v.category, v.description, v.address, v.lat, v.lon, v.published ? 1 : 0, venueId,
    );
  }

  deleteVenue(venueId: string): void {
    this.run('DELETE FROM venues WHERE id = ?', venueId);
  }

  listNetworks(venueId: string): VenueNetwork[] {
    return this.all('SELECT * FROM venue_networks WHERE venue_id = ? ORDER BY created_at', venueId).map(toNetwork);
  }

  createNetwork(venueId: string, ssid: string | null, ssidHash: string | null, networkKey: string): VenueNetwork | 'conflict' {
    const id = newId();
    const now = Date.now();
    try {
      this.run(
        'INSERT INTO venue_networks (id, venue_id, ssid, ssid_hash, network_key, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        id, venueId, ssid, ssidHash, networkKey, now,
      );
    } catch (e) {
      if (String(e).includes('UNIQUE')) return 'conflict';
      throw e;
    }
    return toNetwork({ id, venue_id: venueId, ssid, ssid_hash: ssidHash, network_key: networkKey, created_at: now });
  }

  deleteNetwork(venueId: string, networkId: string): boolean {
    return this.run('DELETE FROM venue_networks WHERE id = ? AND venue_id = ?', networkId, venueId) > 0;
  }

  listEvents(venueId: string): VenueEvent[] {
    return this.all('SELECT * FROM events WHERE venue_id = ? ORDER BY starts_at', venueId).map(toEvent);
  }

  createEvent(venueId: string, e: EventInput): VenueEvent {
    const id = newId();
    this.run(
      `INSERT INTO events (id, venue_id, title, description, starts_at, ends_at, interests, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      id, venueId, e.title, e.description, e.startsAt, e.endsAt, JSON.stringify(e.interests), Date.now(),
    );
    return { ...e, id, venueId };
  }

  updateEvent(venueId: string, eventId: string, e: EventInput): VenueEvent | null {
    const changed = this.run(
      `UPDATE events SET title = ?, description = ?, starts_at = ?, ends_at = ?, interests = ? WHERE id = ? AND venue_id = ?`,
      e.title, e.description, e.startsAt, e.endsAt, JSON.stringify(e.interests), eventId, venueId,
    );
    return changed ? { ...e, id: eventId, venueId } : null;
  }

  deleteEvent(venueId: string, eventId: string): boolean {
    return this.run('DELETE FROM events WHERE id = ? AND venue_id = ?', eventId, venueId) > 0;
  }

  // ── Публичное ──────────────────────────────────────────────────────────

  private toPublic(rows: Row[], now: number): PublicVenue[] {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id as string);
    const events = new Map<string, VenueEvent[]>();
    const evRows = this.all(
      `SELECT * FROM events WHERE venue_id IN (${ids.map(() => '?').join(',')}) AND ends_at > ? AND starts_at < ? ORDER BY starts_at`,
      ...ids, now, now + EVENTS_HORIZON_MS,
    );
    for (const r of evRows) {
      const list = events.get(r.venue_id as string) ?? [];
      if (list.length < 10) list.push(toEvent(r));
      events.set(r.venue_id as string, list);
    }
    return rows.map((r) => {
      const { published: _p, createdAt: _c, ...v } = toVenue(r);
      return { ...v, events: events.get(v.id) ?? [] };
    });
  }

  venueExists(venueId: string): boolean {
    return Boolean(this.first('SELECT 1 AS x FROM venues WHERE id = ? AND published = 1', venueId));
  }

  /** В Telegram SSID неизвестен — совпадения по адресу сети достаточно */
  venueIdForNetwork(networkKey: string): string | null {
    const r = this.first(
      `SELECT v.id FROM venue_networks n JOIN venues v ON v.id = n.venue_id
       WHERE n.network_key = ? AND v.published = 1 ORDER BY n.created_at LIMIT 1`,
      networkKey,
    );
    return r ? (r.id as string) : null;
  }

  publicVenue(venueId: string): PublicVenue | null {
    const r = this.first('SELECT * FROM venues WHERE id = ? AND published = 1', venueId);
    return r ? this.toPublic([r], Date.now())[0]! : null;
  }

  publicVenuesInBBox([minLon, minLat, maxLon, maxLat]: BBox): PublicVenue[] {
    const rows = this.all(
      `SELECT * FROM venues WHERE published = 1 AND lat IS NOT NULL AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ? LIMIT 300`,
      minLat, maxLat, minLon, maxLon,
    );
    return this.toPublic(rows, Date.now());
  }

  // ── Жалобы, баны, индекс отметок ────────────────────────────────────────

  /** Возвращает true, если человек забанен этой жалобой */
  report(targetTg: number, reporterTg: number, reason: string): boolean {
    const now = Date.now();
    this.run('DELETE FROM reports WHERE at < ?', now - REPORT_WINDOW_MS);
    this.run('INSERT OR REPLACE INTO reports (target_tg, reporter_tg, reason, at) VALUES (?, ?, ?, ?)', targetTg, reporterTg, reason, now);
    const count = (this.first('SELECT COUNT(*) AS c FROM reports WHERE target_tg = ?', targetTg)?.c as number) ?? 0;
    console.warn(JSON.stringify({ report: { targetTg, reporterTg, reason, count } }));
    if (count >= Number(this.env.REPORT_THRESHOLD || 3)) {
      this.run('INSERT OR REPLACE INTO bans (tg_id, until) VALUES (?, ?)', targetTg, now + Number(this.env.BAN_HOURS || 24) * 3600e3);
      this.run('DELETE FROM reports WHERE target_tg = ?', targetTg);
      return true;
    }
    return false;
  }

  bannedUntil(tgId: number): number | null {
    const r = this.first('SELECT until FROM bans WHERE tg_id = ? AND until > ?', tgId, Date.now());
    return r ? (r.until as number) : null;
  }

  setPresence(tgId: number, zoneKey: string, until: number | null): void {
    this.run('INSERT OR REPLACE INTO presence (tg_id, zone_key, until) VALUES (?, ?, ?)', tgId, zoneKey, until);
  }

  clearPresence(tgId: number, zoneKey: string): void {
    this.run('DELETE FROM presence WHERE tg_id = ? AND zone_key = ?', tgId, zoneKey);
  }

  presenceZone(tgId: number): string | null {
    const r = this.first('SELECT zone_key FROM presence WHERE tg_id = ?', tgId);
    return r ? (r.zone_key as string) : null;
  }
}
