import { useState, type ReactNode } from 'react';
import {
  CHECKIN_OPTIONS,
  GEO_RADIUS_M,
  VENUE_CATEGORIES,
  venueCategoryLabel,
  type InterestId,
  type TgMatch,
  type TgMe,
  type TgPeer,
  type TgZone,
  type VenueEvent,
} from '@ryadom/shared';
import { reconnect, rejoin, answerWifi, leave, send, type ConnState, type GeoState } from '../connection';
import { clock, duration, eventTime, interestLabel, people, useNow } from '../format';
import { openLocationSettings } from '../location';
import { enableGeoSearch, scanVenueQr, setTab, toast } from '../state';
import { canScanQr, haptics, openTelegramLink, tg } from '../telegram';
import { Avatar, Button, Chip } from './ui';

export function categoryEmoji(id: string): string {
  return VENUE_CATEGORIES.find((c) => c.id === id)?.emoji ?? '📍';
}

// ── Шапка зоны ──────────────────────────────────────────────────────────────

export function ZoneHeader({ state, count, onVenue }: { state: ConnState; count: number; onVenue: () => void }) {
  const { status, zone, reason, stopCode } = state;
  const now = useNow(1000);
  let emoji = '⏳';
  let title = 'Подключаемся…';
  let subtitle: string | null = 'Ищем людей рядом';
  let action: ReactNode = null;
  let clickable = false;
  let badge: string | null = null;
  let footer: string | null = null;

  if (status === 'connecting' && state.geo === 'locating') {
    emoji = '📍';
    subtitle = 'Определяем геопозицию…';
  } else if (status === 'retrying') {
    emoji = '⚠️';
    title = 'Нет связи';
    const sec = state.retryAt ? Math.max(0, Math.ceil((state.retryAt - now) / 1000)) : 0;
    subtitle = sec > 0 ? `Повторим через ${sec} с` : 'Подключаемся снова…';
    action = (
      <Button kind="on-accent" size="small" onClick={reconnect}>
        Повторить
      </Button>
    );
  } else if (status === 'stopped') {
    emoji = stopCode === 4409 ? '📱' : '⛔';
    title = stopCode === 4401 ? 'Сессия устарела' : stopCode === 4403 ? 'Доступ ограничен' : stopCode === 4409 ? 'Открыто в другом месте' : 'Не удалось подключиться';
    subtitle = reason;
    if (stopCode === 4409) {
      action = (
        <Button kind="on-accent" size="small" onClick={rejoin}>
          Подключиться здесь
        </Button>
      );
    } else if (stopCode === 4401) {
      action = (
        <Button kind="on-accent" size="small" onClick={() => tg().close()}>
          Закрыть
        </Button>
      );
    }
  } else if (status === 'left') {
    emoji = '👋';
    title = 'Вы ушли';
    subtitle = 'Вас больше не видно в этом месте, и вы не видите людей.';
    action = (
      <Button kind="on-accent" size="small" onClick={rejoin}>
        Отметиться снова
      </Button>
    );
  } else if (status === 'no_wifi' || status === 'ask_wifi') {
    emoji = '📶';
    title = 'Нужна Wi‑Fi этого места';
    subtitle = 'Людей рядом видно в Wi‑Fi сети кафе, поезда или зала — или по QR-коду заведения.';
    if (status === 'no_wifi') {
      action = (
        <div className="zone-actions">
          <Button kind="on-accent" size="small" onClick={() => answerWifi(true)}>
            Я уже в Wi‑Fi
          </Button>
          <Button kind="on-accent" size="small" onClick={() => setTab('map')}>
            Открыть карту
          </Button>
        </div>
      );
    }
  } else if (status === 'online' && zone) {
    if (zone.kind === 'network' && zone.vpnSuspected) {
      emoji = '🛡️';
      title = 'Вас пока никто не видит';
      subtitle = 'Через VPN не понять, в какой вы Wi‑Fi сети';
    } else if (zone.kind === 'network' && zone.netType === 'cellular') {
      emoji = '📱';
      title = 'Мобильный интернет';
      subtitle = 'Подключитесь к Wi‑Fi или отсканируйте QR заведения — и увидите людей рядом.';
    } else if (zone.kind === 'geo') {
      emoji = '📍';
      title = 'Рядом с вами';
      subtitle = `Люди в радиусе ~${zone.radiusM ?? GEO_RADIUS_M} м · по геолокации`;
      footer = count === 0 ? 'Пока никого рядом' : `Рядом: ${people(count)}`;
    } else if (zone.venue) {
      emoji = categoryEmoji(zone.venue.category);
      title = zone.venue.name;
      subtitle = [venueCategoryLabel(zone.venue.category).replace(/^\S+\s/, ''), zone.venue.address].filter(Boolean).join(' · ');
      clickable = true;
      footer = count === 0 ? 'Пока никого рядом' : `Рядом: ${people(count)}`;
    } else {
      emoji = '📶';
      title = 'Ваша Wi‑Fi сеть';
      subtitle = 'Видны люди, подключённые к той же сети';
      footer = count === 0 ? 'Пока никого рядом' : `Рядом: ${people(count)}`;
    }
    if (zone.via === 'qr') badge = 'по QR';
    else if (zone.via === 'geo' && zone.kind === 'venue') badge = 'по геолокации';
  }

  const body = (
    <>
      <div className="zone-row">
        <span className="zone-emoji" aria-hidden>
          {emoji}
        </span>
        <div className="zone-text">
          <div className="zone-title-row">
            <h1 className="zone-title">{title}</h1>
            {badge ? <span className="badge badge-on-accent">{badge}</span> : null}
          </div>
          {subtitle ? <div className="zone-sub">{subtitle}</div> : null}
        </div>
        {clickable ? (
          <span className="zone-chevron" aria-hidden>
            ›
          </span>
        ) : null}
      </div>
      {footer ? <div className="zone-footer">{footer}</div> : null}
    </>
  );

  return (
    <section className="zone">
      {clickable ? (
        <button type="button" className="zone-tap" onClick={onVenue} aria-label={`О месте: ${title}`}>
          {body}
        </button>
      ) : (
        body
      )}
      {action ? <div className="zone-action">{action}</div> : null}
    </section>
  );
}

