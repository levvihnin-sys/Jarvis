import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signInitData, type AuthResponse, type TgMapResponse, type Venue, type VenueStats } from '@ryadom/shared';
import { ADMIN_TG_ID, OWNER_USERNAME, api, BOT_TOKEN, makeUser, profile, sleep, startStand, TgClient, WEBHOOK_SECRET, type Stand } from './harness';
import type { TeamResponse } from '@ryadom/shared';

let stand: Stand;
const open: TgClient[] = [];

beforeAll(async () => {
  stand = await startStand();
}, 120_000);

afterAll(async () => {
  for (const c of open) c.ws?.terminate();
  await stand?.stop();
});

async function client(name: string, opts: ConstructorParameters<typeof TgClient>[2], extra: Parameters<typeof makeUser>[1] = {}) {
  const c = new TgClient(stand, makeUser(name, extra), opts);
  open.push(c);
  await c.open();
  return c;
}

const callsTo = (chatId: number) => stand.calls.filter((c) => c.method === 'sendMessage' && c.body.chat_id === chatId);

async function owner_(name = 'Owner') {
  return owner(name);
}

async function owner(name = 'Owner') {
  const user = makeUser(name);
  const initData = await signInitData({ user }, BOT_TOKEN);
  const r = await api<AuthResponse>(stand, 'POST', '/api/auth/telegram', { initData });
  expect(r.status).toBe(200);
  return { user, auth: { authorization: `Bearer ${r.body.token}` } };
}

const venueBody = {
  name: 'Кофейня «Зерно»',
  category: 'cafe',
  description: 'Настолки по пятницам',
  address: 'Тверская 1',
  lat: 55.7577,
  lon: 37.6136,
  published: true,
  inn: '7707083893',
  phone: '+7 999 123-45-67',
};

let adminAuth: Record<string, string> | null = null;
async function adminHeaders() {
  if (adminAuth) return adminAuth;
  // владелец закрепляется по OWNER_USERNAME при первом входе
  const initData = await signInitData({ user: { id: ADMIN_TG_ID, first_name: 'Владелец', username: OWNER_USERNAME } }, BOT_TOKEN);
  const r = await api<AuthResponse>(stand, 'POST', '/api/auth/telegram', { initData });
  expect(r.body.account.isAdmin).toBe(true);
  expect(r.body.account.role).toBe('owner');
  return (adminAuth = { authorization: `Bearer ${r.body.token}` });
}

async function approve(venueId: string) {
  const r = await api(stand, 'POST', `/api/admin/venues/${venueId}/status`, { status: 'verified', note: null }, await adminHeaders());
  expect(r.status).toBe(200);
}

describe('connection', () => {
  it('rejects forged initData with close code 4401', async () => {
    const c = new TgClient(stand, makeUser('Mallory'), { ip: '203.0.113.1', initData: 'user=%7B%22id%22%3A1%7D&auth_date=1&hash=' + '0'.repeat(64) });
    open.push(c);
    const err = c.next('error');
    await c.open();
    expect((await err).code).toBe('unauthorized');
    expect(await c.waitClose()).toBe(4401);
  });

  it('people on one network see each other by pseudonym only', async () => {
    const anna = await client('Anna', { ip: '203.0.113.10' });
    const wa = await anna.hello(profile('Аня', { interests: ['coffee', 'flirt'] }));
    expect(wa.peers).toEqual([]);
    expect(wa.zone.kind).toBe('network');
    expect(wa.botUsername).toBe('RyadomNow_bot');

    const boris = await client('Boris', { ip: '203.0.113.10' });
    const annaSees = anna.next('peer');
    const wb = await boris.hello(profile('Борис'));
    expect(wb.peers.map((p) => p.profile.nickname)).toEqual(['Аня']);
    const peerA = wb.peers[0]!;
    expect(peerA.id).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(JSON.stringify(wb)).not.toContain(String(anna.user.id));
    expect(JSON.stringify(wb)).not.toContain(anna.user.username!);
    expect(peerA.live).toBe(true);
    expect((await annaSees).peer.profile.nickname).toBe('Борис');

    const stranger = await client('Stranger', { ip: '198.51.100.10' });
    expect((await stranger.hello(profile('Чужой'))).peers).toEqual([]);
  });

  it('cellular users are isolated', async () => {
    const a = await client('CellA', { ip: '100.64.1.1', net: 'cellular' });
    await a.hello(profile('A'));
    const b = await client('CellB', { ip: '100.64.1.1', net: 'cellular' });
    const wb = await b.hello(profile('B'));
    expect(wb.peers).toEqual([]);
    expect(wb.zone.netType).toBe('cellular');
  });
});

