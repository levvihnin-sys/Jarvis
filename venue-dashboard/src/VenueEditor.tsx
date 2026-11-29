import { Suspense, lazy, useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  VENUE_CATEGORIES,
  innSchema,
  isValidInn,
  venueInputSchema,
  type Venue,
  type VenueCategory,
  type VenueInput,
  type VenueModeration,
} from '@ryadom/shared';
import { ApiRequestError, api, errorMessage, zodFieldErrors, type FieldErrors } from './api';
import { categoryOf, formatDateTime } from './format';
import type { Coords } from './MapPicker';
import { Networks } from './Networks';
import { Events } from './Events';
import { Stats } from './Stats';
import { Qr } from './Qr';
import { VENUE_TABS, hrefs, navigate, type VenueTab } from './routes';
import { Banner, Field, Loading, StatusPill, focusFirstError, venueStatusInfo } from './ui';

// Leaflet грузится отдельным чанком — экран входа и списки открываются быстрее.
const MapPicker = lazy(() => import('./MapPicker').then((m) => ({ default: m.MapPicker })));

/** telegram — бэкенд Telegram-версии (модерация, обязательные ИНН и телефон, привязка только текущей сети) */
export function VenueEditor({ venueId, tab, telegram }: { venueId: string | null; tab: VenueTab; telegram: boolean }) {
  const [venue, setVenue] = useState<Venue | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    if (!venueId) return;
    setError(null);
    api
      .venue(venueId)
      .then(setVenue)
      .catch((e) => setError(errorMessage(e)));
  }, [venueId]);

  useEffect(load, [load]);

  const back = (
    <a className="back-link" href={hrefs.list}>
      ‹ Все заведения
    </a>
  );

  if (!venueId) {
    return (
      <>
        {back}
        <div className="page-head">
          <div>
            <h1>Новое заведение</h1>
            <p className="muted">
              {telegram
                ? 'После сохранения заявка уйдёт модератору — обычно проверка занимает до суток. А пока привяжите Wi‑Fi сеть заведения.'
                : 'После сохранения привяжите Wi‑Fi сеть — так приложение гостей узнает заведение.'}
            </p>
          </div>
        </div>
        <VenueForm initial={null} telegram={telegram} onSaved={(v) => navigate(hrefs.venue(v.id, 'networks'))} />
      </>
    );
  }

  if (error) {
    return (
      <>
        {back}
        <Banner kind="error" onRetry={load}>
          {error}
        </Banner>
      </>
    );
  }
  if (!venue) return <Loading />;

  const cat = categoryOf(venue.category);
  return (
    <>
      {back}
      <div className="venue-head">
        <span className="venue-emoji venue-emoji-lg" aria-hidden="true">
          {cat.emoji}
        </span>
        <div className="venue-head-body">
          <h1>{venue.name}</h1>
          <p className="muted">
            {cat.label}
            {venue.address ? ` · ${venue.address}` : ''}
          </p>
        </div>
        <span className="venue-head-status">
          {venue.moderation ? (
            <>
              <StatusPill status={venue.moderation.status} />
              {!venue.published && <span className="pill pill-muted">Черновик</span>}
            </>
          ) : (
            <span className={`pill ${venue.published ? 'pill-success' : 'pill-muted'}`}>
              {venue.published ? 'Опубликовано' : 'Черновик'}
            </span>
          )}
        </span>
      </div>

      <nav className="tabs" aria-label="Разделы заведения">
        {VENUE_TABS.map((t) => (
          <a
            key={t.id}
            href={hrefs.venue(venue.id, t.id)}
            className={`tab${t.id === tab ? ' active' : ''}`}
            aria-current={t.id === tab ? 'page' : undefined}
          >
            {t.label}
          </a>
        ))}
      </nav>

      {tab === 'profile' && (
        <VenueForm
          key={venue.id}
          initial={venue}
          telegram={telegram}
          onSaved={setVenue}
          onDeleted={() => navigate(hrefs.list)}
        />
      )}
      {tab === 'networks' && <Networks venueId={venue.id} telegram={telegram || !!venue.moderation} />}
      {tab === 'events' && <Events venueId={venue.id} />}
      {tab === 'stats' && <Stats venueId={venue.id} />}
      {tab === 'qr' && <Qr venueId={venue.id} venueName={venue.name} />}
    </>
  );
}

