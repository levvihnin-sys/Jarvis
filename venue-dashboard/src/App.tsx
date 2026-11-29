import { useEffect, useState } from 'react';
import type { Account, AuthResponse } from '@ryadom/shared';
import { ApiRequestError, api, getToken, onUnauthorized, setToken, type AuthMethods } from './api';
import { adminTabsFor } from './access';
import { AdminArea } from './Admin';
import { Login } from './Login';
import { VenueList } from './VenueList';
import { VenueEditor } from './VenueEditor';
import { Banner, Loading, Logo } from './ui';
import { hrefs, navigate, useRoute } from './routes';

// ── Приложение ──────────────────────────────────────────────────────────────

export function App() {
  const [token, setTokenState] = useState<string | null>(getToken);
  const [account, setAccount] = useState<Account | null>(null);
  // не удалось загрузить аккаунт (нет связи) — без него не знаем права администратора
  const [accountFailed, setAccountFailed] = useState(false);
  const [accountAttempt, setAccountAttempt] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  // какой бэкенд: Telegram-версия (модерация) или Node-сервер
  const [methods, setMethods] = useState<AuthMethods | null>(null);
  const route = useRoute();

  useEffect(() => {
    if (!token || methods) return;
    let cancelled = false;
    void api.authMethods().then((m) => !cancelled && setMethods(m));
    return () => {
      cancelled = true;
    };
  }, [token, methods]);

  useEffect(() => {
    onUnauthorized(() => {
      setTokenState(null);
      setAccount(null);
      setNotice('Сессия закончилась — войдите снова.');
    });
    return () => onUnauthorized(null);
  }, []);

  useEffect(() => {
    if (!token || account) return;
    let cancelled = false;
    setAccountFailed(false);
    api
      .me()
      .then((a) => !cancelled && setAccount(a))
      .catch((e) => {
        // 401 обработает onUnauthorized; без связи не покажем e-mail, а в админке предложим повторить
        if (!cancelled && !(e instanceof ApiRequestError && e.status === 401)) setAccountFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [token, account, accountAttempt]);

  function handleAuth(r: AuthResponse) {
    setToken(r.token);
    setTokenState(r.token);
    setAccount(r.account);
    setNotice(null);
  }

  function logout() {
    if (token) api.logout(token).catch(() => {});
    setToken(null);
    setTokenState(null);
    setAccount(null);
    setNotice(null);
    navigate(hrefs.list);
  }

  if (!token) return <Login notice={notice} onAuth={handleAuth} />;

  // Node-сервер прав не присылает — список пуст, ссылки на модерацию нет
  const adminTabs = adminTabsFor(account);

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-inner">
          <a href={hrefs.list} className="brand">
            <Logo size={30} />
            <span className="brand-name">Рядом</span>
            <span className="brand-sub">кабинет заведения</span>
          </a>
          <div className="topbar-right">
            {adminTabs.length > 0 && (
              <a
                href={hrefs.admin(adminTabs[0])}
                className={`btn btn-small ${route.page === 'admin' ? 'btn-secondary' : 'btn-ghost'} admin-link`}
                aria-current={route.page === 'admin' ? 'page' : undefined}
              >
                <span aria-hidden="true">🛡️</span> Модерация
              </a>
            )}
            {account && (
              <span className="account" title={account.email}>
                {account.email}
              </span>
            )}
            <button type="button" className="btn btn-ghost btn-small" onClick={logout}>
              Выйти
            </button>
          </div>
        </div>
      </header>
      <main className="container">
        {!methods ? (
          <Loading />
        ) : (
          <>
            {route.page === 'list' && <VenueList />}
            {route.page === 'new' && <VenueEditor key="new" venueId={null} tab="profile" telegram={methods.telegram} />}
            {route.page === 'venue' && (
              <VenueEditor key={route.id} venueId={route.id} tab={route.tab} telegram={methods.telegram} />
            )}
            {route.page === 'admin' &&
              (account ? (
                <AdminArea account={account} tab={route.tab} />
              ) : accountFailed ? (
                <Banner kind="error" onRetry={() => setAccountAttempt((n) => n + 1)}>
                  Не удалось загрузить права администратора. Проверьте подключение.
                </Banner>
              ) : (
                <Loading />
              ))}
          </>
        )}
      </main>
    </div>
  );
}