describe('check-in', () => {
  it('stays visible after closing the app while the check-in lasts; "only while open" disappears', async () => {
    const ip = '203.0.113.20';
    const stay = await client('Stay', { ip });
    await stay.hello(profile('Остаюсь'), 60);
    const brief = await client('Brief', { ip });
    await brief.hello(profile('Ненадолго'), 0);
    const watcher = await client('Watcher', { ip });
    const w = await watcher.hello(profile('Смотрю'));
    expect(w.peers.map((p) => p.profile.nickname).sort()).toEqual(['Ненадолго', 'Остаюсь']);

    const offline = watcher.next('peer', (m) => m.peer.profile.nickname === 'Остаюсь' && !m.peer.live);
    await stay.close();
    expect((await offline).peer.until).toBeGreaterThan(Date.now());

    const gone = watcher.next('peer_left');
    await brief.close();
    await gone;

    const late = await client('Late', { ip });
    const wl = await late.hello(profile('Позже'));
    expect(wl.peers.map((p) => p.profile.nickname).sort()).toEqual(['Остаюсь', 'Смотрю']);
    expect(wl.peers.find((p) => p.profile.nickname === 'Остаюсь')?.live).toBe(false);
  });

  it('leave removes the check-in', async () => {
    const ip = '203.0.113.21';
    const a = await client('Leaver', { ip });
    await a.hello(profile('Ухожу'));
    const b = await client('Stayer', { ip });
    await b.hello(profile('Тут'));
    const left = b.next('peer_left');
    const ack = a.next('left');
    a.send({ t: 'leave' });
    await ack;
    await left;
  });
});

describe('waves and matches', () => {
  it('mutual like reveals Telegram contacts to both, via WS and the bot', async () => {
    const ip = '203.0.113.30';
    const a = await client('Liza', { ip });
    await a.hello(profile('Лиза'));
    const b = await client('Max', { ip });
    const peerForA = a.next('peer');
    const wb = await b.hello(profile('Макс'));
    const lizaPid = wb.peers[0]!.id;
    const maxPid = (await peerForA).peer.id;

    b.send({ t: 'like', to: lizaPid, on: true });
    expect((await b.next('me')).me.likes).toEqual([lizaPid]);
    await a.expectNo('match', 300); // симпатия тайная, пока не взаимна

    const matchA = a.next('match');
    const matchB = b.next('match');
    a.send({ t: 'like', to: maxPid, on: true });
    const [ma, mb] = await Promise.all([matchA, matchB]);
    expect(ma.match.contact.username).toBe(b.user.username);
    expect(mb.match.contact.username).toBe(a.user.username);
    await sleep(300);
    expect(callsTo(a.user.id).some((c) => String(c.body.text).includes('Взаимно') && String(c.body.text).includes(b.user.username!))).toBe(true);
    expect(callsTo(b.user.id).some((c) => String(c.body.text).includes(a.user.username!))).toBe(true);
  });

  it('wave: live → WS event; app closed → bot notification; cooldown', async () => {
    const ip = '203.0.113.31';
    const waver = await client('Waver', { ip });
    await waver.hello(profile('Вера', { gender: 'f' }));
    const target = await client('Target', { ip });
    const peerForWaver = waver.next('peer');
    const wt = await target.hello(profile('Тимур'), 60);
    const veraPid = wt.peers[0]!.id;
    const timurPid = (await peerForWaver).peer.id;

    const got = target.next('wave');
    waver.send({ t: 'wave', to: timurPid });
    expect((await got).nickname).toBe('Вера');

    const limited = waver.next('error', (m) => m.code === 'rate_limited');
    waver.send({ t: 'wave', to: timurPid });
    await limited;

    // Тимур закрыл приложение, но отмечен — Вера получает уведомление от бота при взмахе
    const offline = waver.next('peer', (m) => !m.peer.live);
    await target.close();
    await offline;
    const back = target.user;
    const third = await client('Third', { ip });
    await third.hello(profile('Тоня', { gender: 'f' }));
    third.send({ t: 'wave', to: timurPid });
    await sleep(500);
    const notes = callsTo(back.id);
    expect(notes.some((c) => String(c.body.text).includes('Тоня') && String(c.body.text).includes('помахала'))).toBe(true);
    expect(veraPid).toMatch(/^[A-Za-z0-9_-]{16}$/);
  });
});

