// Точка входа для деплоя без Workers Static Assets: статика встроена в код (src/static.generated.ts).
import worker from './index';
import type { Env } from './env';
import { STATIC } from './static.generated';

export { MapDO, RegistryDO, ZoneDO } from './index';

function decode(base64: string): Uint8Array {
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function serveStatic(url: URL): Response {
  let p = url.pathname;
  if (p.endsWith('/')) p += 'index.html';
  let file = STATIC[p];
  // SPA: неизвестные пути внутри кабинета — его index.html, остальные — Mini App
  if (!file) file = p.startsWith('/cabinet/') ? STATIC['/cabinet/index.html'] : STATIC['/index.html'];
  if (!file) return new Response('Not found', { status: 404 });
  const hashed = /\/assets\//.test(p);
  return new Response(file.text ?? decode(file.base64 ?? ''), {
    headers: {
      'content-type': file.type,
      'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
      'x-content-type-options': 'nosniff',
    },
  });
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/cabinet') return Response.redirect(`${url.origin}/cabinet/`, 301);
    if (!url.pathname.startsWith('/api/') && (req.method === 'GET' || req.method === 'HEAD')) return serveStatic(url);
    return worker.fetch(req, env, ctx);
  },
} satisfies ExportedHandler<Env>;
