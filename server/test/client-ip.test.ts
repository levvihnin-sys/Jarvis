import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { ServerMessage } from '@ryadom/shared';
import { startServer } from './helpers';

type Srv = Awaited<ReturnType<typeof startServer>>;
let srv: Srv | null = null;

afterEach(async () => {
  await srv?.app.close();
  srv = null;
});

async function whoami(url: string, headers: Record<string, string>) {
  const res = await fetch(`${url}/api/whoami`, { headers });
  return ((await res.json()) as { addressLabel: string | null }).addressLabel;
}

describe('client IP behind proxies', () => {
  it('TRUST_PROXY=1 trusts only the nearest proxy, so a forged X-Forwarded-For prefix is ignored', async () => {
    srv = await startServer({ TRUST_PROXY: '1' });
    // клиент подсунул 6.6.6.6, прокси дописал настоящий адрес 203.0.113.5
    expect(await whoami(srv.url, { 'x-forwarded-for': '6.6.6.6, 203.0.113.5' })).toBe('203.0.113.5');
  });

  it('CLIENT_IP_HEADER wins over X-Forwarded-For', async () => {
    srv = await startServer({ TRUST_PROXY: 'true', CLIENT_IP_HEADER: 'CF-Connecting-IP' });
    expect(await whoami(srv.url, { 'x-forwarded-for': '6.6.6.6', 'cf-connecting-ip': '198.51.100.7' })).toBe(
      '198.51.100.7',
    );
    // без заголовка CDN — обычный X-Forwarded-For
    expect(await whoami(srv.url, { 'x-forwarded-for': '192.0.2.44' })).toBe('192.0.2.44');
  });

  it('presence zones use the same client IP', async () => {
    srv = await startServer({ TRUST_PROXY: 'true', CLIENT_IP_HEADER: 'cf-connecting-ip' });
    const ws = new WebSocket(`${srv.url.replace('http', 'ws')}/ws`, {
      headers: { 'cf-connecting-ip': '198.51.100.9', 'x-forwarded-for': '6.6.6.6' },
    });
    const challenge = await new Promise<ServerMessage>((resolve) => ws.once('message', (d) => resolve(JSON.parse(String(d)))));
    expect(challenge.t).toBe('challenge');
    const res = await fetch(`${srv.url}/api/whoami`, { headers: { 'cf-connecting-ip': '198.51.100.9' } });
    expect(((await res.json()) as { networkKey: string }).networkKey).toBe('4:198.51.100.9');
    ws.close();
  });
});