describe('safety', () => {
  it('block hides both people from each other', async () => {
    const ip = '203.0.113.40';
    const a = await client('Blocker', { ip });
    await a.hello(profile('A'));
    const b = await client('Blocked', { ip });
    const peerForA = a.next('peer');
    const wb = await b.hello(profile('B'));
    const aPid = wb.peers[0]!.id;
    const bPid = (await peerForA).peer.id;
    const goneA = a.next('peer_left');
    const goneB = b.next('peer_left');
    a.send({ t: 'block', id: bPid, on: true });
    expect((await goneA).id).toBe(bPid);
    expect((await goneB).id).toBe(aPid);
  });

  it('reports from distinct people ban the account (threshold 2 in tests)', async () => {
    const ip = '203.0.113.41';
    const bad = await client('Spammer', { ip });
    await bad.hello(profile('Спам'));
    const r1 = await client('R1', { ip });
    const w1 = await r1.hello(profile('R1'));
    const r2 = await client('R2', { ip });
    await r2.hello(profile('R2'));
    const badPid = w1.peers.find((p) => p.profile.nickname === 'Спам')!.id;
    r1.send({ t: 'report', id: badPid, reason: 'spam' });
    await sleep(300);
    expect(bad.closeCode).toBeNull();
    r2.send({ t: 'report', id: badPid, reason: 'harassment' });
    expect(await bad.waitClose()).toBe(4403);
    const again = new TgClient(stand, bad.user, { ip });
    open.push(again);
    const err = again.next('error');
    await again.open();
    expect((await err).code).toBe('banned');
  });
});

describe('venues', () => {
  it('cabinet via Telegram login; QR and venue Wi‑Fi land in the same zone; events reach guests live', async () => {
    const { auth } = await owner();
    expect((await api(stand, 'POST', '/api/auth/login', { email: 'a@b.c', password: '12345678' })).status).toBe(400);
    const v = await api<Venue>(stand, 'POST', '/api/cabinet/venues', venueBody, auth);
    expect(v.status).toBe(201);
    const venueId = v.body.id;
    await approve(venueId);

    const qrGuest = await client('QrGuest', { ip: '198.51.100.50', qr: venueId });
    const wq = await qrGuest.hello(profile('По QR'));
    expect(wq.zone.kind).toBe('venue');
    expect(wq.zone.via).toBe('qr');
    expect(wq.zone.venue?.name).toBe('Кофейня «Зерно»');

    // QR из start_param initData работает так же
    const startGuest = await client('StartGuest', { ip: '198.51.100.51', startParam: `v_${venueId}` });
    expect((await startGuest.hello(profile('Через ссылку'))).zone.venue?.id).toBe(venueId);

    const net = await api(stand, 'POST', `/api/cabinet/venues/${venueId}/networks`, { ssid: null, address: null }, { ...auth, 'x-test-ip': '203.0.113.50' });
    expect(net.status).toBe(201);
    const wifiGuest = await client('WifiGuest', { ip: '203.0.113.50' });
    const ww = await wifiGuest.hello(profile('По Wi‑Fi'));
    expect(ww.zone.via).toBe('network');
    expect(ww.zone.venue?.id).toBe(venueId);
    expect(ww.peers.map((p) => p.profile.nickname).sort()).toEqual(['По QR', 'Через ссылку']);
    expect(ww.peers.find((p) => p.profile.nickname === 'По QR')?.via).toBe('qr');

    const zoneUpdate = qrGuest.next('zone', (m) => (m.zone.venue?.events.length ?? 0) > 0);
    const now = Date.now();
    const ev = await api(stand, 'POST', `/api/cabinet/venues/${venueId}/events`, {
      title: 'Турнир по Каркассону', description: '', startsAt: now + 3600e3, endsAt: now + 7200e3, interests: ['play'],
    }, auth);
    expect(ev.status).toBe(201);
    expect((await zoneUpdate).zone.venue?.events[0]?.title).toBe('Турнир по Каркассону');

    const stats = await api<VenueStats>(stand, 'GET', `/api/cabinet/venues/${venueId}/stats`, undefined, auth);
    expect(stats.body.online).toBe(3);
    expect(stats.body.interests).toEqual({ chat: 3 });

    const unknown = new TgClient(stand, makeUser('Lost'), { ip: '198.51.100.52', qr: 'NoSuchVenue123' });
    open.push(unknown);
    const err = unknown.next('error');
    await unknown.open();
    expect((await err).code).toBe('unknown_venue');
    expect(await unknown.waitClose()).toBe(4404);
  });

  it('cabinet isolates owners and requires a session', async () => {
    expect((await api(stand, 'GET', '/api/cabinet/venues')).status).toBe(401);
    const a = await owner('OwnerA');
    const b = await owner('OwnerB');
    const v = await api<Venue>(stand, 'POST', '/api/cabinet/venues', { ...venueBody, name: 'Только моё' }, a.auth);
    expect((await api(stand, 'GET', `/api/cabinet/venues/${v.body.id}`, undefined, b.auth)).status).toBe(404);
    await approve(v.body.id);
    expect((await api(stand, 'GET', `/api/venues/${v.body.id}`)).status).toBe(200);
  });
});