// ── Статус модерации ────────────────────────────────────────────────────────

const STATUS_BANNER = {
  pending: 'warn',
  verified: 'success',
  rejected: 'error',
  suspended: 'error',
} as const;

function ModerationBanner({ moderation }: { moderation: VenueModeration }) {
  const { status, note, submittedAt } = moderation;
  const info = venueStatusInfo(status);
  return (
    <Banner kind={STATUS_BANNER[status]}>
      <p>
        <b>{info.label}.</b> {info.hint}
      </p>
      {note && status !== 'verified' && (
        <p className="banner-note">
          <b>Причина:</b> {note}
        </p>
      )}
      {status === 'rejected' && (
        <p className="banner-note">
          Сохраните исправленную форму кнопкой «Сохранить и отправить на проверку» внизу — заявка снова уйдёт
          модератору.
        </p>
      )}
      {status === 'pending' && submittedAt && (
        <p className="banner-note">Заявка отправлена {formatDateTime(submittedAt)}.</p>
      )}
    </Banner>
  );
}

// ── Форма профиля заведения ─────────────────────────────────────────────────

const MOVING_CATEGORIES: readonly string[] = ['train'];

/** Изменение этих полей у подтверждённого заведения отправляет его на повторную проверку */
const REVIEW_FIELDS = ['name', 'category', 'address', 'lat', 'lon', 'inn'] as const;

const RESUBMIT_CONFIRM =
  'Изменение названия, адреса или ИНН отправит заведение на повторную проверку — на это время гости его не увидят. Продолжить?';

