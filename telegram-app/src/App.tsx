import { lazy, Suspense, useEffect, useState } from 'react';
import { ProfileForm } from './components/ProfileForm';
import { PeerSheet, ReportSheet, VenueReportSheet, VenueSheet, WifiQuestion } from './components/sheets';
import { Page } from './components/ui';
import { conn, onConnEvent } from './connection';
import { waved } from './format';
import { Here } from './screens/Here';
import { Me } from './screens/Me';
import { Onboarding } from './screens/Onboarding';
import { app, nav, pop, saveProfile, setTab, toast, type Route, type Tab } from './state';
import { useStore } from './store';
import { haptics, useBackButton } from './telegram';

// Leaflet грузится только при первом открытии карты
const MapScreen = lazy(() => import('./screens/MapScreen').then((m) => ({ default: m.MapScreen })));

const TABS: { id: Tab; icon: string; label: string }[] = [
  { id: 'here', icon: '📍', label: 'Здесь' },
  { id: 'map', icon: '🗺️', label: 'Карта' },
  { id: 'me', icon: '🙂', label: 'Я' },
];

function useConnToasts(): void {
  useEffect(
    () =>
      onConnEvent((e) => {
        const blocked = new Set(app.get().blocked.map((b) => b.pid));
        if (e.type === 'wave') {
          if (blocked.has(e.wave.from)) return;
          const gender = conn.get().peers[e.wave.from]?.profile.gender;
          haptics.medium();
          toast(`👋 Вам ${waved(gender)} ${e.wave.nickname}`);
        } else if (e.type === 'match') {
          if (blocked.has(e.match.peer)) return;
          haptics.success();
          toast(`💫 Взаимно! ${e.match.nickname} тоже хочет познакомиться`, 'success', 5000, true);
        } else if (e.type === 'error') {
          // ошибки до welcome показывает шапка зоны
          if (conn.get().status === 'online' && e.message) toast(e.message, 'warning');
        } else if (e.type === 'notice') {
          toast(e.text);
        }
      }),
    [],
  );
}

function Toasts() {
  const toasts = useStore(nav, (s) => s.toasts);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.tone}`}>
          {t.text}
        </div>
      ))}
    </div>
  );
}

function RouteView({ route }: { route: Route }) {
  const settings = useStore(app, (s) => s.settings);
  const profile = useStore(app, (s) => s.profile);
  switch (route.kind) {
    case 'peer':
      return <PeerSheet id={route.id} snapshot={route.snapshot} />;
    case 'report':
      return <ReportSheet id={route.id} nickname={route.nickname} />;
    case 'venue':
      return <VenueSheet venue={route.venue} />;
    case 'venue-report':
      return <VenueReportSheet venueId={route.venueId} name={route.name} />;
    case 'edit':
      return (
        <Page title="Анкета" onBack={pop}>
          <ProfileForm
            initial={profile}
            initialShowPhoto={settings.showTgPhoto}
            submitTitle="Сохранить"
            onCancel={pop}
            onSubmit={async (p, showPhoto) => {
              await saveProfile(p, showPhoto);
              pop();
              toast('Анкета сохранена', 'success');
            }}
          />
        </Page>
      );
  }
}

export function App() {
  const ready = useStore(app, (s) => s.ready);
  const onboarded = useStore(app, (s) => !!s.profile && s.adult);
  const tab = useStore(nav, (s) => s.tab);
  const routes = useStore(nav, (s) => s.routes);
  const status = useStore(conn, (s) => s.status);
  const [mapMounted, setMapMounted] = useState(false);

  useEffect(() => {
    if (tab === 'map') setMapMounted(true);
  }, [tab]);

  useBackButton(routes.length ? pop : null);
  useConnToasts();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && nav.get().routes.length) pop();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!ready) {
    return (
      <div className="splash" aria-busy="true">
        <div className="splash-logo">👋</div>
      </div>
    );
  }

  if (!onboarded) {
    return (
      <div className="app">
        <main className="tabs">
          <div className="tab-panel">
            <Onboarding />
          </div>
        </main>
        <Toasts />
      </div>
    );
  }

  return (
    <div className="app">
      <main className="tabs">
        <div className="tab-panel" hidden={tab !== 'here'}>
          <Here />
        </div>
        {mapMounted ? (
          <div className="tab-panel tab-panel-map" hidden={tab !== 'map'}>
            <Suspense fallback={<div className="map-screen map-loading">Загружаем карту…</div>}>
              <MapScreen visible={tab === 'map'} />
            </Suspense>
          </div>
        ) : null}
        <div className="tab-panel" hidden={tab !== 'me'}>
          <Me />
        </div>
      </main>
      <nav className="tabbar" aria-label="Разделы">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`tabbar-item${tab === t.id ? ' is-on' : ''}`}
            aria-current={tab === t.id ? 'page' : undefined}
            onClick={() => {
              if (tab !== t.id) haptics.select();
              setTab(t.id);
            }}
          >
            <span className="tabbar-icon" aria-hidden>
              {t.icon}
            </span>
            <span className="tabbar-label">{t.label}</span>
          </button>
        ))}
      </nav>
      {routes.map((r, i) => (
        <RouteView key={`${r.kind}-${i}`} route={r} />
      ))}
      {status === 'ask_wifi' ? <WifiQuestion /> : null}
      <Toasts />
    </div>
  );
}