describe('map', () => {
  it('people are visible only to those who share themselves, with coarse location', async () => {
    const u1 = makeUser('MapOne');
    const u2 = makeUser('MapTwo');
    const h1 = { 'x-init-data': await signInitData({ user: u1 }, BOT_TOKEN) };
    const h2 = { 'x-init-data': await signInitData({ user: u2 }, BOT_TOKEN) };
    const card = { nickname: 'Карта', avatar: { emoji: '🦊', color: '#ff8800' }, interests: ['walk'] };
    const bbox = '/api/tg/map?bbox=37.5,55.7,37.7,55.8';

    expect((await api(stand, 'GET', bbox)).status).toBe(401);
    expect((await api(stand, 'PUT', '/api/tg/map/location', { lat: 55.751244, lon: 37.618423, precision: 'block', card }, h1)).status).toBe(204);
    const notSharing = await api<TgMapResponse>(stand, 'GET', bbox, undefined, h2);
    expect(notSharing.body).toMatchObject({ sharing: false, people: [] });

    await api(stand, 'PUT', '/api/tg/map/location', { lat: 55.76, lon: 37.62, precision: 'area', card: { ...card, nickname: 'Второй' } }, h2);
    const sharing = await api<TgMapResponse>(stand, 'GET', bbox, undefined, h2);
    expect(sharing.body.sharing).toBe(true);
    expect(sharing.body.people.map((p) => p.nickname)).toEqual(['Карта']);
    expect(sharing.body.people[0]!.lat).not.toBe(55.751244);

    await api(stand, 'DELETE', '/api/tg/map/location', undefined, h1);
    expect((await api<TgMapResponse>(stand, 'GET', bbox, undefined, h2)).body.people).toEqual([]);
  });
});

describe('bot', () => {
  it('webhook checks the secret and answers /start with a Mini App button', async () => {
    const update = { message: { chat: { id: 555, type: 'private' }, from: { id: 555 }, text: '/start' } };
    expect((await api(stand, 'POST', '/api/tg/webhook', update)).status).toBe(403);
    const ok = await api(stand, 'POST', '/api/tg/webhook', update, { 'x-telegram-bot-api-secret-token': WEBHOOK_SECRET });
    expect(ok.status).toBe(200);
    const msg = callsTo(555).at(-1)!;
    expect(String(msg.body.text)).toContain('Рядом');
    const markup = msg.body.reply_markup as { inline_keyboard: { web_app?: { url: string } }[][] };
    expect(markup.inline_keyboard[0]![0]!.web_app?.url).toBe(stand.url);
  });

  it('/leave removes the check-in from the zone', async () => {
    const ip = '203.0.113.60';
    const a = await client('BotLeaver', { ip });
    await a.hello(profile('Через бота'), 60);
    const b = await client('BotWatcher', { ip });
    await b.hello(profile('Наблюдаю'));
    const gone = b.next('peer_left');
    const left = a.next('left');
    await api(stand, 'POST', '/api/tg/webhook', { message: { chat: { id: a.user.id, type: 'private' }, from: { id: a.user.id }, text: '/leave' } }, {
      'x-telegram-bot-api-secret-token': WEBHOOK_SECRET,
    });
    await Promise.all([gone, left]);
    expect(String(callsTo(a.user.id).at(-1)?.body.text)).toContain('Отметка снята');
  });

  it('setup registers webhook, commands and the menu button', async () => {
    expect((await api(stand, 'GET', '/api/tg/setup?key=wrong')).status).toBe(403);
    const before = stand.calls.length;
    const r = await api<{ ok: boolean }>(stand, 'GET', `/api/tg/setup?key=${WEBHOOK_SECRET}`);
    expect(r.body.ok).toBe(true);
    const methods = stand.calls.slice(before).map((c) => c.method);
    expect(methods).toEqual(['setWebhook', 'setMyCommands', 'setChatMenuButton']);
    expect(stand.calls[before]!.body).toMatchObject({ url: `${stand.url}/api/tg/webhook`, secret_token: WEBHOOK_SECRET });
  });
});