function VenueForm(props: {
  initial: Venue | null;
  telegram: boolean;
  onSaved: (v: Venue) => void;
  onDeleted?: () => void;
}) {
  const init = props.initial;
  const moderation = init?.moderation;
  // Node-сервер реквизиты не проверяет — поля нужны только в Telegram-версии
  const needRequisites = props.telegram || !!moderation;
  const [name, setName] = useState(init?.name ?? '');
  const [category, setCategory] = useState<VenueCategory>(init?.category ?? 'cafe');
  const [description, setDescription] = useState(init?.description ?? '');
  const [address, setAddress] = useState(init?.address ?? '');
  const [published, setPublished] = useState(init?.published ?? true);
  const [coords, setCoords] = useState<Coords | null>(
    init && init.lat !== null && init.lon !== null ? { lat: init.lat, lon: init.lon } : null,
  );
  const [noCoords, setNoCoords] = useState(init ? init.lat === null : false);
  const [inn, setInn] = useState(init?.inn ?? '');
  const [phone, setPhone] = useState(init?.phone ?? '');
  const [busy, setBusy] = useState(false);
  const [fields, setFields] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saved, setSaved] = useState<'saved' | 'resubmitted' | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  function changeCategory(c: VenueCategory) {
    setCategory(c);
    // поезд движется — точка на карте ему обычно не нужна
    if (MOVING_CATEGORIES.includes(c) && !coords) setNoCoords(true);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    setSaved(null);
    const input: VenueInput = {
      name: name.trim(),
      category,
      description: description.trim(),
      address: address.trim(),
      published,
      lat: noCoords ? null : (coords?.lat ?? null),
      lon: noCoords ? null : (coords?.lon ?? null),
    };
    if (needRequisites) {
      input.inn = inn.trim() || null;
      input.phone = phone.trim() || null;
    }
    const parsed = venueInputSchema.safeParse(input);
    const errs: FieldErrors = parsed.success ? {} : zodFieldErrors(parsed.error.issues);
    if (!noCoords && !coords) errs.lat = 'Поставьте метку на карте или выберите «Без координат»';
    if (needRequisites && !input.inn) errs.inn = 'Укажите ИНН — по нему модератор проверит заведение';
    if (needRequisites && !input.phone) errs.phone = 'Укажите телефон заведения';
    if (Object.keys(errs).length) {
      setFields(errs);
      setFormError('Проверьте поля');
      focusFirstError(formRef.current);
      return;
    }
    setFields({});
    if (init && moderation?.status === 'verified') {
      const critical = REVIEW_FIELDS.some((f) => (init[f] ?? null) !== (input[f] ?? null));
      if (critical && !window.confirm(RESUBMIT_CONFIRM)) return;
    }
    setBusy(true);
    try {
      const v = init ? await api.updateVenue(init.id, input) : await api.createVenue(input);
      const resubmitted = !!moderation && moderation.status !== 'pending' && v.moderation?.status === 'pending';
      setSaved(resubmitted ? 'resubmitted' : 'saved');
      props.onSaved(v);
    } catch (err) {
      if (err instanceof ApiRequestError) setFields(err.fields);
      setFormError(errorMessage(err));
      focusFirstError(formRef.current);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!init) return;
    const ok = window.confirm(
      `Удалить «${init.name}»?\n\nWi‑Fi сети, события и статистика заведения будут удалены без возможности восстановления.`,
    );
    if (!ok) return;
    setBusy(true);
    try {
      await api.deleteVenue(init.id);
      props.onDeleted?.();
    } catch (err) {
      setFormError(errorMessage(err));
      setBusy(false);
    }
  }

  const coordError = fields.lat ?? fields.lon;
  // контрольную сумму проверяем сразу, как только набраны все цифры
  const innComplete = inn.length === 10 || inn.length === 12;
  const innError = fields.inn ?? (innComplete ? innSchema.safeParse(inn).error?.issues[0]?.message : undefined);
  const reviewed = !!moderation || (!init && needRequisites);
  const visibleAfterReview = reviewed && moderation?.status !== 'verified';

  const clearField = (key: string) =>
    setFields((f) => {
      if (!(key in f)) return f;
      const { [key]: _drop, ...rest } = f;
      return rest;
    });

  const submitLabel = busy
    ? 'Сохраняем…'
    : !init
      ? needRequisites
        ? 'Создать и отправить на проверку'
        : 'Создать заведение'
      : moderation?.status === 'rejected'
        ? 'Сохранить и отправить на проверку'
        : 'Сохранить изменения';

  return (
    <form ref={formRef} className="stack" onSubmit={submit} noValidate>
      {moderation && <ModerationBanner moderation={moderation} />}

      <section className="card stack">
        <h2 className="card-title">Основное</h2>
        <div className="grid-2">
          <Field label="Название" htmlFor="v-name" error={fields.name}>
            <input
              id="v-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={80}
              placeholder="Кофейня «Зерно»"
              aria-invalid={!!fields.name}
              autoFocus={!init}
            />
          </Field>
          <Field label="Категория" htmlFor="v-category" error={fields.category}>
            <select id="v-category" value={category} onChange={(e) => changeCategory(e.target.value as VenueCategory)}>
              {VENUE_CATEGORIES.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.emoji} {c.label}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field
          label="Описание"
          htmlFor="v-description"
          optional
          error={fields.description}
          hint={`Гости увидят его в приложении. ${description.length} / 1000`}
        >
          <textarea
            id="v-description"
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={1000}
            placeholder="Уютная кофейня у метро: настолки по пятницам, розетки у каждого стола"
          />
        </Field>
        <Field label="Адрес" htmlFor="v-address" optional error={fields.address} hint="Как его показать гостям — улица, дом, этаж">
          <input
            id="v-address"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            maxLength={200}
            placeholder="Москва, ул. Пятницкая, 12"
          />
        </Field>
        <label className="switch">
          <input type="checkbox" checked={published} onChange={(e) => setPublished(e.target.checked)} />
          <span className="switch-track" aria-hidden="true" />
          <span>
            <b>Опубликовано</b>
            <span className="switch-hint">
              {!published
                ? 'Черновик: гости пока не видят заведение.'
                : visibleAfterReview
                  ? 'Гости увидят заведение в приложении и на карте, когда модератор его подтвердит.'
                  : 'Гости видят заведение в приложении и на карте.'}
            </span>
          </span>
        </label>
      </section>

      {needRequisites && (
        <section className="card stack">
          <div>
            <h2 className="card-title">Реквизиты для проверки</h2>
            <p className="card-sub">Нужны модератору, чтобы проверить, что заведение настоящее. Гости их не видят.</p>
          </div>
          <div className="grid-2">
            <Field
              label="ИНН"
              htmlFor="v-inn"
              error={innError}
              hint={isValidInn(inn) ? '✓ ИНН прошёл проверку' : '10 цифр у организации, 12 — у ИП'}
            >
              <input
                id="v-inn"
                className="mono"
                value={inn}
                onChange={(e) => {
                  setInn(e.target.value.replace(/\D/g, '').slice(0, 12));
                  clearField('inn');
                }}
                inputMode="numeric"
                autoComplete="off"
                maxLength={12}
                placeholder="10 или 12 цифр"
                aria-invalid={!!innError}
              />
            </Field>
            <Field
              label="Телефон заведения"
              htmlFor="v-phone"
              error={fields.phone}
              hint="Модератор может позвонить, чтобы убедиться, что заведение работает"
            >
              <input
                id="v-phone"
                type="tel"
                value={phone}
                onChange={(e) => {
                  setPhone(e.target.value);
                  clearField('phone');
                }}
                inputMode="tel"
                autoComplete="tel"
                maxLength={21}
                placeholder="+7 999 123-45-67"
                aria-invalid={!!fields.phone}
              />
            </Field>
          </div>
        </section>
      )}

      <section className={`card stack${coordError ? ' has-error' : ''}`}>
        <div className="card-title-row">
          <h2 className="card-title">Место на карте</h2>
          <div className="segmented segmented-small" role="radiogroup" aria-label="Координаты">
            <button
              type="button"
              role="radio"
              aria-checked={!noCoords}
              className={!noCoords ? 'active' : ''}
              onClick={() => setNoCoords(false)}
            >
              Точка на карте
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={noCoords}
              className={noCoords ? 'active' : ''}
              onClick={() => setNoCoords(true)}
            >
              Без координат
            </button>
          </div>
        </div>
        {noCoords ? (
          <p className="muted no-coords">
            <span aria-hidden="true">🚆</span> Подходит для поездов и других заведений, которые перемещаются или не
            должны быть на карте. Гости увидят заведение, когда подключатся к его Wi‑Fi.
          </p>
        ) : (
          <Suspense fallback={<div className="map map-placeholder"><Loading label="Загружаем карту…" /></div>}>
            <MapPicker
              value={coords}
              onChange={(c) => {
                setCoords(c);
                setFields(({ lat: _lat, lon: _lon, ...rest }) => rest);
              }}
            />
          </Suspense>
        )}
        {coordError && !noCoords && <p className="field-error">{coordError}</p>}
      </section>

      {formError && <Banner kind="error">{formError}</Banner>}
      {saved && init && (
        <Banner kind="success">
          {saved === 'resubmitted'
            ? 'Изменения сохранены, заведение отправлено на проверку. Обычно она занимает до суток.'
            : 'Изменения сохранены'}
        </Banner>
      )}

      <div className="form-actions">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {submitLabel}
        </button>
        {!init && (
          <a className="btn btn-ghost" href={hrefs.list}>
            Отмена
          </a>
        )}
        {init && (
          <button type="button" className="btn btn-danger-ghost push-right" onClick={remove} disabled={busy}>
            Удалить заведение
          </button>
        )}
      </div>
    </form>
  );
}
