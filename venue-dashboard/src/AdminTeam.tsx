// Команда администраторов (только владелец): права участников и приглашения по одноразовой ссылке.
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import {
  ADMIN_PERMISSIONS,
  ADMIN_ROLE_PRESETS,
  permissionsInputSchema,
  type AdminInvite,
  type AdminMember,
  type AdminPermission,
  type TeamResponse,
} from '@ryadom/shared';
import { api, errorMessage, openInTelegram, zodFieldErrors, type FieldErrors } from './api';
import { permsShort, presetOf, roleName, samePerms, sortPerms } from './access';
import { formatDate, formatDateTime } from './format';
import { Avatar, Banner, Field, Loading, RoleBadge, useCopy } from './ui';

const SHARE_TEXT = 'Приглашение в команду «Рядом»';
const shareUrl = (link: string) =>
  `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(SHARE_TEXT)}`;
const tgProfile = (username: string) => `https://t.me/${encodeURIComponent(username)}`;

export function TeamPage() {
  const [team, setTeam] = useState<TeamResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  // только что созданное приглашение — показываем ссылку крупно
  const [created, setCreated] = useState<AdminInvite | null>(null);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    api
      .team()
      .then((t) => !cancelled && setTeam(t))
      .catch((e) => !cancelled && setError(errorMessage(e)));
    return () => {
      cancelled = true;
    };
  }, [reload]);

  const removeMember = (m: AdminMember) => {
    setTeam((t) => t && { ...t, admins: t.admins.filter((x) => x.tgId !== m.tgId) });
    setNotice(`Права сняты: ${m.name || `id ${m.tgId}`}. Доступ к разделу «Модерация» закрыт.`);
  };

  const revoke = (code: string) => {
    setTeam((t) => t && { ...t, invites: t.invites.filter((x) => x.code !== code) });
    setCreated((c) => (c?.code === code ? null : c));
  };

  const now = Date.now();
  const invites = team?.invites.filter((i) => i.expiresAt > now) ?? [];

  return (
    <div className="stack">
      <div className="tab-intro">
        <p className="muted">
          Приглашайте помощников по ссылке и решайте, что им можно.
        </p>
        <button type="button" className="btn btn-secondary btn-small" onClick={() => setReload((n) => n + 1)}>
          ↻ Обновить
        </button>
      </div>

      {error && (
        <Banner kind="error" onRetry={() => setReload((n) => n + 1)}>
          {error}
        </Banner>
      )}
      {!team && !error && <Loading />}

      {team && (
        <>
          <OwnerCard owner={team.owner} />

          <section className="stack team-section" aria-labelledby="team-admins">
            <h2 className="group-title" id="team-admins">
              Администраторы <span className="count">{team.admins.length}</span>
            </h2>
            {notice && <Banner kind="success">{notice}</Banner>}
            {team.admins.length === 0 ? (
              <div className="card empty-card">
                <span className="empty-icon" aria-hidden="true">
                  🧑‍🤝‍🧑
                </span>
                <p>Пока никого. Пригласите первого администратора — форма ниже.</p>
              </div>
            ) : (
              <ul className="admin-list">
                {team.admins.map((m) => (
                  <li key={m.tgId}>
                    <MemberCard
                      member={m}
                      onSaved={(t) => {
                        setTeam(t);
                        setNotice(null);
                      }}
                      onRemoved={() => removeMember(m)}
                    />
                  </li>
                ))}
              </ul>
            )}
          </section>

          <InviteCard
            created={created}
            onCreated={(t) => {
              const known = new Set(team.invites.map((i) => i.code));
              // новое приглашение — последнее в списке; ищем по коду на случай другого порядка
              setCreated(t.invites.find((i) => !known.has(i.code)) ?? t.invites[t.invites.length - 1] ?? null);
              setTeam(t);
            }}
            onAnother={() => setCreated(null)}
          />

          {invites.length > 0 && <PendingInvites invites={invites} onRevoked={revoke} />}
        </>
      )}
    </div>
  );
}

// ── Владелец ───────────────────────────────────────────────────────────────

