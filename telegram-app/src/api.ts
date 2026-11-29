// HTTP API Worker'а: карта и заведения. В демо-режиме fetch подменяется (mock.ts).
import type { BBox, PublicVenue, TgMapResponse, tgLocationSchema, venueReportSchema } from '@ryadom/shared';

type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

let fetcher: Fetcher = (input, init) => fetch(input, init);
let initData = '';

export function configureApi(opts: { initData: string; fetcher?: Fetcher }): void {
  initData = opts.initData;
  if (opts.fetcher) fetcher = opts.fetcher;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call(method: string, path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { 'X-Init-Data': initData };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res: Response;
  try {
    res = await fetcher(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, 'Нет связи с сервером');
  }
  if (!res.ok) {
    let message = `Ошибка сервера (${res.status})`;
    try {
      const j = (await res.json()) as { message?: string };
      if (j.message) message = j.message;
    } catch {
      /* не JSON */
    }
    throw new ApiError(res.status, message);
  }
  return res;
}

export type TgLocation = ReturnType<typeof tgLocationSchema.parse>;

export async function getMap(bbox: BBox): Promise<TgMapResponse> {
  const res = await call('GET', `/api/tg/map?bbox=${bbox.map((n) => n.toFixed(5)).join(',')}`);
  return (await res.json()) as TgMapResponse;
}

export async function putLocation(loc: TgLocation): Promise<void> {
  await call('PUT', '/api/tg/map/location', loc);
}

export async function deleteLocation(): Promise<void> {
  await call('DELETE', '/api/tg/map/location');
}

export type VenueReportReason = ReturnType<typeof venueReportSchema.parse>['reason'];

/**
 * Жалоба гостя на заведение. false — заведение уже скрыто (404): жаловаться не на что.
 * Остальные ошибки пробрасываются.
 */
export async function reportVenue(venueId: string, reason: VenueReportReason): Promise<boolean> {
  try {
    await call('POST', '/api/tg/venue-report', { venueId, reason });
    return true;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return false;
    throw e;
  }
}

export async function getVenue(id: string): Promise<PublicVenue> {
  const res = await call('GET', `/api/venues/${encodeURIComponent(id)}`);
  return (await res.json()) as PublicVenue;
}
