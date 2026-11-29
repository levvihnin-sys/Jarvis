// Люди на карте (только кто сам включил). Огрублённые координаты живут 30 минут.
import { DurableObject } from 'cloudflare:workers';
import { coarsenLocation, type Avatar, type BBox, type InterestId, type Precision, type TgMapPerson } from '@ryadom/shared';
import type { Env } from './env';

export const MAP_TTL_MS = 30 * 60 * 1000;

export interface MapCard {
  nickname: string;
  avatar: Avatar;
  interests: InterestId[];
  status?: string;
}

export class MapDO extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS people (
      pid TEXT PRIMARY KEY, card TEXT NOT NULL, lat REAL NOT NULL, lon REAL NOT NULL,
      precision TEXT NOT NULL, until INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS people_geo ON people(lat, lon);`);
  }

  put(pid: string, lat: number, lon: number, precision: Precision, card: MapCard): void {
    const c = coarsenLocation(lat, lon, precision); // повторно — точных координат не храним
    this.sql.exec(
      'INSERT OR REPLACE INTO people (pid, card, lat, lon, precision, until) VALUES (?, ?, ?, ?, ?, ?)',
      pid, JSON.stringify(card), c.lat, c.lon, precision, Date.now() + MAP_TTL_MS,
    );
  }

  remove(pid: string): void {
    this.sql.exec('DELETE FROM people WHERE pid = ?', pid);
  }

  isSharing(pid: string): boolean {
    return this.sql.exec('SELECT 1 FROM people WHERE pid = ? AND until > ?', pid, Date.now()).toArray().length > 0;
  }

  query([minLon, minLat, maxLon, maxLat]: BBox, viewer: string): TgMapPerson[] {
    this.sql.exec('DELETE FROM people WHERE until <= ?', Date.now());
    return this.sql
      .exec(
        'SELECT * FROM people WHERE pid != ? AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ? LIMIT 300',
        viewer, minLat, maxLat, minLon, maxLon,
      )
      .toArray()
      .map((r) => {
        const card = JSON.parse(r.card as string) as MapCard;
        return {
          id: r.pid as string,
          nickname: card.nickname,
          avatar: card.avatar,
          interests: card.interests,
          status: card.status,
          lat: r.lat as number,
          lon: r.lon as number,
          precision: r.precision as Precision,
        };
      });
  }
}