describe('moderation', () => {
  it('a new venue is hidden until an admin approves it; admins get a card with buttons', async () => {
    const { auth, user } = await owner('Newcomer');
    const noInn = await api<{ issues: { path: string }[] }>(stand, 'POST', '/api/cabinet/venues', { ...venueBody, inn: null, phone: null }, auth);
    expect(noInn.status).toBe(400);
    expect(noInn.body.issues.map((i) => i.path).sort()).toEqual(['inn', 'phone']);
    const badInn = await api(stand, 'POST', '/api/cabinet/venues', { ...venueBody, inn: '1234567890' }, auth);
    expect(badInn.status).toBe(400);

    const before = stand.calls.length;
    const v = await api<Venue>(stand, 'POST', '/api/cabinet/venues', { ...venueBody, name: 'Бар «Новый»' }, auth);
    expect(v.status).toBe(201);
    expect(v.body.moderation?.status).toBe('pending');
    await sleep(300);
    const card = stand.calls.slice(before).find((c) => c.method === 'sendMessage' && c.body.chat_id === ADMIN_TG_ID);
    expect(String(card?.body.text)).toContain('Бар «Новый»');
    expect(String(card?.body.text)).toContain('7707083893');
    expect(JSON.stringify(card?.body.reply_markup)).toContain(`v:ok:${v.body.id}`);

    // скрыто: QR не пускает, в публичном API нет
    const qr = new TgClient(stand, makeUser('Early'), { ip: '198.51.100.70', qr: v.body.id });
    open.push(qr);
    const err = qr.next('error');
    await qr.open();
    expect((await err).code).toBe('unknown_venue');
    expect((await api(stand, 'GET', `/api/venues/${v.body.id}`)).status).toBe(404);

    // не-админ не может модерировать
    expect((await api(stand, 'POST', `/api/admin/venues/${v.body.id}/status`, { status: 'verified', note: null }, auth)).status).toBe(403);
    expect((await api(stand, 'GET', '/api/admin/venues', undefined, auth)).status).toBe(403);

    // админ подтверждает кнопкой в боте → владельцу приходит уведомление
    const cb = {
      callback_query: { id: 'cb1', from: { id: ADMIN_TG_ID, username: 'ryadom_admin' }, data: `v:ok:${v.body.id}`, message: { chat: { id: ADMIN_TG_ID }, message_id: 7 } },
    };
    const mark = stand.calls.length;
    expect((await api(stand, 'POST', '/api/tg/webhook', cb, { 'x-telegram-bot-api-secret-token': WEBHOOK_SECRET })).status).toBe(200);
    expect((await api(stand, 'GET', `/api/venues/${v.body.id}`)).status).toBe(200);
    const after = stand.calls.slice(mark);
    expect(after.some((c) => c.method === 'sendMessage' && c.body.chat_id === user.id && String(c.body.text).includes('подтверждено'))).toBe(true);
    expect(after.some((c) => c.method === 'editMessageText' && String(c.body.text).includes('Подтверждено'))).toBe(true);

    // чужой не может нажать кнопку модератора
    const fake = { callback_query: { ...cb.callback_query, id: 'cb2', from: { id: user.id }, data: `v:nr:${v.body.id}:fake` } };
    await api(stand, 'POST', '/api/tg/webhook', fake, { 'x-telegram-bot-api-secret-token': WEBHOOK_SECRET });
    expect((await api(stand, 'GET', `/api/venues/${v.body.id}`)).status).toBe(200);
  });

  it('renaming a verified venue sends it back to review; rejection reaches the owner', async () => {
    const { auth, user } = await owner('Renamer');
    const v = await api<Venue>(stand, 'POST', '/api/cabinet/venues', { ...venueBody, name: 'Кафе «Старое»' }, auth);
    await approve(v.body.id);
    const desc = await api<Venue>(stand, 'PUT', `/api/cabinet/venues/${v.body.id}`, { ...venueBody, name: 'Кафе «Старое»', description: 'Новое описание' }, auth);
    expect(desc.body.moderation?.status).toBe('verified');
    const renamed = await api<Venue>(stand, 'PUT', `/api/cabinet/venues/${v.body.id}`, { ...venueBody, name: 'Starbucks' }, auth);
    expect(renamed.body.moderation?.status).toBe('pending');
    expect((await api(stand, 'GET', `/api/venues/${v.body.id}`)).status).toBe(404);

    const mark = stand.calls.length;
    const r = await api(stand, 'POST', `/api/admin/venues/${v.body.id}/status`, { status: 'rejected', note: 'Похоже на фейк или мошенничество' }, await adminHeaders());
    expect(r.status).toBe(200);
    await sleep(200);
    expect(stand.calls.slice(mark).some((c) => c.body.chat_id === user.id && String(c.body.text).includes('не прошло проверку'))).toBe(true);
    const mine = await api<{ venues: Venue[] }>(stand, 'GET', '/api/cabinet/venues', undefined, auth);
    expect(mine.body.venues.find((x) => x.id === v.body.id)?.moderation).toMatchObject({ status: 'rejected', note: 'Похоже на фейк или мошенничество' });
  });

  it('owners can bind only the network they are on; admins may enter an address', async () => {
    const { auth } = await owner('Binder');
    const v = await api<Venue>(stand, 'POST', '/api/cabinet/venues', { ...venueBody, name: 'Зал «Пульс»' }, auth);
    const manual = await api<{ error: string }>(stand, 'POST', `/api/cabinet/venues/${v.body.id}/networks`, { ssid: null, address: '203.0.113.99' }, auth);
    expect(manual.status).toBe(403);
    expect(manual.body.error).toBe('current_network_only');
    const current = await api(stand, 'POST', `/api/cabinet/venues/${v.body.id}/networks`, { ssid: null, address: null }, { ...auth, 'x-test-ip': '203.0.113.98' });
    expect(current.status).toBe(201);
    const list = await api<{ venues: { id: string; networks: { addressLabel: string }[] }[] }>(stand, 'GET', '/api/admin/venues?status=pending', undefined, await adminHeaders());
    expect(list.body.venues.find((x) => x.id === v.body.id)?.networks[0]?.addressLabel).toBe('203.0.113.98');
  });

  it('guest reports hide a venue until it is re-checked', async () => {
    const { auth } = await owner('Reported');
    const v = await api<Venue>(stand, 'POST', '/api/cabinet/venues', { ...venueBody, name: 'Фейк «Вечеринка»' }, auth);
    await approve(v.body.id);
    const report = async (name: string) => {
      const initData = await signInitData({ user: makeUser(name) }, BOT_TOKEN);
      return api(stand, 'POST', '/api/tg/venue-report', { venueId: v.body.id, reason: 'scam' }, { 'x-init-data': initData });
    };
    expect((await report('G1')).status).toBe(204);
    expect((await api(stand, 'GET', `/api/venues/${v.body.id}`)).status).toBe(200);
    const mark = stand.calls.length;
    expect((await report('G2')).status).toBe(204);
    expect((await api(stand, 'GET', `/api/venues/${v.body.id}`)).status).toBe(404);
    await sleep(300);
    expect(stand.calls.slice(mark).some((c) => c.body.chat_id === ADMIN_TG_ID && String(c.body.text).includes('жалобам'))).toBe(true);
  });

  it('/whoami tells the Telegram ID, /admin is only for admins', async () => {
    const send = (id: number, text: string) =>
      api(stand, 'POST', '/api/tg/webhook', { message: { chat: { id, type: 'private' }, from: { id }, text } }, { 'x-telegram-bot-api-secret-token': WEBHOOK_SECRET });
    await send(777, '/whoami');
    expect(String(callsTo(777).at(-1)?.body.text)).toContain('777');
    await send(777, '/admin');
    expect(String(callsTo(777).at(-1)?.body.text)).toContain('только администраторам');
    await adminHeaders();
    await send(ADMIN_TG_ID, '/admin');
    expect(JSON.stringify(callsTo(ADMIN_TG_ID).at(-1)?.body.reply_markup)).toContain('/cabinet/#/admin');
  });
});