// ── Если по Wi‑Fi не найти: VPN, мобильная сеть ──────────────────────────────

function QrButton({ kind = 'primary' }: { kind?: 'primary' | 'secondary' }) {
  return (
    <Button kind={kind} size="small" block onClick={() => void scanVenueQr()}>
      📷 Сканировать QR заведения
    </Button>
  );
}

function GeoButton({ kind = 'secondary' }: { kind?: 'primary' | 'secondary' }) {
  return (
    <Button kind={kind} size="small" block onClick={() => void enableGeoSearch()}>
      📍 Искать по геолокации
    </Button>
  );
}

/** Настройка «по геолокации» включена, а зона всё ещё не «рядом» — объясняем почему. */
export function GeoNote({ geo, canOpenSettings }: { geo: GeoState; canOpenSettings: boolean }) {
  if (geo === 'off') return null;
  if (geo === 'locating') return <div className="note help-note">📍 Определяем геопозицию…</div>;
  const denied = geo === 'denied';
  return (
    <div className="note help-note">
      <div>
        {denied
          ? 'Поиск по геолокации включён, но нет доступа к геопозиции. Разрешите его Telegram — и найдём людей рядом.'
          : geo === 'ok'
            ? 'Поиск по геолокации включён, но найти вас по ней не получилось.'
            : 'Поиск по геолокации включён, но геопозицию получить не удалось.'}
      </div>
      {denied && canOpenSettings ? (
        <Button kind="secondary" size="small" onClick={openLocationSettings}>
          Открыть настройки
        </Button>
      ) : (
        <Button kind="secondary" size="small" onClick={reconnect}>
          Попробовать снова
        </Button>
      )}
    </div>
  );
}