function OwnerCard({ owner }: { owner: TeamResponse['owner'] }) {
  return (
    <section className="card member-head owner-card" aria-label="Владелец">
      <Avatar name={owner?.name || 'Владелец'} owner />
      <div className="member-title">
        <h3>{owner ? owner.name || 'Владелец' : 'Владелец не назначен'}</h3>
        <p className="muted small">
          {owner?.username ? (
            <a href={tgProfile(owner.username)} target="_blank" rel="noreferrer">
              @{owner.username}
            </a>
          ) : owner ? (
            <>
              id <span className="mono">{owner.tgId}</span>
            </>
          ) : (
            'Задаётся в настройках бота'
          )}
        </p>
      </div>
      <RoleBadge role="owner" />
    </section>
  );
}

// ── Администратор ──────────────────────────────────────────────────────────

function MemberCard({
  member: m,
  onSaved,
  onRemoved,
}: {
  member: AdminMember;
  onSaved: (t: TeamResponse) => void;
  onRemoved: () => void;
}) {
  const [perms, setPerms] = useState<AdminPermission[]>(m.permissions);
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const serverKey = sortPerms(m.permissions).join(',');

  // сервер вернул другие права (сохранили или обновили список) — показываем их
  useEffect(() => {
    setPerms(m.permissions);
  }, [serverKey]); // m.permissions — новый массив при каждом ответе; сравниваем по составу

  const dirty = !samePerms(perms, m.permissions);
  const empty = perms.length === 0;
  const who = m.name || (m.username ? `@${m.username}` : `id ${m.tgId}`);

  async function save() {
    if (empty) return;
    setBusy('save');
    setError(null);
    setSaved(false);
    try {
      onSaved(await api.updateAdmin(m.tgId, { permissions: sortPerms(perms) }));
      setSaved(true);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    const ok = window.confirm(
      `Снять права администратора?\n\n${who} сразу потеряет доступ к разделу «Модерация». Вернуть права можно только новым приглашением.`,
    );
    if (!ok) return;
    setBusy('remove');
    setError(null);
    try {
      await api.removeAdmin(m.tgId);
      onRemoved();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(null);
    }
  }

  return (
    <article className="card member-card">
      <header className="member-head">
        <Avatar name={m.name || m.username || '?'} />
        <div className="member-title">
          <h3>{m.name || 'Без имени'}</h3>
          <p className="muted small">
            {m.username ? (
              <a href={tgProfile(m.username)} target="_blank" rel="noreferrer">
                @{m.username}
              </a>
            ) : (
              <>
                id <span className="mono">{m.tgId}</span>
              </>
            )}{' '}
            · в команде с {formatDate(m.addedAt)}
          </p>
          <p className="member-tags">
            <span className="pill pill-accent">{roleName(m.permissions)}</span>
            {m.label && <span className="member-label">🏷 {m.label}</span>}
          </p>
        </div>
      </header>

      <PermissionChecks
        name={`member-${m.tgId}`}
        value={perms}
        onChange={(p) => {
          setPerms(p);
          setSaved(false);
        }}
        disabled={busy !== null}
        error={empty ? 'Оставьте хотя бы одно право или нажмите «Снять права»' : undefined}
      />

      {error && <Banner kind="error">{error}</Banner>}
      {saved && !dirty && <Banner kind="success">Права сохранены — они уже действуют.</Banner>}

      <div className="admin-actions member-actions">
        <button
          type="button"
          className={`btn ${dirty ? 'btn-primary' : 'btn-secondary'}`}
          disabled={!dirty || empty || busy !== null}
          onClick={() => void save()}
        >
          {busy === 'save' ? 'Сохраняем…' : 'Сохранить'}
        </button>
        {dirty && (
          <button type="button" className="btn btn-ghost" disabled={busy !== null} onClick={() => setPerms(m.permissions)}>
            Отменить
          </button>
        )}
        <button
          type="button"
          className="btn btn-danger-ghost push-right"
          disabled={busy !== null}
          onClick={() => void remove()}
        >
          {busy === 'remove' ? 'Снимаем…' : 'Снять права'}
        </button>
      </div>
    </article>
  );
}

// ── Чекбоксы прав ──────────────────────────────────────────────────────────

function PermissionChecks(props: {
  name: string;
  value: AdminPermission[];
  onChange: (perms: AdminPermission[]) => void;
  disabled?: boolean;
  error?: string | undefined;
}) {
  const toggle = (id: AdminPermission) =>
    props.onChange(sortPerms(props.value.includes(id) ? props.value.filter((p) => p !== id) : [...props.value, id]));

  return (
    <fieldset className={`perm-list${props.error ? ' has-error' : ''}`} disabled={props.disabled}>
      <legend className="field-label">Права</legend>
      {ADMIN_PERMISSIONS.map((p) => {
        const on = props.value.includes(p.id);
        return (
          <label key={p.id} className={`perm${on ? ' on' : ''}`}>
            <input type="checkbox" name={props.name} checked={on} onChange={() => toggle(p.id)} />
            <span className="perm-text">
              <span className="perm-label">{p.label}</span>
              <span className="perm-hint">{p.hint}</span>
            </span>
          </label>
        );
      })}
      {props.error && (
        <p className="field-error" role="alert">
          {props.error}
        </p>
      )}
    </fieldset>
  );
}

// ── Приглашение ────────────────────────────────────────────────────────────

type PresetId = (typeof ADMIN_ROLE_PRESETS)[number]['id'] | 'custom';
const PRESET_OPTIONS: { id: PresetId; label: string }[] = [
  ...ADMIN_ROLE_PRESETS.map((r) => ({ id: r.id, label: r.label })),
  { id: 'custom', label: 'Своё' },
];

function InviteCard(props: {
  created: AdminInvite | null;
  onCreated: (t: TeamResponse) => void;
  onAnother: () => void;
}) {
  const [preset, setPreset] = useState<PresetId>('moderator');
  const [custom, setCustom] = useState<AdminPermission[]>(['venues.review']);
  const [label, setLabel] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const presetPerms = (id: PresetId): AdminPermission[] =>
    id === 'custom' ? custom : [...(ADMIN_ROLE_PRESETS.find((r) => r.id === id)?.permissions ?? [])];
  const permissions = presetPerms(preset);

  function choose(id: PresetId) {
    // «Своё» начинается с прав выбранной роли — проще убрать лишнее, чем собирать с нуля
    if (id === 'custom' && preset !== 'custom') setCustom(presetPerms(preset));
    setPreset(id);
    setErrors({});
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const input = { permissions, ...(label.trim() ? { label: label.trim() } : {}) };
    const parsed = permissionsInputSchema.safeParse(input);
    if (!parsed.success) {
      setErrors(zodFieldErrors(parsed.error.issues));
      return;
    }
    setErrors({});
    setBusy(true);
    setError(null);
    try {
      props.onCreated(await api.createInvite(input));
      setLabel('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack invite-card" aria-labelledby="invite-title">
      <div>
        <h2 className="card-title" id="invite-title">
          Пригласить администратора
        </h2>
        <p className="card-sub">Создайте одноразовую ссылку и отправьте её человеку в Telegram.</p>
      </div>

      {props.created ? (
        <NewInvite invite={props.created} onAnother={props.onAnother} />
      ) : (
        <form className="stack invite-form" onSubmit={(e) => void submit(e)} noValidate>
          <div className="field">
            <span className="field-label" id="invite-role">
              Роль
            </span>
            <div className="segmented segmented-wrap" role="radiogroup" aria-labelledby="invite-role">
              {PRESET_OPTIONS.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  role="radio"
                  aria-checked={preset === o.id}
                  className={preset === o.id ? 'active' : undefined}
                  onClick={() => choose(o.id)}
                >
                  {o.label}
                </button>
              ))}
            </div>
            {preset !== 'custom' && (
              <ul className="perm-summary" aria-label="Права роли">
                {ADMIN_PERMISSIONS.map((p) => {
                  const on = permissions.includes(p.id);
                  return (
                    <li key={p.id} className={on ? 'on' : 'off'}>
                      <span className="perm-mark" aria-hidden="true">
                        {on ? '✓' : '—'}
                      </span>
                      <span>
                        {p.label}
                        <span className="visually-hidden">{on ? ' — да' : ' — нет'}</span>
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {preset === 'custom' && (
            <PermissionChecks
              name="invite-perms"
              value={custom}
              onChange={(p) => {
                setCustom(p);
                setErrors({});
              }}
              disabled={busy}
              error={errors.permissions}
            />
          )}

          <Field
            label="Подпись"
            htmlFor="invite-label"
            optional
            error={errors.label}
            hint="Видна только вам в списке команды — чтобы не путать администраторов."
          >
            <input
              id="invite-label"
              value={label}
              maxLength={60}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Аня, модератор Москвы"
              autoComplete="off"
            />
          </Field>

          {error && <Banner kind="error">{error}</Banner>}

          <div className="form-actions">
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? 'Создаём…' : 'Создать ссылку'}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

/** Отправить ссылку: внутри Telegram — родным окном «Поделиться», в браузере — t.me в новой вкладке */
function ShareLink({ link, className, children }: { link: string; className: string; children: ReactNode }) {
  const url = shareUrl(link);
  return (
    <a
      className={className}
      href={url}
      target="_blank"
      rel="noreferrer"
      onClick={(e) => {
        if (openInTelegram(url)) e.preventDefault();
      }}
    >
      {children}
    </a>
  );
}

function NewInvite({ invite, onAnother }: { invite: AdminInvite; onAnother: () => void }) {
  const { copied, failed, copy } = useCopy();
  const preset = presetOf(invite.permissions);

  return (
    <div className="invite-ready" role="status">
      <div className="invite-ready-head">
        <span className="invite-ready-icon" aria-hidden="true">
          ✓
        </span>
        <div>
          <h3>Ссылка готова</h3>
          <p className="small muted">
            {preset ? preset.label : `Свои права: ${permsShort(invite.permissions)}`}
            {invite.label && ` · ${invite.label}`}
          </p>
        </div>
      </div>

      <p className="mono invite-link" aria-label="Ссылка-приглашение">
        {invite.link}
      </p>

      <div className="invite-actions">
        <button type="button" className="btn btn-primary" onClick={() => copy(invite.link)}>
          {copied ? '✓ Скопировано' : 'Копировать'}
        </button>
        <ShareLink link={invite.link} className="btn btn-secondary">
          <span aria-hidden="true">✈️</span> Отправить в Telegram
        </ShareLink>
      </div>
      {failed && <p className="field-error">Не удалось скопировать — выделите ссылку и скопируйте вручную.</p>}

      <p className="invite-expiry">
        <span aria-hidden="true">⏳</span> Действует до {formatDateTime(invite.expiresAt)}
      </p>
      <p className="small muted">
        Ссылка одноразовая и действует 24 часа. Когда приглашённый откроет её в Telegram, бот назначит права и сообщит
        вам.
      </p>
      <button type="button" className="link invite-another" onClick={onAnother}>
        Создать ещё одну ссылку
      </button>
    </div>
  );
}

// ── Ожидающие приглашения ──────────────────────────────────────────────────

function PendingInvites({ invites, onRevoked }: { invites: AdminInvite[]; onRevoked: (code: string) => void }) {
  const { copied, copy } = useCopy();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function revoke(inv: AdminInvite) {
    if (!window.confirm(`Отозвать приглашение${inv.label ? ` «${inv.label}»` : ''}?\n\nСсылка перестанет работать.`)) return;
    setBusy(inv.code);
    setError(null);
    try {
      await api.revokeInvite(inv.code);
      onRevoked(inv.code);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="card" aria-labelledby="invites-title">
      <h2 className="card-title" id="invites-title">
        Ждут ответа <span className="count">{invites.length}</span>
      </h2>
      {error && <Banner kind="error">{error}</Banner>}
      <ul className="rows">
        {invites.map((inv) => {
          const preset = presetOf(inv.permissions);
          return (
            <li key={inv.code} className="row invite-row">
              <span className="row-icon" aria-hidden="true">
                🔗
              </span>
              <div className="row-body">
                <div className="row-title">
                  {inv.label || <span className="muted-italic">Без подписи</span>}
                  <span className="pill pill-accent">{roleName(inv.permissions)}</span>
                </div>
                <div className="row-meta">
                  {!preset && `${permsShort(inv.permissions)} · `}до {formatDateTime(inv.expiresAt)}
                </div>
              </div>
              <div className="row-actions">
                <button type="button" className="btn btn-small btn-secondary" onClick={() => copy(inv.link, inv.code)}>
                  {copied === inv.code ? '✓ Скопировано' : 'Копировать'}
                </button>
                <button
                  type="button"
                  className="btn btn-small btn-danger-ghost"
                  disabled={busy === inv.code}
                  onClick={() => void revoke(inv)}
                >
                  {busy === inv.code ? 'Отзываем…' : 'Отозвать'}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
