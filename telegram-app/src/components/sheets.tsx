// Шторки: анкета человека, жалоба, заведение и жалоба на него; вопрос про Wi‑Fi на iOS.
import { useState } from 'react';
import {
  GENDERS,
  REPORT_REASONS,
  VENUE_REPORT_REASONS,
  venueCategoryLabel,
  type PublicVenue,
  type TgPeer,
} from '@ryadom/shared';
import { reportVenue, type VenueReportReason } from '../api';
import { answerWifi, conn, like, wave } from '../connection';
import { clock, interestLabel } from '../format';
import { blockPeer, pop, popTo, push, reportPeer, toast, type ReportReason } from '../state';
import { useStore } from '../store';
import { confirmDialog, haptics, openTelegramLink } from '../telegram';
import { EventCard } from './cards';
import { Avatar, Banner, Button, Chip, Dialog, Label, Sheet } from './ui';

const WAVE_COOLDOWN_MS = 60_000;
const wavedAt = new Map<string, number>();

export function PeerSheet({ id, snapshot }: { id: string; snapshot: TgPeer }) {
  const live = useStore(conn, (s) => s.peers[id]);
  const me = useStore(conn, (s) => s.me);
  const botUsername = useStore(conn, (s) => s.botUsername);
  const [, force] = useState(0);
  const peer = live ?? snapshot;
  const p = peer.profile;
  const liked = !!me?.likes.includes(id);
  const match = me?.matches.find((m) => m.peer === id);
  const gender = GENDERS.find((g) => g.id === p.gender)?.label;
  const recentlyWaved = Date.now() - (wavedAt.get(id) ?? 0) < WAVE_COOLDOWN_MS;

  const doWave = () => {
    if (!wave(id)) {
      toast('Нет связи — попробуйте ещё раз', 'warning');
      return;
    }
    wavedAt.set(id, Date.now());
    haptics.medium();
    toast(`👋 Вы помахали: ${p.nickname}`, 'success');
    force((n) => n + 1);
    setTimeout(() => force((n) => n + 1), WAVE_COOLDOWN_MS + 50);
  };

  const doLike = () => {
    const on = !liked;
    if (!like(id, on)) {
      toast('Нет связи — попробуйте ещё раз', 'warning');
      return;
    }
    if (on) {
      haptics.medium();
      toast('💜 Тайная симпатия отправлена. Если взаимно — бот пришлёт контакты', 'info', 4500);
    }
  };

  const doBlock = async () => {
    if (!(await confirmDialog(`Заблокировать ${p.nickname}? Вы перестанете видеть друг друга.`))) return;
    await blockPeer(id, p.nickname);
    pop();
    toast(`${p.nickname} заблокирован(а)`);
  };

  const presence = !live
    ? null
    : peer.live
      ? 'Сейчас в приложении'
      : peer.until
        ? `Отмечен(а) до ${clock(peer.until)}`
        : 'Отмечен(а) здесь';

  return (
    <Sheet onClose={pop} label={`Анкета: ${p.nickname}`}>
      <div className="peer-hero">
        <Avatar avatar={p.avatar} photo={p.photo} size={112} live={live ? peer.live : false} />
        <div className="peer-hero-name">
          {p.nickname}
          {p.age ? <span className="peer-hero-age">, {p.age}</span> : null}
        </div>
        <div className="peer-hero-meta">
          {gender ? <span>{gender}</span> : null}
          {gender && presence ? <span aria-hidden>·</span> : null}
          {presence ? (
            <span className={live && peer.live ? 'presence is-live' : 'presence'}>{presence}</span>
          ) : null}
          {peer.via === 'qr' ? <span className="badge">по QR</span> : peer.via === 'geo' ? <span className="badge">рядом по гео</span> : null}
        </div>
      </div>

      {!live ? <Banner tone="warning">Человек ушёл из этого места — помахать и познакомиться пока нельзя.</Banner> : null}

      {p.status ? (
        <div className="card">
          <Label>Сейчас</Label>
          <p className="text">📍 {p.status}</p>
        </div>
      ) : null}

      <div className="card">
        <Label>Хочет</Label>
        <div className="wrap">
          {p.interests.map((i) => (
            <Chip key={i} label={interestLabel(i)} />
          ))}
        </div>
        {p.tags.length ? (
          <>
            <Label>Интересы</Label>
            <p className="text">{p.tags.join(' · ')}</p>
          </>
        ) : null}
      </div>

      {p.bio ? (
        <div className="card">
          <Label>О себе</Label>
          <p className="text">{p.bio}</p>
        </div>
      ) : null}

      {match ? (
        <div className="card match-card">
          <div className="match-card-title">💫 Взаимно!</div>
          {match.contact.username ? (
            <>
              <p className="text muted">
                Вы оба хотите познакомиться. Продолжите в Telegram: @{match.contact.username}
              </p>
              <Button block onClick={() => openTelegramLink(`https://t.me/${match.contact.username}`)}>
                💬 Написать в Telegram
              </Button>
            </>
          ) : (
            <>
              <p className="text muted">Бот прислал вам контакт в чате.</p>
              {botUsername ? (
                <Button kind="secondary" block onClick={() => openTelegramLink(`https://t.me/${botUsername}`)}>
                  Открыть чат с ботом
                </Button>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {live ? (
        <>
          <div className="stack">
            {!match ? (
              <Button kind={liked ? 'secondary' : 'primary'} className={liked ? 'btn-liked' : ''} block onClick={doLike} ariaPressed={liked}>
                {liked ? '💜 Хочу познакомиться ✓' : '🤍 Хочу познакомиться'}
              </Button>
            ) : null}
            <Button kind="secondary" block onClick={doWave} disabled={recentlyWaved}>
              {recentlyWaved ? '👋 Вы помахали' : '👋 Помахать'}
            </Button>
          </div>
          {!match ? (
            <p className="hint-center">
              {liked
                ? 'Симпатия тайная: человек узнает о ней, только если она взаимна. Нажмите ещё раз, чтобы отменить.'
                : 'Это тайно. Если симпатия окажется взаимной, бот пришлёт вам обоим контакты в Telegram.'}
            </p>
          ) : null}
        </>
      ) : null}

      <div className="actions actions-quiet">
        <Button kind="ghost" className="btn-danger-text" onClick={() => void doBlock()}>
          Заблокировать
        </Button>
        <Button kind="ghost" className="btn-danger-text" onClick={() => push({ kind: 'report', id, nickname: p.nickname })}>
          Пожаловаться
        </Button>
      </div>
    </Sheet>
  );
}

export function ReportSheet({ id, nickname }: { id: string; nickname: string }) {
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  return (
    <Sheet onClose={pop} label="Жалоба" title="Пожаловаться">
      <p className="text muted">
        Что не так с анкетой «{nickname}»? Жалоба уйдёт модераторам, а человек будет заблокирован у вас.
      </p>
      <div className="radio-list" role="radiogroup">
        {REPORT_REASONS.map((r) => (
          <button
            key={r.id}
            type="button"
            role="radio"
            aria-checked={reason === r.id}
            className={`radio${reason === r.id ? ' is-on' : ''}`}
            onClick={() => {
              haptics.select();
              setReason(r.id);
            }}
          >
            <span className="radio-dot" aria-hidden />
            {r.label}
          </button>
        ))}
      </div>
      <Label htmlFor="report-note">Подробности (необязательно)</Label>
      <textarea
        id="report-note"
        className="input textarea"
        rows={2}
        maxLength={300}
        value={note}
        placeholder="Что произошло?"
        onChange={(e) => setNote(e.target.value)}
      />
      <div className="spacer" />
      <Button
        kind="danger"
        block
        disabled={!reason || sending}
        onClick={async () => {
          if (!reason) return;
          setSending(true);
          const sent = await reportPeer(id, nickname, reason, note);
          popTo('peer');
          haptics.success();
          toast(sent ? 'Жалоба отправлена. Спасибо!' : 'Нет связи: человек заблокирован, жалобу отправьте позже', sent ? 'success' : 'warning');
        }}
      >
        Отправить жалобу
      </Button>
    </Sheet>
  );
}

export function VenueSheet({ venue }: { venue: PublicVenue }) {
  const zone = useStore(conn, (s) => (s.status === 'online' ? s.zone : null));
  const here = zone?.venue?.id === venue.id;
  return (
    <Sheet onClose={pop} label={venue.name}>
      <div className="venue-head">
        <div className="venue-cat">{venueCategoryLabel(venue.category)}</div>
        <h2 className="venue-name">{venue.name}</h2>
        {venue.address ? <div className="venue-addr">{venue.address}</div> : null}
      </div>
      {here ? (
        <Banner>
          {zone?.via === 'qr'
            ? '📷 Вы здесь по QR-коду заведения.'
            : zone?.via === 'geo'
              ? '📍 Вы здесь по геолокации.'
              : '📶 Вы подключены к Wi‑Fi этого места.'}
        </Banner>
      ) : null}
      {venue.description ? (
        <div className="card">
          <p className="text">{venue.description}</p>
        </div>
      ) : null}
      <Label>События</Label>
      {venue.events.length ? (
        <div className="stack">
          {venue.events.map((ev) => (
            <EventCard key={ev.id} ev={ev} />
          ))}
        </div>
      ) : (
        <p className="text muted">Ближайших событий нет.</p>
      )}
      <div className="venue-report-row">
        <Button
          kind="ghost"
          size="small"
          className="btn-quiet"
          onClick={() => push({ kind: 'venue-report', venueId: venue.id, name: venue.name })}
        >
          ⚠️ Пожаловаться на заведение
        </Button>
      </div>
    </Sheet>
  );
}

export function VenueReportSheet({ venueId, name }: { venueId: string; name: string }) {
  const [reason, setReason] = useState<VenueReportReason | null>(null);
  const [sending, setSending] = useState(false);

  const send = async () => {
    if (!reason) return;
    setSending(true);
    try {
      // 404 — заведение уже скрыто модератором: для гостя это тот же результат
      await reportVenue(venueId, reason);
      popTo('venue-report');
      haptics.success();
      toast('Спасибо, модератор проверит заведение', 'success');
    } catch {
      setSending(false);
      haptics.error();
      toast('Не удалось отправить жалобу — попробуйте ещё раз', 'warning');
    }
  };

  return (
    <Sheet onClose={pop} label="Жалоба на заведение" title="Жалоба на заведение">
      <p className="text muted">
        <b className="venue-report-name">{name}</b> — что не так? Модератор проверит заведение, а при нескольких
        жалобах оно скроется до проверки.
      </p>
      <div className="radio-list" role="radiogroup" aria-label="Причина жалобы">
        {VENUE_REPORT_REASONS.map((r) => (
          <button
            key={r.id}
            type="button"
            role="radio"
            aria-checked={reason === r.id}
            className={`radio${reason === r.id ? ' is-on' : ''}`}
            onClick={() => {
              haptics.select();
              setReason(r.id);
            }}
          >
            <span className="radio-dot" aria-hidden />
            {r.label}
          </button>
        ))}
      </div>
      <Button kind="danger" block disabled={!reason || sending} onClick={() => void send()}>
        {sending ? 'Отправляем…' : 'Отправить жалобу'}
      </Button>
    </Sheet>
  );
}

export function WifiQuestion() {
  return (
    <Dialog label="Wi‑Fi">
      <div className="dialog-emoji" aria-hidden>
        📶
      </div>
      <h2 className="dialog-title">Вы подключены к Wi‑Fi этого места?</h2>
      <p className="text muted center">
        На iPhone приложение не видит тип сети. Людей рядом видно, только если вы в одной Wi‑Fi сети — в кафе, поезде или
        зале. Или отсканируйте QR-код заведения.
      </p>
      <div className="stack">
        <Button block onClick={() => answerWifi(true)}>
          Да, подключён(а)
        </Button>
        <Button kind="secondary" block onClick={() => answerWifi(false)}>
          Нет
        </Button>
      </div>
    </Dialog>
  );
}
