// Реестр (один Durable Object со своей SQLite): заведения, их сети и события, владельцы (вход через Telegram),
// жалобы и баны, индекс «кто в какой зоне отмечен» (для /leave). Анкет пользователей здесь нет.
import { DurableObject } from 'cloudflare:workers';
import {
  describeNetworkKey,
  toBase64Url,
  type Account,
  type AdminInvite,
  type AdminMember,
  type AdminPermission,
  type AdminVenue,
  type BBox,
  distanceMeters,
  type EventInput,
  type InterestId,
  type PublicVenue,
  type TeamResponse,
  type TgUser,
  type UserBan,
  type Venue,
  type VenueCategory,
  type VenueEvent,
  type VenueInput,
  type VenueNetwork,
  type VenueStatus,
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

/** Миграции поверх базовой схемы: номер версии хранится в schema_meta */
const MIGRATIONS: string[] = [
  // v2 — модерация заведений
  `ALTER TABLE venues ADD COLUMN status TEXT NOT NULL DEFAULT 'pending';
   ALTER TABLE venues ADD COLUMN inn TEXT;
   ALTER TABLE venues ADD COLUMN phone TEXT;
   ALTER TABLE venues ADD COLUMN review_note TEXT;
   ALTER TABLE venues ADD COLUMN submitted_at INTEGER;
   ALTER TABLE venues ADD COLUMN reviewed_at INTEGER;
   ALTER TABLE venues ADD COLUMN reviewed_by INTEGER;
   ALTER TABLE venues ADD COLUMN submitted_geo TEXT;
   ALTER TABLE venue_networks ADD COLUMN geo TEXT;
   CREATE TABLE IF NOT EXISTS venue_reports (
     venue_id TEXT NOT NULL REFERENCES venues(id) ON DELETE CASCADE, reporter_tg INTEGER NOT NULL,
     reason TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (venue_id, reporter_tg)
   );
   CREATE INDEX IF NOT EXISTS venues_status ON venues(status);`,
  // v3 — владелец и команда администраторов с правами
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS admins (
     tg_id INTEGER PRIMARY KEY, name TEXT NOT NULL, username TEXT, label TEXT,
     permissions TEXT NOT NULL, added_by INTEGER, added_at INTEGER NOT NULL
   );
   CREATE TABLE IF NOT EXISTS admin_invites (
     code TEXT PRIMARY KEY, label TEXT, permissions TEXT NOT NULL, created_by INTEGER NOT NULL,
     expires_at INTEGER NOT NULL, used_by INTEGER, used_at INTEGER
   );`,
];

const ALL_PERMISSIONS: AdminPermission[] = ['venues.review', 'venues.suspend', 'users.bans'];
const INVITE_TTL_MS = 24 * 3600 * 1000;

export interface OwnerInfo {
  tgId: number;
  name: string;
  username: string | null;
}

export interface Access {
  role: 'owner' | 'admin' | null;
  permissions: AdminPermission[];
}

/** Изменение этих полей у подтверждённого заведения отправляет его на повторную проверку */
const CRITICAL_FIELDS = ['name', 'category', 'address', 'lat', 'lon', 'inn'] as const;

export const EVENTS_HORIZON_MS = 7 * 24 * 3600 * 1000;
const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;
const REPORT_WINDOW_MS = 24 * 3600 * 1000;

type Row = Record<string, SqlStorageValue>;

export const newId = () => toBase64Url(crypto.getRandomValues(new Uint8Array(12)));
export async function sha256(s: string): Promise<string> {
  return toBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))));
}

const toVenue = (r: Row): Venue & { moderation: NonNullable<Venue['moderation']> } => ({
  id: r.id as string,
  name: r.name as string,
  category: r.category as VenueCategory,
  description: r.description as string,
  address: r.address as string,
  lat: r.lat as number | null,
  lon: r.lon as number | null,
  published: r.published === 1,
  inn: (r.inn as string | null) ?? null,
  phone: (r.phone as string | null) ?? null,
  createdAt: r.created_at as number,
  moderation: {
    status: (r.status as VenueStatus) ?? 'pending',
    note: (r.review_note as string | null) ?? null,
    submittedAt: (r.submitted_at as number | null) ?? null,
    reviewedAt: (r.reviewed_at as number | null) ?? null,
  },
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
    this.sql.exec('CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL)');
    const row = this.sql.exec("SELECT value FROM schema_meta WHERE key = 'version'").toArray()[0];
    let version = (row?.value as number | undefined) ?? 1;
    while (version - 1 < MIGRATIONS.length) {
      const migration = MIGRATIONS[version - 1]!;
      ctx.storage.transactionSync(() => {
        this.sql.exec(migration);
        this.sql.exec("INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('version', ?)", version + 1);
      });
      version++;
    }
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

  async sessionAccount(token: string): Promise<(Account & { tgId: number }) | null> {
    const r = this.first(
      `SELECT a.id, a.name, a.username, a.tg_id FROM sessions s JOIN accounts a ON a.id = s.account_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
      await sha256(token),
      Date.now(),
    );
    return r
      ? { id: r.id as string, email: r.username ? `@${r.username as string}` : (r.name as string), tgId: r.tg_id as number }
      : null;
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

  /** Новое заведение сразу уходит на проверку и не видно гостям, пока его не подтвердят */
  createVenue(accountId: string, v: VenueInput, geo: string | null): Venue {
    const id = newId();
    const now = Date.now();
    this.run(
      `INSERT INTO venues (id, account_id, name, category, description, address, lat, lon, published, created_at,
         status, inn, phone, submitted_at, submitted_geo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
      id, accountId, v.name, v.category, v.description, v.address, v.lat, v.lon, v.published ? 1 : 0, now,
      v.inn ?? null, v.phone ?? null, now, geo,
    );
    return toVenue(this.first('SELECT * FROM venues WHERE id = ?', id)!);
  }

  /** resubmitted — заведение снова ушло на проверку (изменены ключевые данные или исправлено после отказа) */
  updateVenue(venueId: string, v: VenueInput, geo: string | null): { venue: Venue; resubmitted: boolean } {
    const before = toVenue(this.first('SELECT * FROM venues WHERE id = ?', venueId)!);
    const critical = CRITICAL_FIELDS.some((f) => (before[f] ?? null) !== (v[f] ?? null));
    const status = before.moderation.status;
    const resubmit = (status === 'verified' && critical) || status === 'rejected';
    this.run(
      `UPDATE venues SET name = ?, category = ?, description = ?, address = ?, lat = ?, lon = ?, published = ?,
         inn = ?, phone = ? WHERE id = ?`,
      v.name, v.category, v.description, v.address, v.lat, v.lon, v.published ? 1 : 0, v.inn ?? null, v.phone ?? null, venueId,
    );
    if (resubmit) {
      this.run(
        `UPDATE venues SET status = 'pending', review_note = NULL, submitted_at = ?, submitted_geo = ? WHERE id = ?`,
        Date.now(), geo, venueId,
      );
    }
    return { venue: toVenue(this.first('SELECT * FROM venues WHERE id = ?', venueId)!), resubmitted: resubmit };
  }

  // ── Модерация ──────────────────────────────────────────────────────────

  setStatus(venueId: string, status: VenueStatus, note: string | null, adminTg: number | null): { venue: Venue; ownerTg: number } | null {
    const changed = this.run(
      'UPDATE venues SET status = ?, review_note = ?, reviewed_at = ?, reviewed_by = ? WHERE id = ?',
      status, note, Date.now(), adminTg, venueId,
    );
    if (!changed) return null;
    return { venue: toVenue(this.first('SELECT * FROM venues WHERE id = ?', venueId)!), ownerTg: this.ownerTg(venueId)! };
  }

  ownerTg(venueId: string): number | null {
    const r = this.first('SELECT a.tg_id FROM venues v JOIN accounts a ON a.id = v.account_id WHERE v.id = ?', venueId);
    return r ? (r.tg_id as number) : null;
  }

  private toAdmin(r: Row): AdminVenue {
    const owner = this.first('SELECT tg_id, name, username FROM accounts WHERE id = ?', r.account_id as string);
    const networks = this.all('SELECT * FROM venue_networks WHERE venue_id = ? ORDER BY created_at', r.id as string).map(
      (n) => ({ ...toNetwork(n), geo: (n.geo as string | null) ?? null }),
    );
    const reports = (this.first('SELECT COUNT(*) AS c FROM venue_reports WHERE venue_id = ?', r.id as string)?.c as number) ?? 0;
    return {
      ...toVenue(r),
      owner: { tgId: (owner?.tg_id as number) ?? 0, name: (owner?.name as string) ?? '', username: (owner?.username as string | null) ?? null },
      networks,
      submittedFrom: (r.submitted_geo as string | null) ?? null,
      reports,
    };
  }

  adminVenues(status: VenueStatus | null): AdminVenue[] {
    const rows = status
      ? this.all('SELECT * FROM venues WHERE status = ? ORDER BY submitted_at DESC LIMIT 200', status)
      : this.all(
          `SELECT * FROM venues ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'verified' THEN 2 ELSE 1 END,
           submitted_at DESC LIMIT 200`,
        );
    return rows.map((r) => this.toAdmin(r));
  }

  adminVenue(venueId: string): AdminVenue | null {
    const r = this.first('SELECT * FROM venues WHERE id = ?', venueId);
    return r ? this.toAdmin(r) : null;
  }

  /** Жалоба гостя на заведение. При достижении порога подтверждённое заведение скрывается до повторной проверки. */
  reportVenue(venueId: string, reporterTg: number, reason: string, threshold: number): { count: number; hidden: boolean } | null {
    const v = this.first("SELECT status FROM venues WHERE id = ? AND status = 'verified'", venueId);
    if (!v) return null;
    this.run('INSERT OR REPLACE INTO venue_reports (venue_id, reporter_tg, reason, at) VALUES (?, ?, ?, ?)', venueId, reporterTg, reason, Date.now());
    const count = (this.first('SELECT COUNT(*) AS c FROM venue_reports WHERE venue_id = ?', venueId)?.c as number) ?? 0;
    if (count >= threshold) {
      this.run(
        "UPDATE venues SET status = 'pending', review_note = 'Скрыто автоматически: жалобы гостей', submitted_at = ? WHERE id = ?",
        Date.now(), venueId,
      );
      return { count, hidden: true };
    }
    return { count, hidden: false };
  }

  deleteVenue(venueId: string): void {
    this.run('DELETE FROM venues WHERE id = ?', venueId);
  }

  listNetworks(venueId: string): VenueNetwork[] {
    return this.all('SELECT * FROM venue_networks WHERE venue_id = ? ORDER BY created_at', venueId).map(toNetwork);
  }

  createNetwork(venueId: string, ssid: string | null, ssidHash: string | null, networkKey: string, geo: string | null = null): VenueNetwork | 'conflict' {
    const id = newId();
    const now = Date.now();
    try {
      this.run(
        'INSERT INTO venue_networks (id, venue_id, ssid, ssid_hash, network_key, created_at, geo) VALUES (?, ?, ?, ?, ?, ?, ?)',
        id, venueId, ssid, ssidHash, networkKey, now, geo,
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
      const v = toVenue(r);
      return {
        id: v.id,
        name: v.name,
        category: v.category,
        description: v.description,
        address: v.address,
        lat: v.lat,
        lon: v.lon,
        events: events.get(v.id) ?? [],
      };
    });
  }

  venueExists(venueId: string): boolean {
    return Boolean(this.first("SELECT 1 AS x FROM venues WHERE id = ? AND published = 1 AND status = 'verified'", venueId));
  }

  /** В Telegram SSID неизвестен — совпадения по адресу сети достаточно */
  venueIdForNetwork(networkKey: string): string | null {
    const r = this.first(
      `SELECT v.id FROM venue_networks n JOIN venues v ON v.id = n.venue_id
       WHERE n.network_key = ? AND v.published = 1 AND v.status = 'verified' ORDER BY n.created_at LIMIT 1`,
      networkKey,
    );
    return r ? (r.id as string) : null;
  }

  /** Ближайшее подтверждённое заведение не дальше maxM метров */
  nearestVenue(lat: number, lon: number, maxM: number): string | null {
    const dLat = maxM / 111_320;
    const dLon = maxM / (111_320 * Math.max(0.1, Math.cos((lat * Math.PI) / 180)));
    const rows = this.all(
      `SELECT id, lat, lon FROM venues WHERE published = 1 AND status = 'verified' AND lat IS NOT NULL
       AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?`,
      lat - dLat, lat + dLat, lon - dLon, lon + dLon,
    );
    let best: { id: string; d: number } | null = null;
    for (const r of rows) {
      const d = distanceMeters({ lat, lon }, { lat: r.lat as number, lon: r.lon as number });
      if (d <= maxM && (!best || d < best.d)) best = { id: r.id as string, d };
    }
    return best?.id ?? null;
  }

  publicVenue(venueId: string): PublicVenue | null {
    const r = this.first("SELECT * FROM venues WHERE id = ? AND published = 1 AND status = 'verified'", venueId);
    return r ? this.toPublic([r], Date.now())[0]! : null;
  }

  publicVenuesInBBox([minLon, minLat, maxLon, maxLat]: BBox): PublicVenue[] {
    const rows = this.all(
      `SELECT * FROM venues WHERE published = 1 AND status = 'verified' AND lat IS NOT NULL
       AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ? LIMIT 300`,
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

  // ── Владелец и команда ─────────────────────────────────────────────────

  owner(envOwnerId?: number): OwnerInfo | null {
    const r = this.first("SELECT value FROM settings WHERE key = 'owner'");
    const bound = r ? (JSON.parse(r.value as string) as OwnerInfo) : null;
    if (envOwnerId && (!bound || bound.tgId !== envOwnerId)) return { tgId: envOwnerId, name: '', username: null };
    return bound;
  }

  /**
   * Владелец задаётся OWNER_TG_ID или OWNER_USERNAME. Во втором случае при первом появлении человека с этим
   * username его числовой ID закрепляется навсегда (потом username можно сменить — права останутся).
   */
  ensureOwner(user: TgUser, ownerUsername: string | undefined, envOwnerId: number | undefined): boolean {
    const name = [user.first_name, user.last_name].filter(Boolean).join(' ');
    const current = this.owner(envOwnerId);
    const wanted = (ownerUsername ?? '').trim().replace(/^@/, '').toLowerCase();
    const isOwner =
      (current !== null && current.tgId === user.id) ||
      (current === null && wanted !== '' && (user.username ?? '').toLowerCase() === wanted);
    if (!isOwner) return false;
    const info: OwnerInfo = { tgId: user.id, name, username: user.username ?? null };
    this.run("INSERT OR REPLACE INTO settings (key, value) VALUES ('owner', ?)", JSON.stringify(info));
    this.run('DELETE FROM admins WHERE tg_id = ?', user.id); // владелец не числится среди администраторов
    return true;
  }

  access(tgId: number, envOwnerId?: number): Access {
    if (this.owner(envOwnerId)?.tgId === tgId) return { role: 'owner', permissions: [...ALL_PERMISSIONS] };
    const r = this.first('SELECT permissions FROM admins WHERE tg_id = ?', tgId);
    if (!r) return { role: null, permissions: [] };
    return { role: 'admin', permissions: JSON.parse(r.permissions as string) as AdminPermission[] };
  }

  /** Кому слать уведомления: владельцу и администраторам с любым из прав */
  recipients(perms: AdminPermission[], envOwnerId?: number): number[] {
    const out = new Set<number>();
    const owner = this.owner(envOwnerId);
    if (owner) out.add(owner.tgId);
    for (const r of this.all('SELECT tg_id, permissions FROM admins')) {
      const p = JSON.parse(r.permissions as string) as AdminPermission[];
      if (perms.some((x) => p.includes(x))) out.add(r.tg_id as number);
    }
    return [...out];
  }

  team(botUsername: string, envOwnerId?: number): TeamResponse {
    const admins: AdminMember[] = this.all('SELECT * FROM admins ORDER BY added_at').map((r) => ({
      tgId: r.tg_id as number,
      name: r.name as string,
      username: (r.username as string | null) ?? null,
      label: (r.label as string | null) ?? null,
      permissions: JSON.parse(r.permissions as string) as AdminPermission[],
      addedAt: r.added_at as number,
    }));
    const invites: AdminInvite[] = this.all(
      'SELECT * FROM admin_invites WHERE used_by IS NULL AND expires_at > ? ORDER BY expires_at',
      Date.now(),
    ).map((r) => ({
      code: r.code as string,
      link: `https://t.me/${botUsername}?start=adm_${r.code as string}`,
      label: (r.label as string | null) ?? null,
      permissions: JSON.parse(r.permissions as string) as AdminPermission[],
      expiresAt: r.expires_at as number,
    }));
    return { owner: this.owner(envOwnerId), admins, invites };
  }

  createInvite(permissions: AdminPermission[], label: string | null, createdBy: number): { code: string; expiresAt: number } {
    const code = toBase64Url(crypto.getRandomValues(new Uint8Array(12)));
    const expiresAt = Date.now() + INVITE_TTL_MS;
    this.run(
      'INSERT INTO admin_invites (code, label, permissions, created_by, expires_at) VALUES (?, ?, ?, ?, ?)',
      code, label, JSON.stringify([...new Set(permissions)]), createdBy, expiresAt,
    );
    return { code, expiresAt };
  }

  revokeInvite(code: string): boolean {
    return this.run('DELETE FROM admin_invites WHERE code = ? AND used_by IS NULL', code) > 0;
  }

  acceptInvite(
    code: string,
    user: TgUser,
    envOwnerId?: number,
  ): { ok: true; permissions: AdminPermission[]; createdBy: number; label: string | null } | { ok: false; reason: string } {
    const r = this.first('SELECT * FROM admin_invites WHERE code = ?', code);
    if (!r || r.used_by !== null) return { ok: false, reason: 'Приглашение не найдено или уже использовано' };
    if ((r.expires_at as number) < Date.now()) return { ok: false, reason: 'Срок приглашения истёк — попросите новое' };
    if (this.owner(envOwnerId)?.tgId === user.id) return { ok: false, reason: 'Вы владелец — у вас уже есть все права' };
    const permissions = JSON.parse(r.permissions as string) as AdminPermission[];
    const name = [user.first_name, user.last_name].filter(Boolean).join(' ');
    this.ctx.storage.transactionSync(() => {
      this.run(
        'INSERT OR REPLACE INTO admins (tg_id, name, username, label, permissions, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        user.id, name, user.username ?? null, (r.label as string | null) ?? null, JSON.stringify(permissions), r.created_by as number, Date.now(),
      );
      this.run('UPDATE admin_invites SET used_by = ?, used_at = ? WHERE code = ?', user.id, Date.now(), code);
    });
    return { ok: true, permissions, createdBy: r.created_by as number, label: (r.label as string | null) ?? null };
  }

  setAdmin(tgId: number, permissions: AdminPermission[], label: string | null | undefined): boolean {
    const changed = label === undefined
      ? this.run('UPDATE admins SET permissions = ? WHERE tg_id = ?', JSON.stringify([...new Set(permissions)]), tgId)
      : this.run('UPDATE admins SET permissions = ?, label = ? WHERE tg_id = ?', JSON.stringify([...new Set(permissions)]), label, tgId);
    return changed > 0;
  }

  removeAdmin(tgId: number): boolean {
    return this.run('DELETE FROM admins WHERE tg_id = ?', tgId) > 0;
  }

  listBans(): UserBan[] {
    return this.all('SELECT tg_id, until FROM bans WHERE until > ? ORDER BY until', Date.now()).map((r) => ({
      tgId: r.tg_id as number,
      until: r.until as number,
    }));
  }

  unban(tgId: number): boolean {
    return this.run('DELETE FROM bans WHERE tg_id = ?', tgId) > 0;
  }

  /** Служебная сводка: сколько отмеченных в каждой зоне */
  presenceZones(): { zone: string; count: number }[] {
    return this.all('SELECT zone_key, COUNT(*) AS c FROM presence GROUP BY zone_key ORDER BY c DESC LIMIT 100').map((r) => ({
      zone: r.zone_key as string,
      count: r.c as number,
    }));
  }

  presenceZone(tgId: number): string | null {
    const r = this.first('SELECT zone_key FROM presence WHERE tg_id = ?', tgId);
    return r ? (r.zone_key as string) : null;
  }
}
