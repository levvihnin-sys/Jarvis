import { useEffect, useMemo, useState } from 'react';
import { INTERESTS, type InterestId } from '@ryadom/shared';
import { CheckinBar, EventCard, FallbackActions, LonelyHint, MatchRow, PeerCard, VpnHint, ZoneHeader } from '../components/cards';
import { Chip, Empty, SectionTitle } from '../components/ui';
import { conn } from '../connection';
import { app, push } from '../state';
import { useStore } from '../store';

/** Сколько ждать в пустой сети, прежде чем подсказать «Никого?». */
const LONELY_MS = 15_000;

/** true, если условие держится непрерывно ms (сбрасывается при смене key). */
function useHeldFor(active: boolean, key: string | null, ms: number): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    setHeld(false);
    if (!active) return;
    const t = setTimeout(() => setHeld(true), ms);
    return () => clearTimeout(t);
  }, [active, key, ms]);
  return held;
}

export function Here() {
  const state = useStore(conn, (s) => s);
  const blocked = useStore(app, (s) => s.blocked);
  const geoOn = useStore(app, (s) => s.settings.geoNearby);
  const [filter, setFilter] = useState<InterestId[]>([]);
  const { status, zone, me, peers: peersMap, waves, botUsername, geo, geoCanOpenSettings } = state;
  const online = status === 'online';
  /** VPN, но не нашли ни заведение, ни людей рядом по геолокации */
  const vpnAlone = online && !!zone && zone.kind === 'network' && zone.vpnSuspected;
  const cellular = online && !!zone && zone.kind === 'network' && zone.netType === 'cellular' && !zone.vpnSuspected;
  /** в такой зоне человек один: смысла в отметке и списке людей нет */
  const isolated = vpnAlone || cellular;

  const blockedSet = useMemo(() => new Set(blocked.map((b) => b.pid)), [blocked]);
  const all = useMemo(
    () =>
      Object.values(peersMap)
        .filter((p) => !blockedSet.has(p.id))
        .sort((a, b) => Number(b.live) - Number(a.live) || b.since - a.since),
    [peersMap, blockedSet],
  );
  const shown = useMemo(
    () => (filter.length ? all.filter((p) => p.profile.interests.some((i) => filter.includes(i))) : all),
    [all, filter],
  );
  const wavedBy = useMemo(() => {
    const since = Date.now() - 30 * 60_000;
    return new Set(waves.filter((w) => w.at > since).map((w) => w.from));
  }, [waves]);
  const matches = useMemo(() => (me?.matches ?? []).filter((m) => !blockedSet.has(m.peer)).slice().reverse(), [me, blockedSet]);
  const likes = useMemo(() => new Set(me?.likes ?? []), [me]);
  const matchedSet = useMemo(() => new Set(matches.map((m) => m.peer)), [matches]);
  const events = online ? (zone?.venue?.events ?? []) : [];

  // фильтр — только по целям, которые есть у людей в зоне
  const filterOptions = useMemo(() => {
    const present = new Set(all.flatMap((p) => p.profile.interests));
    return INTERESTS.filter((i) => present.has(i.id) || filter.includes(i.id));
  }, [all, filter]);

  const toggle = (id: InterestId) => setFilter((f) => (f.includes(id) ? f.filter((x) => x !== id) : [...f, id]));

  const plainNetwork = online && !!zone && zone.kind === 'network' && !isolated;
  const lonely = useHeldFor(plainNetwork && all.length === 0, zone?.id ?? null, LONELY_MS);
  const vpnHint =
    online && zone?.vpnSuspected && zone.kind !== 'venue' ? (
      <VpnHint zone={zone} geoOn={geoOn} geo={geo} geoCanOpenSettings={geoCanOpenSettings} />
    ) : null;

  return (
    <div className="screen-scroll here">
      <ZoneHeader
        state={state}
        count={all.length}
        onVenue={() => zone?.venue && push({ kind: 'venue', venue: zone.venue })}
      />

      {vpnAlone ? vpnHint : null}

      {events.length ? (
        <div className="hscroll" aria-label="События">
          {events.map((ev) => (
            <button key={ev.id} type="button" className="hscroll-item" onClick={() => zone?.venue && push({ kind: 'venue', venue: zone.venue })}>
              <EventCard ev={ev} compact />
            </button>
          ))}
        </div>
      ) : null}

      {online && me && !isolated ? <CheckinBar me={me} /> : null}

      {matches.length ? (
        <section className="section">
          <SectionTitle>Взаимно 💫</SectionTitle>
          <div className="card card-list">
            {matches.map((m) => (
              <MatchRow key={m.peer} match={m} botUsername={botUsername} />
            ))}
          </div>
        </section>
      ) : null}

      {online && !isolated ? (
        <section className="section">
          {all.length ? (
            <>
              <SectionTitle right={<span className="muted small">{all.length}</span>}>
                {zone?.kind === 'geo' ? 'Кто рядом' : 'Кто здесь'}
              </SectionTitle>
              {filterOptions.length > 1 ? (
                <div className="hscroll hscroll-chips" aria-label="Фильтр по целям">
                  {filterOptions.map((i) => (
                    <Chip key={i.id} label={`${i.emoji} ${i.label}`} selected={filter.includes(i.id)} onClick={() => toggle(i.id)} />
                  ))}
                </div>
              ) : null}
            </>
          ) : null}
          {shown.length ? (
            <div className="stack">
              {shown.map((p) => (
                <PeerCard
                  key={p.id}
                  peer={p}
                  liked={likes.has(p.id)}
                  matched={matchedSet.has(p.id)}
                  wavedAtMe={wavedBy.has(p.id)}
                  highlight={filter}
                  onClick={() => push({ kind: 'peer', id: p.id, snapshot: p })}
                />
              ))}
            </div>
          ) : filter.length ? (
            <Empty emoji="🔍" title="Никого с такими целями" text="Попробуйте убрать часть фильтров." />
          ) : (
            <Empty
              emoji="🌱"
              title="Пока никого"
              text={
                zone?.kind === 'geo'
                  ? 'Как только кто-то поблизости откроет «Рядом», он появится в списке.'
                  : 'Как только кто-то здесь откроет «Рядом», он появится в списке. Расскажите о приложении соседу по столику 😉'
              }
            />
          )}
          {lonely && !filter.length ? <LonelyHint /> : null}
        </section>
      ) : null}

      {!vpnAlone ? vpnHint : null}

      {status === 'no_wifi' ? (
        <Empty
          emoji="📷"
          title="Есть QR-код на столике?"
          text="Отсканируйте его — «Рядом» откроется сразу в зоне заведения, без Wi‑Fi. Или найдём людей в радиусе ~150 м по геолокации. А заведения и события вокруг — на карте."
        >
          <FallbackActions geoOn={geoOn} geo={geo} geoCanOpenSettings={geoCanOpenSettings} />
        </Empty>
      ) : null}

      {cellular ? (
        <Empty
          emoji="📡"
          title="Вы в мобильной сети"
          text="Людей рядом видно в Wi‑Fi сети места, по QR-коду на столике или по геолокации. Заведения и события можно посмотреть на карте."
        >
          <FallbackActions geoOn={geoOn} geo={geo} geoCanOpenSettings={geoCanOpenSettings} />
        </Empty>
      ) : null}
    </div>
  );
}
