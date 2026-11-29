// Модерация заведений (Telegram-версия): заявки, проверка реквизитов, решения.
import { useEffect, useState, type FormEvent } from 'react';
import { REJECT_REASONS, VENUE_STATUSES, type AdminVenue, type VenueStatus } from '@ryadom/shared';
import { ApiRequestError, api, errorMessage } from './api';
import { categoryOf, formatDateTime } from './format';
import { Banner, Field, Loading, StatusPill, venueStatusInfo } from './ui';

const EMPTY: Record<VenueStatus, { icon: string; text: string }> = {
  pending: { icon: '🎉', text: 'Новых заявок нет — все заведения проверены.' },
  verified: { icon: '🏪', text: 'Подтверждённых заведений пока нет.' },
  rejected: { icon: '📭', text: 'Отклонённых заявок нет.' },
  suspended: { icon: '🛡️', text: 'Заблокированных заведений нет.' },
};

export function AdminPage() {
  const [filter, setFilter] = useState<VenueStatus>('pending');
  const [venues, setVenues] = useState<AdminVenue[] | null>(null);
  const [error, setError] = useState<{ message: string; forbidden: boolean } | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setVenues(null);
    setError(null);
    api
      .adminVenues(filter)
      .then((list) => !cancelled && setVenues(list))
      .catch((e) => {
        if (cancelled) return;
        const forbidden = e instanceof ApiRequestError && e.status === 403;
        setError({ message: forbidden ? 'Раздел только для модераторов.' : errorMessage(e), forbidden });
      });
    return () => {
      cancelled = true;
    };
  }, [filter, reload]);

  const replace = (v: AdminVenue) => setVenues((list) => list?.map((x) => (x.id === v.id ? v : x)) ?? null);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Модерация</h1>
          <p className="muted">Проверьте ИНН, адрес и Wi‑Fi — гости увидят заведение только после подтверждения.</p>
        </div>
        <button type="button" className="btn btn-secondary btn-small" onClick={() => setReload((n) => n + 1)}>
          ↻ Обновить
        </button>
      </div>

      <div className="chips admin-filters" role="radiogroup" aria-label="Статус заявок">
        {VENUE_STATUSES.map((s) => (
          <button
            key={s.id}
            type="button"
            role="radio"
            aria-checked={filter === s.id}
            className={`chip chip-status chip-status-${s.id}${filter === s.id ? ' on' : ''}`}
            onClick={() => setFilter(s.id)}
          >
            {s.label}
            {filter === s.id && venues ? <span className="chip-count">{venues.length}</span> : null}
          </button>
        ))}
      </div>

      {error && (
        <Banner kind="error" onRetry={error.forbidden ? undefined : () => setReload((n) => n + 1)}>
          {error.message}
        </Banner>
      )}
      {!venues && !error && <Loading />}

      {venues && venues.length === 0 && (
        <div className="card empty-card">
          <span className="empty-icon" aria-hidden="true">
            {EMPTY[filter].icon}
          </span>
          <p>{EMPTY[filter].text}</p>
        </div>
      )}

      {venues && venues.length > 0 && (
        <ul className="admin-list">
          {venues.map((v) => (
            <li key={v.id}>
              <AdminVenueCard venue={v} filter={filter} onChange={replace} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

// ── Карточка заявки ─────────────────────────────────────────────────────────

const yandexMaps = (lat: number, lon: number) => `https://yandex.ru/maps/?pt=${lon},${lat}&z=17&l=map`;
const rusprofile = (inn: string) => `https://www.rusprofile.ru/search?query=${encodeURIComponent(inn)}`;
const telHref = (phone: string) => `tel:${phone.replace(/[^\d+]/g, '')}`;

type Decision = 'rejected' | 'suspended';
type ReasonId = (typeof REJECT_REASONS)[number]['id'] | 'other';

function AdminVenueCard({
  venue: v,
  filter,
  onChange,
}: {
  venue: AdminVenue;
  filter: VenueStatus;
  onChange: (v: AdminVenue) => void;
}) {
  const [decision, setDecision] = useState<Decision | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<VenueStatus | null>(null);
  const cat = categoryOf(v.category);
  const m = v.moderation;

  async function apply(status: VenueStatus, note: string | null) {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const updated = await api.setVenueStatus(v.id, { status, note });
      onChange(updated);
      setDecision(null);
      setDone(updated.moderation.status);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const ownerLink = v.owner.username ? (
    <a href={`https://t.me/${encodeURIComponent(v.owner.username)}`} target="_blank" rel="noreferrer">
      @{v.owner.username}
    </a>
  ) : null;

  return (
    <article className={`card admin-card admin-card-${m.status}`}>
      <header className="admin-card-head">
        <span className="venue-emoji" aria-hidden="true">
          {cat.emoji}
        </span>
        <div className="admin-card-title">
          <h2>{v.name}</h2>
          <p className="muted small">
            {cat.label}
            {!v.published && ' · черновик'}
          </p>
        </div>
        <StatusPill status={m.status} className="admin-card-status" />
      </header>

      {m.note && (
        <p className={`admin-note admin-note-${m.status}`}>
          <b>{m.status === 'verified' ? 'Заметка' : 'Причина'}:</b> {m.note}
        </p>
      )}

      <dl className="facts">
        <div>
          <dt>Адрес</dt>
          <dd>
            {v.address || <span className="muted">не указан</span>}
            {v.lat !== null && v.lon !== null ? (
              <>
                {' '}
                <a className="fact-link" href={yandexMaps(v.lat, v.lon)} target="_blank" rel="noreferrer">
                  Яндекс Карты ↗
                </a>
              </>
            ) : (
              <span className="muted"> · без точки на карте</span>
            )}
          </dd>
        </div>
        <div>
          <dt>ИНН</dt>
          <dd>
            {v.inn ? (
              <>
                <span className="mono">{v.inn}</span>{' '}
                <a className="fact-link" href={rusprofile(v.inn)} target="_blank" rel="noreferrer">
                  Проверить ↗
                </a>{' '}
                <a className="fact-link" href="https://egrul.nalog.ru/" target="_blank" rel="noreferrer">
                  ЕГРЮЛ ↗
                </a>
              </>
            ) : (
              <span className="text-warn">не указан</span>
            )}
          </dd>
        </div>
        <div>
          <dt>Телефон</dt>
          <dd>{v.phone ? <a href={telHref(v.phone)}>{v.phone}</a> : <span className="text-warn">не указан</span>}</dd>
        </div>
        <div>
          <dt>Владелец</dt>
          <dd>
            {ownerLink ?? v.owner.name}
            <span className="muted">
              {ownerLink && v.owner.name ? ` · ${v.owner.name}` : ''} · id <span className="mono">{v.owner.tgId}</span>
            </span>
          </dd>
        </div>
        <div>
          <dt>Заявка подана из</dt>
          <dd>{v.submittedFrom ?? <span className="muted">нет данных</span>}</dd>
        </div>
        <div>
          <dt>Wi‑Fi сети</dt>
          <dd>
            {v.networks.length ? (
              <ul className="fact-list">
                {v.networks.map((n) => (
                  <li key={n.id}>
                    📶 {n.ssid ?? <span className="muted-italic">любой SSID</span>} ·{' '}
                    <span className="mono">{n.addressLabel}</span>
                    {n.geo && <span className="muted"> · {n.geo}</span>}
                  </li>
                ))}
              </ul>
            ) : (
              <span className="muted">не привязаны</span>
            )}
          </dd>
        </div>
        <div>
          <dt>Жалобы гостей</dt>
          <dd>{v.reports ? <span className="text-danger">⚠️ {v.reports}</span> : <span className="muted">нет</span>}</dd>
        </div>
        <div>
          <dt>Подана</dt>
          <dd>{m.submittedAt ? formatDateTime(m.submittedAt) : <span className="muted">—</span>}</dd>
        </div>
        <div>
          <dt>Проверена</dt>
          <dd>{m.reviewedAt ? formatDateTime(m.reviewedAt) : <span className="muted">ещё нет</span>}</dd>
        </div>
        {v.description && (
          <div>
            <dt>Описание</dt>
            <dd className="admin-desc">{v.description}</dd>
          </div>
        )}
      </dl>

      {error && <Banner kind="error">{error}</Banner>}
      {done && !decision && (
        <Banner kind="success">
          Статус: «{venueStatusInfo(done).label}».
          {done !== 'pending' && ' Владелец получил уведомление в боте.'}
          {done !== filter && ' Карточка уйдёт из этого списка после обновления.'}
        </Banner>
      )}

      {decision ? (
        <ReasonPicker
          venueId={v.id}
          decision={decision}
          busy={busy}
          onCancel={() => setDecision(null)}
          onSubmit={(note) => void apply(decision, note)}
        />
      ) : (
        <div className="admin-actions">
          {m.status !== 'verified' && (
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void apply('verified', null)}>
              ✓ Подтвердить
            </button>
          )}
          {m.status !== 'rejected' && (
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setDecision('rejected')}>
              Отклонить
            </button>
          )}
          {m.status !== 'suspended' && (
            <button
              type="button"
              className="btn btn-danger-ghost"
              disabled={busy}
              onClick={() => setDecision('suspended')}
            >
              Заблокировать
            </button>
          )}
          {m.status !== 'pending' && (
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void apply('pending', null)}>
              Вернуть на проверку
            </button>
          )}
        </div>
      )}
    </article>
  );
}

// ── Причина отклонения / блокировки ─────────────────────────────────────────

function ReasonPicker(props: {
  venueId: string;
  decision: Decision;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (note: string) => void;
}) {
  const [reason, setReason] = useState<ReasonId | null>(null);
  const [comment, setComment] = useState('');
  const [touched, setTouched] = useState(false);
  const reject = props.decision === 'rejected';

  const preset = REJECT_REASONS.find((r) => r.id === reason);
  const text = comment.trim().replace(/[.\s]+$/, '');
  const note = preset ? (text ? `${preset.label}. ${text}` : preset.label) : text;
  const reasonError = touched && !reason ? 'Выберите причину' : undefined;
  const noteError = touched && reason && !note ? 'Опишите причину — её увидит владелец' : undefined;

  function submit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (!reason || !note) return;
    props.onSubmit(note);
  }

  return (
    <form className="decision" onSubmit={submit} noValidate>
      <h3>{reject ? 'Почему отклоняем?' : 'Почему блокируем?'}</h3>
      <div className={`reason-list${reasonError ? ' has-error' : ''}`} role="radiogroup" aria-label="Причина">
        {[...REJECT_REASONS, { id: 'other' as const, label: 'Другая причина' }].map((r) => (
          <label key={r.id} className={`reason${reason === r.id ? ' on' : ''}`}>
            <input
              type="radio"
              name={`reason-${props.venueId}`}
              checked={reason === r.id}
              onChange={() => setReason(r.id)}
            />
            {r.label}
          </label>
        ))}
      </div>
      {reasonError && (
        <p className="field-error" role="alert">
          {reasonError}
        </p>
      )}
      <Field
        label={reason === 'other' ? 'Причина' : 'Комментарий для владельца'}
        htmlFor={`reason-note-${props.venueId}`}
        optional={reason !== 'other'}
        error={noteError}
        hint={
          reject
            ? 'Владелец увидит причину в кабинете и в сообщении бота и сможет исправить заявку.'
            : 'Заведение скроется у гостей. Владелец увидит причину в кабинете и в сообщении бота.'
        }
      >
        <textarea
          id={`reason-note-${props.venueId}`}
          rows={2}
          maxLength={200}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          placeholder={reason === 'other' ? 'Например: по адресу другое заведение' : 'Что именно исправить'}
        />
      </Field>
      <div className="admin-actions">
        <button type="submit" className="btn btn-danger" disabled={props.busy}>
          {props.busy ? 'Сохраняем…' : reject ? 'Отклонить заявку' : 'Заблокировать'}
        </button>
        <button type="button" className="btn btn-ghost" disabled={props.busy} onClick={props.onCancel}>
          Отмена
        </button>
      </div>
    </form>
  );
}