/** Подсказка на «Здесь», когда сервер считает, что включён VPN. */
export function VpnHint({ zone, geoOn, geo, geoCanOpenSettings }: { zone: TgZone; geoOn: boolean; geo: GeoState; geoCanOpenSettings: boolean }) {
  const qr = canScanQr();
  if (zone.kind === 'geo') {
    // уже нашли людей по геолокации — QR даст зону заведения
    if (!qr) return null;
    return (
      <section className="card help-card">
        <div className="help-row">
          <span className="help-emoji" aria-hidden>
            🛡️
          </span>
          <p className="help-text">
            Включён VPN, поэтому ищем по геолокации. Есть QR-код «Рядом» на столике? Отсканируйте — попадёте в зону заведения.
          </p>
        </div>
        <QrButton kind="secondary" />
      </section>
    );
  }
  const offerGeo = !geoOn;
  const hasActions = qr || offerGeo;
  return (
    <section className="card help-card help-warning" aria-label="Включён VPN">
      <div className="help-row">
        <span className="help-emoji" aria-hidden>
          🛡️
        </span>
        <p className="help-text">
          <b>Похоже, включён VPN</b> — по Wi‑Fi вас не найти. Отключите VPN и откройте приложение заново{hasActions ? ' или:' : '.'}
        </p>
      </div>
      {hasActions ? (
        <div className="help-actions">
          {qr ? <QrButton /> : null}
          {offerGeo ? <GeoButton kind={qr ? 'secondary' : 'primary'} /> : null}
        </div>
      ) : null}
      {geoOn ? <GeoNote geo={geo} canOpenSettings={geoCanOpenSettings} /> : null}
    </section>
  );
}

/** Кнопки для мобильной сети / iOS без Wi‑Fi: QR и геолокация. */
export function FallbackActions({ geoOn, geo, geoCanOpenSettings }: { geoOn: boolean; geo: GeoState; geoCanOpenSettings: boolean }) {
  const qr = canScanQr();
  if (!qr && geoOn && geo === 'off') return null;
  return (
    <div className="help-actions help-actions-narrow">
      {qr ? <QrButton /> : null}
      {!geoOn ? <GeoButton kind={qr ? 'secondary' : 'primary'} /> : <GeoNote geo={geo} canOpenSettings={geoCanOpenSettings} />}
    </div>
  );
}

/** «Никого?» — мягкая подсказка в сети без заведения, если долго пусто. */
export function LonelyHint() {
  const qr = canScanQr();
  return (
    <section className="card help-card">
      <div className="help-row">
        <span className="help-emoji" aria-hidden>
          🤔
        </span>
        <p className="help-text">
          {qr
            ? 'Никого? Проверьте, что вы в Wi‑Fi заведения и VPN выключен — или отсканируйте QR на столике.'
            : 'Никого? Проверьте, что вы в Wi‑Fi заведения и VPN выключен.'}
        </p>
      </div>
      {qr ? <QrButton kind="secondary" /> : null}
    </section>
  );
}

// ── События ─────────────────────────────────────────────────────────────────

export function EventCard({ ev, compact }: { ev: VenueEvent; compact?: boolean }) {
  const t = eventTime(ev.startsAt, ev.endsAt);
  return (
    <article className={`event${compact ? ' event-compact' : ''}`}>
      <div className={`event-time${t.live ? ' is-live' : ''}`}>{t.live ? `● ${t.text}` : t.text}</div>
      <div className="event-title">{ev.title}</div>
      {ev.description && !compact ? <p className="event-desc">{ev.description}</p> : null}
      {ev.interests.length ? (
        <div className="wrap wrap-tight">
          {ev.interests.map((i) => (
            <Chip key={i} small label={interestLabel(i)} />
          ))}
        </div>
      ) : null}
    </article>
  );
}

// ── Отметка ────────────────────────────────────────────────────────────────

