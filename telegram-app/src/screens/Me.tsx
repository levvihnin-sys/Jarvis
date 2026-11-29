import { CHECKIN_OPTIONS, GEO_POINT_GRID_M, GEO_RADIUS_M } from '@ryadom/shared';
import { GeoNote } from '../components/cards';
import { Avatar, Banner, Button, Chip, Empty, Label, SectionTitle, Toggle } from '../components/ui';
import { conn } from '../connection';
import { interestLabel } from '../format';
import { app, effectiveProfile, push, toast, unblockPeer, updateSettings, wipeAll } from '../state';
import { useStore } from '../store';
import { confirmDialog, haptics, isMock } from '../telegram';

const STATUS_TEXT: Record<string, string> = {
  online: 'подключено',
  connecting: 'подключаемся…',
  retrying: 'нет связи, повторяем',
  stopped: 'отключено',
  left: 'вы ушли из места',
  no_wifi: 'ждём Wi‑Fi места',
  ask_wifi: 'ждём ответа про Wi‑Fi',
  idle: 'не подключено',
};

export function Me() {
  const state = useStore(app, (s) => s);
  const status = useStore(conn, (s) => s.status);
  const botUsername = useStore(conn, (s) => s.botUsername);
  const geo = useStore(conn, (s) => s.geo);
  const geoCanOpenSettings = useStore(conn, (s) => s.geoCanOpenSettings);
  const profile = effectiveProfile(state);
  const { settings, blocked } = state;
  if (!profile) return null;

  return (
    <div className="screen-scroll me">
      <div className="card me-card">
        <div className="me-row">
          <Avatar avatar={profile.avatar} photo={profile.photo} size={64} />
          <div className="me-text">
            <div className="me-name">
              {profile.nickname}
              {profile.age ? <span className="muted">, {profile.age}</span> : null}
            </div>
            {profile.status ? <div className="muted small clamp-2">📍 {profile.status}</div> : null}
          </div>
          <Button kind="secondary" size="small" onClick={() => push({ kind: 'edit' })}>
            Изменить
          </Button>
        </div>
        <div className="wrap">
          {profile.interests.map((i) => (
            <Chip key={i} small label={interestLabel(i)} />
          ))}
        </div>
      </div>

      <section className="section">
        <SectionTitle>Отметка</SectionTitle>
        <div className="card">
          <Label>Оставаться видимым после закрытия</Label>
          <div className="wrap">
            {CHECKIN_OPTIONS.map((o) => (
              <Chip
                key={o.minutes}
                label={o.label}
                selected={settings.minutes === o.minutes}
                onClick={() => void updateSettings({ minutes: o.minutes })}
              />
            ))}
          </div>
          <div className="field-hint">
            Столько вас будут видеть в месте, где вы отметились, даже если закрыть «Рядом». «Уйти» на вкладке «Здесь» снимает
            отметку сразу.
          </div>
        </div>
      </section>

      <section className="section">
        <SectionTitle>Если нет Wi‑Fi</SectionTitle>
        <div className="card card-flush">
          <Toggle
            checked={settings.geoNearby}
            onChange={(v) => void updateSettings({ geoNearby: v })}
            label="Искать людей рядом по геолокации"
            hint={`Если включён VPN или нет Wi‑Fi — найдём людей в радиусе ~${GEO_RADIUS_M} м. Координаты огрубляются до ${GEO_POINT_GRID_M} м и используются только для этого.`}
          />
          {settings.geoNearby && (geo === 'denied' || geo === 'unavailable') ? (
            <div className="toggle-note">
              <GeoNote geo={geo} canOpenSettings={geoCanOpenSettings} />
            </div>
          ) : null}
        </div>
      </section>

      <section className="section">
        <SectionTitle>Уведомления</SectionTitle>
        <div className="card card-flush">
          <Toggle
            checked={settings.notify}
            onChange={(v) => void updateSettings({ notify: v })}
            label="Сообщения от бота"
            hint={`«👋 Вам помахали» и «💫 Взаимно!» придут в чат с @${botUsername ?? 'RyadomNow_bot'}`}
          />
        </div>
      </section>

      <section className="section">
        <SectionTitle>Заблокированные</SectionTitle>
        {blocked.length === 0 ? (
          <div className="card">
            <p className="text muted">Никого. Заблокированные не видят вас, а вы — их.</p>
          </div>
        ) : (
          <div className="card card-list">
            {blocked
              .slice()
              .reverse()
              .map((b) => (
                <div key={b.pid} className="list-row">
                  <span className="list-row-text">{b.nickname}</span>
                  <Button
                    kind="ghost"
                    size="small"
                    onClick={() => {
                      void unblockPeer(b.pid);
                      toast(`${b.nickname} разблокирован(а)`);
                    }}
                  >
                    Разблокировать
                  </Button>
                </div>
              ))}
          </div>
        )}
      </section>

      <section className="section">
        <SectionTitle>Где хранятся данные</SectionTitle>
        <Banner>
          Анкета, настройки и список блокировок — на этом устройстве, в хранилище Telegram. Сервер держит анкету в памяти, пока
          вы отмечены, и показывает собеседникам только псевдоним. Telegram-контакт уходит только при взаимной симпатии.
        </Banner>
      </section>

      <section className="section">
        <Button
          kind="danger"
          block
          onClick={async () => {
            if (!(await confirmDialog('Удалить анкету, настройки и блокировки с этого устройства и снять отметку?'))) return;
            haptics.warning();
            await wipeAll();
          }}
        >
          Удалить мои данные
        </Button>
      </section>

      {isMock() ? (
        <Empty emoji="🧪" title="Демо-режим" text="Люди, заведение и карта — ненастоящие. Откройте «Рядом» через @RyadomNow_bot." />
      ) : null}
      <p className="footer-note">
        Рядом · @{botUsername ?? 'RyadomNow_bot'} · {STATUS_TEXT[status] ?? status}
      </p>
    </div>
  );
}