describe('admin team', () => {
  const hook = (from: { id: number; first_name: string; username?: string }, text: string) =>
    api(stand, 'POST', '/api/tg/webhook', { message: { chat: { id: from.id, type: 'private' }, from, text } }, { 'x-telegram-bot-api-secret-token': WEBHOOK_SECRET });
  async function login(user: { id: number; first_name: string; username?: string }) {
    const r = await api<AuthResponse>(stand, 'POST', '/api/auth/telegram', { initData: await signInitData({ user }, BOT_TOKEN) });
    return { account: r.body.account, auth: { authorization: `Bearer ${r.body.token}` } };
  }

  it('someone else with a different username does not become owner; owner survives a username change', async () => {
    const impostor = await login({ id: 5555, first_name: 'Самозванец', username: 'not_the_owner' });
    expect(impostor.account.role).toBeNull();
    expect((await api(stand, 'GET', '/api/admin/team', undefined, impostor.auth)).status).toBe(403);
    await adminHeaders();
    const renamed = await login({ id: ADMIN_TG_ID, first_name: 'Владелец', username: 'new_name_2026' });
    expect(renamed.account.role).toBe('owner');
    // а новый человек со старым username владельцем не станет
    const taker = await login({ id: 6666, first_name: 'Захватчик', username: OWNER_USERNAME });
    expect(taker.account.role).toBeNull();
  });

  it('owner invites a moderator by link; permissions are enforced; owner can change and revoke them', async () => {
    const owner = await adminHeaders();
    const created = await api<TeamResponse>(stand, 'POST', '/api/admin/invites', { permissions: ['venues.review'], label: 'Аня, Москва' }, owner);
    expect(created.status).toBe(201);
    const invite = created.body.invites.at(-1)!;
    expect(invite.link).toMatch(/^https:\/\/t\.me\/RyadomNow_bot\?start=adm_[A-Za-z0-9_-]+$/);

    const mod = { id: 7001, first_name: 'Аня', username: 'anya_mod' };
    const mark = stand.calls.length;
    await hook(mod, `/start adm_${invite.code}`);
    await sleep(200);
    const after = stand.calls.slice(mark);
    expect(after.some((c) => c.body.chat_id === mod.id && String(c.body.text).includes('назначены администратором'))).toBe(true);
    expect(after.some((c) => c.body.chat_id === ADMIN_TG_ID && String(c.body.text).includes('принял'))).toBe(true);

    // повторно ссылкой не воспользоваться
    await hook({ id: 7002, first_name: 'Борис' }, `/start adm_${invite.code}`);
    expect(String(callsTo(7002).at(-1)?.body.text)).toContain('уже использовано');

    const m = await login(mod);
    expect(m.account).toMatchObject({ role: 'admin', isAdmin: true, permissions: ['venues.review'] });

    // модератор проверяет заявки, но не блокирует, не управляет командой и банами
    const { auth: ownerAuth } = await owner_('TeamVenueOwner');
    const v = await api<Venue>(stand, 'POST', '/api/cabinet/venues', { ...venueBody, name: 'Кафе «Команда»' }, ownerAuth);
    expect((await api(stand, 'POST', `/api/admin/venues/${v.body.id}/status`, { status: 'verified', note: null }, m.auth)).status).toBe(200);
    expect((await api(stand, 'POST', `/api/admin/venues/${v.body.id}/status`, { status: 'suspended', note: 'тест' }, m.auth)).status).toBe(403);
    expect((await api(stand, 'GET', '/api/admin/team', undefined, m.auth)).status).toBe(403);
    expect((await api(stand, 'POST', '/api/admin/invites', { permissions: ['venues.review'] }, m.auth)).status).toBe(403);
    expect((await api(stand, 'GET', '/api/admin/bans', undefined, m.auth)).status).toBe(403);

    // модератору приходят карточки новых заявок
    const mark2 = stand.calls.length;
    await api<Venue>(stand, 'POST', '/api/cabinet/venues', { ...venueBody, name: 'Кафе «Вторая заявка»' }, ownerAuth);
    await sleep(300);
    expect(stand.calls.slice(mark2).some((c) => c.body.chat_id === mod.id && String(c.body.text).includes('Вторая заявка'))).toBe(true);

    // владелец расширяет права → теперь можно блокировать
    expect((await api(stand, 'PUT', `/api/admin/team/${mod.id}`, { permissions: ['venues.review', 'venues.suspend'] }, owner)).status).toBe(200);
    expect((await api(stand, 'POST', `/api/admin/venues/${v.body.id}/status`, { status: 'suspended', note: 'тест' }, m.auth)).status).toBe(200);

    // и снимает администратора
    const team = await api<TeamResponse>(stand, 'GET', '/api/admin/team', undefined, owner);
    expect(team.body.admins.find((a) => a.tgId === mod.id)?.label).toBe('Аня, Москва');
    expect(team.body.owner?.tgId).toBe(ADMIN_TG_ID);
    expect((await api(stand, 'DELETE', `/api/admin/team/${mod.id}`, undefined, owner)).status).toBe(204);
    expect((await api(stand, 'GET', '/api/admin/venues', undefined, m.auth)).status).toBe(403);
  });

  it('a senior moderator can lift user bans', async () => {
    const owner = await adminHeaders();
    const created = await api<TeamResponse>(stand, 'POST', '/api/admin/invites', { permissions: ['users.bans'] }, owner);
    const senior = { id: 7101, first_name: 'Сергей', username: 'senior_mod' };
    await hook(senior, `/start adm_${created.body.invites.at(-1)!.code}`);
    const s = await login(senior);
    const bans = await api<{ bans: { tgId: number }[] }>(stand, 'GET', '/api/admin/bans', undefined, s.auth);
    expect(bans.status).toBe(200);
    const banned = bans.body.bans[0];
    expect(banned).toBeDefined(); // забаненный в тесте «reports … ban the account»
    expect((await api(stand, 'DELETE', `/api/admin/bans/${banned!.tgId}`, undefined, s.auth)).status).toBe(204);
    const after = await api<{ bans: { tgId: number }[] }>(stand, 'GET', '/api/admin/bans', undefined, s.auth);
    expect(after.body.bans.some((b) => b.tgId === banned!.tgId)).toBe(false);
  });
});

