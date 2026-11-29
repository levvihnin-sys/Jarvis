import { useState, type ReactNode } from 'react';
import {
  CHECKIN_OPTIONS,
  VENUE_CATEGORIES,
  venueCategoryLabel,
  type InterestId,
  type TgMatch,
  type TgMe,
  type TgPeer,
  type VenueEvent,
} from '@ryadom/shared';
import { reconnect, rejoin, answerWifi, leave, send, type ConnState } from '../connection';
import { clock, duration, eventTime, interestLabel, people, useNow } from '../format';
import { setTab, toast } from '../state';
import { haptics, openTelegramLink, tg } from '../telegram';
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

  if (status === 'retrying') {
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
            Я подключился к Wi‑Fi
          </Button>
          <Button kind="on-accent" size="small" onClick={() => setTab('map')}>
            Открыть карту
          </Button>
        </div>
      );
    }
  } else if (status === 'online' && zone) {
    if (zone.netType === 'cellular' && !zone.venue) {
      emoji = '📱';
      title = 'Мобильный интернет';
      subtitle = 'Подключитесь к Wi‑Fi или отсканируйте QR заведения — и увидите людей рядом.';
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
          {peer.via === 'qr' ? <span className="badge">по QR</span> : null}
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
