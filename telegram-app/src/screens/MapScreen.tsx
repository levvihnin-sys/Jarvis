import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  PRECISION_LABELS,
  PRECISION_METERS,
  VENUE_CATEGORIES,
  coarsenLocation,
  isBBoxValid,
  venueCategoryLabel,
  type BBox,
  type Precision,
  type PublicVenue,
  type TgMapPerson,
  type TgMapResponse,
} from '@ryadom/shared';
import { Banner, Button, Segmented, Toggle } from '../components/ui';
import { conn } from '../connection';
import { ApiError, deleteLocation, getMap, putLocation } from '../api';
import { interestEmoji, interestLabel, people } from '../format';
import { getDeviceLocation, openLocationSettings } from '../location';
import { app, effectiveProfile, push, toast, updateSettings } from '../state';
import { useStore } from '../store';
import { haptics } from '../telegram';

const DEFAULT_CENTER = { lat: 55.7558, lon: 37.6173 };
const REFRESH_MS = 20_000;
const LOCATION_REFRESH_MS = 5 * 60_000;
const MOVE_DEBOUNCE_MS = 450;

type Selected = { kind: 'venue'; venue: PublicVenue } | { kind: 'person'; person: TgMapPerson } | { kind: 'me' };

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const safeColor = (c: string) => (/^#[0-9a-fA-F]{6}$/.test(c) ? c : '#6C4CF1');

/** Сервер принимает bbox не больше 2° по широте и 4° по долготе — сужаем вокруг центра. */
function clampBBox(b: BBox): BBox {
  if (isBBoxValid(b)) return b;
  const [minLon, minLat, maxLon, maxLat] = b;
  const cLon = (minLon + maxLon) / 2;
  const cLat = (minLat + maxLat) / 2;
  const halfLat = Math.min((maxLat - minLat) / 2, 0.95);
  const halfLon = Math.min((maxLon - minLon) / 2, 1.9);
  return [Math.max(-180, cLon - halfLon), Math.max(-90, cLat - halfLat), Math.min(180, cLon + halfLon), Math.min(90, cLat + halfLat)];
}

function boundsOf(m: L.Map): BBox {
  const b = m.getBounds();
  return clampBBox([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]);
}

export function MapScreen({ visible }: { visible: boolean }) {
  const settings = useStore(app, (s) => s.settings);
  const profile = useStore(app, (s) => s.profile);
  const zoneVenue = useStore(conn, (s) => s.zone?.venue ?? null);
  const zonePeers = useStore(conn, (s) => s.peers);
  const [data, setData] = useState<TgMapResponse | null>(null);
  const [sharing, setSharing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [myLoc, setMyLoc] = useState<{ lat: number; lon: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [locError, setLocError] = useState<{ text: string; settings: boolean } | null>(null);
  const [selected, setSelected] = useState<Selected | null>(null);

  const el = useRef<HTMLDivElement | null>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const bbox = useRef<BBox | null>(null);
  const sharingKnown = useRef(false);
  const precisionRef = useRef(settings.mapPrecision);
  precisionRef.current = settings.mapPrecision;
  const shareRef = useRef<(p: Precision, o: { fly: boolean }) => Promise<boolean>>(async () => false);

  const refresh = useCallback(async () => {
    const b = bbox.current;
    if (!b) return;
    try {
      const r = await getMap(b);
      setData(r);
      setError(null);
      if (!sharingKnown.current) {
        sharingKnown.current = true;
        // показывались в прошлый раз (локация живёт 30 минут) — продолжаем
        if (r.sharing) {
          setSharing(true);
          void shareRef.current(precisionRef.current, { fly: false });
        }
      }
    } catch (e) {
      setError(e instanceof ApiError && e.status === 401 ? 'Сессия устарела — откройте приложение заново.' : 'Карта временно недоступна');
    }
  }, []);

  // ── создание карты ──
  const initialCenter = useMemo(
    () => (zoneVenue?.lat != null && zoneVenue.lon != null ? { lat: zoneVenue.lat, lon: zoneVenue.lon } : DEFAULT_CENTER),
    // центр нужен только при создании карты
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current, { zoomControl: false, attributionControl: true }).setView(
      [initialCenter.lat, initialCenter.lon],
      initialCenter === DEFAULT_CENTER ? 13 : 15,
    );
    m.attributionControl.setPrefix(false);
    L.control.zoom({ position: 'bottomright', zoomInTitle: 'Приблизить', zoomOutTitle: 'Отдалить' }).addTo(m);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      minZoom: 4,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
    }).addTo(m);
    layer.current = L.layerGroup().addTo(m);
    let t: ReturnType<typeof setTimeout> | null = null;
    m.on('moveend', () => {
      if (t) clearTimeout(t);
      t = setTimeout(() => {
        bbox.current = boundsOf(m);
        void refresh();
      }, MOVE_DEBOUNCE_MS);
    });
    m.on('click', () => setSelected(null));
    map.current = m;
    const first = setTimeout(() => {
      m.invalidateSize();
      bbox.current = boundsOf(m);
      void refresh();
    }, 60);
    return () => {
      if (t) clearTimeout(t);
      clearTimeout(first);
      m.off();
      m.remove();
      map.current = null;
      layer.current = null;
    };
  }, [initialCenter, refresh]);

  // вкладка снова видна — Leaflet должен пересчитать размер
  useEffect(() => {
    if (!visible || !map.current) return;
    const m = map.current;
    const id = setTimeout(() => {
      m.invalidateSize();
      bbox.current = boundsOf(m);
      void refresh();
    }, 30);
    return () => clearTimeout(id);
  }, [visible, refresh]);

  useEffect(() => {
    if (!visible) return;
    const id = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(id);
  }, [visible, refresh]);

  // ── показ себя на карте ──
  const share = useCallback(
    async (precision: Precision, opts: { fly: boolean }) => {
      const card = effectiveProfile();
      if (!card) return false;
      setBusy(true);
      setLocError(null);
      try {
        const loc = await getDeviceLocation();
        if (!loc.ok) {
          setLocError(
            loc.reason === 'denied'
              ? { text: 'Нет доступа к геопозиции. Разрешите его Telegram, чтобы показаться на карте.', settings: loc.canOpenSettings }
              : { text: 'Не удалось определить, где вы. Попробуйте ещё раз.', settings: false },
          );
          return false;
        }
        const c = coarsenLocation(loc.lat, loc.lon, precision);
        await putLocation({
          lat: c.lat,
          lon: c.lon,
          precision,
          card: { nickname: card.nickname, avatar: card.avatar, interests: card.interests, status: card.status },
        });
        setMyLoc(c);
        if (opts.fly && map.current && !map.current.getBounds().contains([c.lat, c.lon])) {
          map.current.setView([c.lat, c.lon], Math.max(map.current.getZoom(), 14));
        }
        await refresh();
        return true;
      } catch (e) {
        setError(e instanceof ApiError ? e.message : 'Не удалось показаться на карте');
        return false;
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  shareRef.current = share;

  // пока показываемся — обновляем положение раз в 5 минут (на сервере оно живёт 30)
  useEffect(() => {
    if (!sharing) return;
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') void shareRef.current(precisionRef.current, { fly: false });
    }, LOCATION_REFRESH_MS);
    return () => clearInterval(id);
  }, [sharing]);

  const toggleSharing = async (on: boolean) => {
    sharingKnown.current = true;
    if (on) {
      setSharing(true);
      const ok = await share(settings.mapPrecision, { fly: true });
      if (!ok) setSharing(false);
      else haptics.success();
    } else {
      setSharing(false);
      setMyLoc(null);
      setSelected((s) => (s?.kind === 'venue' ? s : null));
      setData((d) => (d ? { ...d, people: [], sharing: false } : d));
      try {
        await deleteLocation();
        toast('Вы больше не на карте');
      } catch {
        toast('Не удалось убрать с карты — отметка исчезнет сама через 30 минут', 'warning');
      }
      void refresh();
    }
  };

  const setPrecision = (p: Precision) => {
    void updateSettings({ mapPrecision: p });
    if (sharing) void share(p, { fly: false });
  };

  // ── маркеры ──
  const venues = useMemo(() => data?.venues ?? [], [data]);
  const persons = useMemo(() => (sharing ? (data?.people ?? []) : []), [data, sharing]);
  useEffect(() => {
    const g = layer.current;
    if (!g) return;
    g.clearLayers();
    for (const v of venues) {
      if (v.lat == null || v.lon == null) continue;
      const emoji = VENUE_CATEGORIES.find((c) => c.id === v.category)?.emoji ?? '📍';
      const n = v.events.length;
      const icon = L.divIcon({
        className: 'mk',
        iconSize: [40, 40],
        iconAnchor: [20, 20],
        html: `<div class="mk-venue${n ? ' has-events' : ''}">${emoji}${n ? `<span class="mk-badge">${n}</span>` : ''}</div>`,
      });
      L.marker([v.lat, v.lon], { icon, title: v.name, keyboard: true })
        .on('click', () => {
          haptics.tap();
          setSelected({ kind: 'venue', venue: v });
        })
        .addTo(g);
    }
    for (const p of persons) {
      const color = safeColor(p.avatar.color);
      L.circle([p.lat, p.lon], {
        radius: PRECISION_METERS[p.precision] / 2,
        color,
        weight: 1,
        fillColor: color,
        fillOpacity: 0.12,
        interactive: false,
      }).addTo(g);
      const icon = L.divIcon({
        className: 'mk',
        iconSize: [36, 36],
        iconAnchor: [18, 18],
        html: `<div class="mk-person" style="background:${color}">${esc(p.avatar.emoji)}</div>`,
      });
      L.marker([p.lat, p.lon], { icon, title: p.nickname })
        .on('click', () => {
          haptics.tap();
          setSelected({ kind: 'person', person: p });
        })
        .addTo(g);
    }
    if (sharing && myLoc && profile) {
      const color = safeColor(profile.avatar.color);
      L.circle([myLoc.lat, myLoc.lon], {
        radius: PRECISION_METERS[settings.mapPrecision] / 2,
        color: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#6C4CF1',
        weight: 1.5,
        dashArray: '4 4',
        fillOpacity: 0.06,
        interactive: false,
      }).addTo(g);
      const icon = L.divIcon({
        className: 'mk',
        iconSize: [40, 40],
        iconAnchor: [20, 20],
        html: `<div class="mk-person mk-me" style="background:${color}">${esc(profile.avatar.emoji)}<span class="mk-me-label">Вы</span></div>`,
      });
      L.marker([myLoc.lat, myLoc.lon], { icon, title: 'Вы', zIndexOffset: 1000 })
        .on('click', () => setSelected({ kind: 'me' }))
        .addTo(g);
    }
  }, [venues, persons, sharing, myLoc, profile, settings.mapPrecision]);

  const precisionOptions = (Object.keys(PRECISION_LABELS) as Precision[]).map((id) => ({ id, label: PRECISION_LABELS[id] }));

  return (
    <div className="map-screen">
      <div ref={el} className="map" />

      <div className="map-top">
        <div className="card map-panel">
          <Toggle
            checked={sharing}
            disabled={busy}
            onChange={(v) => void toggleSharing(v)}
            label={busy ? 'Определяем, где вы…' : 'Показаться на карте'}
            hint={
              sharing
                ? `Вы на карте · рядом: ${people(persons.length)}`
                : 'Заведения видны всем. Людей видят только те, кто сам на карте.'
            }
          />
          {sharing ? (
            <div className="map-precision">
              <Segmented options={precisionOptions} value={settings.mapPrecision} onChange={setPrecision} />
              <div className="field-hint">Координаты огрубляются на устройстве до центра квадрата сетки.</div>
            </div>
          ) : null}
        </div>
        {locError ? (
          <Banner tone="warning">
            <div>{locError.text}</div>
            {locError.settings ? (
              <Button size="small" kind="secondary" onClick={openLocationSettings}>
                Открыть настройки
              </Button>
            ) : null}
          </Banner>
        ) : null}
        {error ? <Banner tone="warning">{error}</Banner> : null}
      </div>

      {selected ? (
        <div className="card map-card">
          <button type="button" className="icon-btn map-card-close" aria-label="Закрыть" onClick={() => setSelected(null)}>
            ✕
          </button>
          {selected.kind === 'venue' ? (
            <>
              <div className="map-card-kicker">{venueCategoryLabel(selected.venue.category)}</div>
              <div className="map-card-title">{selected.venue.name}</div>
              {selected.venue.address ? <div className="muted small">{selected.venue.address}</div> : null}
              <div className="map-card-sub">
                {selected.venue.events.length
                  ? `🎟 ${selected.venue.events[0]!.title}${selected.venue.events.length > 1 ? ` и ещё ${selected.venue.events.length - 1}` : ''}`
                  : 'Ближайших событий нет'}
              </div>
              <Button block size="small" onClick={() => push({ kind: 'venue', venue: selected.venue })}>
                Подробнее
              </Button>
            </>
          ) : selected.kind === 'person' ? (
            <>
              <div className="map-card-row">
                <span className="mk-person mk-inline" style={{ background: safeColor(selected.person.avatar.color) }}>
                  {selected.person.avatar.emoji}
                </span>
                <div>
                  <div className="map-card-title">{selected.person.nickname}</div>
                  <div className="muted small">
                    {selected.person.precision === 'block' ? 'Где-то в этом квартале' : 'Где-то в этом районе'}
                  </div>
                </div>
              </div>
              {selected.person.status ? <div className="map-card-sub">📍 {selected.person.status}</div> : null}
              <div className="map-card-sub">{selected.person.interests.map((i) => interestLabel(i)).join(' · ')}</div>
              {zonePeers[selected.person.id] ? (
                <Button
                  block
                  size="small"
                  onClick={() => push({ kind: 'peer', id: selected.person.id, snapshot: zonePeers[selected.person.id]! })}
                >
                  Открыть анкету
                </Button>
              ) : (
                <div className="field-hint">Помахать и познакомиться можно, когда вы в одном месте — в одной Wi‑Fi сети или по QR заведения.</div>
              )}
            </>
          ) : (
            <>
              <div className="map-card-title">Это вы</div>
              <div className="muted small">
                Другие видят вас с точностью «{PRECISION_LABELS[settings.mapPrecision]}»
                {profile ? ` · ${profile.interests.map(interestEmoji).join(' ')}` : ''}
              </div>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