export function CheckinBar({ me }: { me: TgMe }) {
  const now = useNow(15_000);
  const [extending, setExtending] = useState(false);
  const left = me.until !== null ? me.until - now : null;
  return (
    <section className="card checkin">
      <div className="checkin-row">
        <span className="dot-live" aria-hidden />
        <div className="checkin-text">
          <div className="checkin-title">
            {left === null ? 'Вы видны, пока приложение открыто' : left > 0 ? `Вы видны ещё ${duration(left)}` : 'Отметка заканчивается'}
          </div>
          <div className="checkin-sub">
            {left === null ? 'Закроете — и пропадёте из списка' : `Даже если закроете приложение · до ${clock(me.until!)}`}
          </div>
        </div>
      </div>
      {extending ? (
        <div className="checkin-options">
          <span className="checkin-q">На сколько?</span>
          <div className="wrap wrap-tight">
            {CHECKIN_OPTIONS.map((o) => (
              <Chip
                key={o.minutes}
                small
                label={o.label}
                selected={me.minutes === o.minutes}
                onClick={() => {
                  if (send({ t: 'update', minutes: o.minutes })) {
                    toast(o.minutes ? `Вы видны ещё ${o.label}` : 'Вы видны, пока приложение открыто', 'success');
                  } else toast('Нет связи — попробуйте ещё раз', 'warning');
                  setExtending(false);
                }}
              />
            ))}
          </div>
        </div>
      ) : (
        <div className="checkin-buttons">
          <Button kind="secondary" size="small" onClick={() => setExtending(true)}>
            Продлить
          </Button>
          <Button
            kind="ghost"
            size="small"
            className="btn-danger-text"
            onClick={() => {
              haptics.medium();
              leave();
            }}
          >
            Уйти
          </Button>
        </div>
      )}
    </section>
  );
}

// ── Взаимные симпатии ─────────────────────────────────────────────────────

export function MatchRow({ match, botUsername }: { match: TgMatch; botUsername: string | null }) {
  const username = match.contact.username;
  return (
    <div className="match">
      <Avatar avatar={match.avatar} size={44} />
      <div className="match-text">
        <div className="match-name">{match.nickname}</div>
        <div className="match-sub">
          {username ? `@${username}` : 'Бот прислал вам контакт в чате'}
        </div>
      </div>
      {username ? (
        <Button size="small" onClick={() => openTelegramLink(`https://t.me/${username}`)}>
          Написать
        </Button>
      ) : botUsername ? (
        <Button kind="secondary" size="small" onClick={() => openTelegramLink(`https://t.me/${botUsername}`)}>
          В чат с ботом
        </Button>
      ) : null}
    </div>
  );
}

// ── Карточка человека ──────────────────────────────────────────────────────

export function PeerCard({
  peer,
  liked,
  matched,
  wavedAtMe,
  highlight,
  onClick,
}: {
  peer: TgPeer;
  liked: boolean;
  matched: boolean;
  wavedAtMe: boolean;
  highlight: InterestId[];
  onClick: () => void;
}) {
  const p = peer.profile;
  const meta = [p.age ? String(p.age) : null, p.tags.length ? p.tags.join(' · ') : null].filter(Boolean).join(' · ');
  return (
    <button type="button" className="card peer" onClick={onClick} aria-label={`Анкета: ${p.nickname}`}>
      <Avatar avatar={p.avatar} photo={p.photo} size={56} live={peer.live} />
      <div className="peer-body">
        <div className="peer-head">
          <span className="peer-name">{p.nickname}</span>
          {peer.via === 'qr' ? <span className="badge">по QR</span> : peer.via === 'geo' ? <span className="badge">рядом по гео</span> : null}
          <span className="peer-flags">
            {wavedAtMe ? <span title="Помахал(а) вам">👋</span> : null}
            {matched ? <span title="Взаимно">💫</span> : liked ? <span title="Вы хотите познакомиться">💜</span> : null}
          </span>
        </div>
        {meta ? <div className="peer-meta">{meta}</div> : null}
        {p.status ? <div className="peer-status">📍 {p.status}</div> : null}
        <div className="wrap wrap-tight">
          {p.interests.map((i) => (
            <Chip key={i} small label={interestLabel(i)} selected={highlight.includes(i)} />
          ))}
        </div>
      </div>
    </button>
  );
}
