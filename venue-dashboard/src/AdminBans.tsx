// Баны пользователей (право users.bans): автоматические баны по жалобам и их досрочное снятие.
import { useEffect, useState } from 'react';
import type { UserBan } from '@ryadom/shared';
import { api, errorMessage } from './api';
import { formatDateTime } from './format';
import { Banner, Loading } from './ui';

function timeLeft(until: number): string {
  const h = Math.floor((until - Date.now()) / 3600e3);
  return h < 1 ? 'меньше часа' : `${h} ч`;
}

export function BansPage() {
  const [bans, setBans] = useState<UserBan[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setBans(null);
    setError(null);
    api
      .bans()
      .then((list) => !cancelled && setBans(list))
      .catch((e) => !cancelled && setError(errorMessage(e)));
    return () => {
      cancelled = true;
    };
  }, [reload]);

  return (
    <div className="stack">
      <div className="tab-intro">
        <p className="muted">
          Если на человека пожаловались несколько разных пользователей, «Рядом» автоматически закрывает ему доступ на 24
          часа. Снимите бан, если жалобы оказались ошибочными.
        </p>
        <button
          type="button"
          className="btn btn-secondary btn-small"
          onClick={() => {
            setNotice(null);
            setReload((n) => n + 1);
          }}
        >
          ↻ Обновить
        </button>
      </div>

      {notice && <Banner kind="success">{notice}</Banner>}
      {error && (
        <Banner kind="error" onRetry={() => setReload((n) => n + 1)}>
          {error}
        </Banner>
      )}
      {!bans && !error && <Loading />}

      {bans && bans.length === 0 && (
        <div className="card empty-card">
          <span className="empty-icon" aria-hidden="true">
            ✅
          </span>
          <p>Активных банов нет</p>
        </div>
      )}

      {bans && bans.length > 0 && (
        <section className="card" aria-labelledby="bans-title">
          <h2 className="card-title" id="bans-title">
            Активные баны <span className="count">{bans.length}</span>
          </h2>
          <ul className="rows">
            {bans.map((b) => (
              <BanRow
                key={b.tgId}
                ban={b}
                onUnbanned={() => {
                  setBans((list) => list?.filter((x) => x.tgId !== b.tgId) ?? null);
                  setNotice(`Бан снят: пользователь id ${b.tgId} снова может пользоваться «Рядом».`);
                }}
              />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function BanRow({ ban, onUnbanned }: { ban: UserBan; onUnbanned: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function unban() {
    if (!window.confirm(`Снять бан с пользователя id ${ban.tgId}?\n\nОн сразу снова сможет пользоваться «Рядом».`)) return;
    setBusy(true);
    setError(null);
    try {
      await api.unban(ban.tgId);
      onUnbanned();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <li className="row ban-row">
      <span className="row-icon" aria-hidden="true">
        🚫
      </span>
      <div className="row-body">
        <div className="row-title">
          <a href={`tg://user?id=${ban.tgId}`}>
            Пользователь id <span className="mono">{ban.tgId}</span>
          </a>
        </div>
        <div className="row-meta">
          до {formatDateTime(ban.until)} · осталось {timeLeft(ban.until)}
        </div>
        {error && <p className="field-error">{error}</p>}
      </div>
      <div className="row-actions">
        <button type="button" className="btn btn-small btn-secondary" disabled={busy} onClick={() => void unban()}>
          {busy ? 'Снимаем…' : 'Снять бан'}
        </button>
      </div>
    </li>
  );
}
