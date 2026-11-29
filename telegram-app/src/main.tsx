import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { venueIdFromStartParam } from '@ryadom/shared';
import './styles.css';
import { App } from './App';
import { configureApi } from './api';
import { bindEnvironment, configure, type SocketFactory, type SocketLike } from './connection';
import { installMock, shouldMock } from './mock';
import { app, boot, buildHello } from './state';
import { initTelegram, tg } from './telegram';

let socketFactory: SocketFactory = (url) => new WebSocket(url) as unknown as SocketLike;
let fetcher: ((input: string, init?: RequestInit) => Promise<Response>) | undefined;

// Вне Telegram (пустой initData) или с ?mock=1 — демо-режим без сервера.
if (shouldMock()) {
  const mock = installMock();
  socketFactory = mock.socketFactory;
  fetcher = mock.fetcher;
}

initTelegram();
const webApp = tg();
configureApi({ initData: webApp.initData, fetcher });
configure({
  initData: webApp.initData,
  platform: webApp.platform,
  qr: venueIdFromStartParam(webApp.initDataUnsafe?.start_param),
  socketFactory,
  hello: buildHello,
  geoEnabled: () => app.get().settings.geoNearby,
});
bindEnvironment();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

void boot();