describe('VPN and geolocation fallback', () => {
  const VPN = 'DigitalOcean, LLC';

  it('VPN users without location are isolated: a VPN exit is shared by strangers', async () => {
    const a = await client('VpnA', { ip: '159.89.1.1', asorg: VPN });
    const wa = await a.hello(profile('VPN А'));
    expect(wa.zone.vpnSuspected).toBe(true);
    const b = await client('VpnB', { ip: '159.89.1.1', asorg: VPN });
    expect((await b.hello(profile('VPN Б'))).peers).toEqual([]);
  });

  it('with location, VPN users within 150 m see each other; farther away they do not', async () => {
    const a = await client('GeoA', { ip: '159.89.2.1', asorg: VPN, loc: '59.93428,30.33510' });
    const wa = await a.hello(profile('Гео А'));
    expect(wa.zone).toMatchObject({ kind: 'geo', via: 'geo', radiusM: 150, vpnSuspected: true });
    // другой VPN-сервер, ~60 м
    const b = await client('GeoB', { ip: '185.12.9.9', asorg: 'M247 Europe SRL', loc: '59.93470,30.33560' });
    const seen = a.next('peer');
    expect((await b.hello(profile('Гео Б'))).peers.map((p) => p.profile.nickname)).toEqual(['Гео А']);
    expect((await seen).peer.via).toBe('geo');
    // в той же ячейке, но ~400 м — не виден
    const far = await client('GeoFar', { ip: '185.12.9.10', asorg: VPN, loc: '59.93600,30.34200' });
    const wf = await far.hello(profile('Далеко'));
    expect(wf.peers.map((p) => p.profile.nickname)).not.toContain('Гео А');
  });

  it('near a verified venue a VPN user joins the venue zone together with its Wi‑Fi guests', async () => {
    const { auth } = await owner('GeoVenueOwner');
    const v = await api<Venue>(stand, 'POST', '/api/cabinet/venues', { ...venueBody, name: 'Кафе «Рядом с VPN»', lat: 55.7000, lon: 37.5000 }, auth);
    await approve(v.body.id);
    await api(stand, 'POST', `/api/cabinet/venues/${v.body.id}/networks`, { ssid: null, address: null }, { ...auth, 'x-test-ip': '203.0.113.80' });
    const wifi = await client('WifiNoVpn', { ip: '203.0.113.80' });
    await wifi.hello(profile('По Wi‑Fi'));
    const vpn = await client('VpnNearVenue', { ip: '159.89.3.1', asorg: VPN, loc: '55.70030,37.50040' });
    const w = await vpn.hello(profile('С VPN'));
    expect(w.zone).toMatchObject({ kind: 'venue', via: 'geo', vpnSuspected: true });
    expect(w.zone.venue?.id).toBe(v.body.id);
    expect(w.peers.map((p) => p.profile.nickname)).toEqual(['По Wi‑Fi']);
  });

  it('without VPN the location is not used — the Wi‑Fi network decides', async () => {
    const a = await client('PlainA', { ip: '203.0.113.90', loc: '59.93428,30.33510' });
    const wa = await a.hello(profile('Обычный'));
    expect(wa.zone).toMatchObject({ kind: 'network', via: 'network', vpnSuspected: false });
  });
});
