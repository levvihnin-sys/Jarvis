import type { FastifyRequest } from 'fastify';
import type { Config } from './config';

export type ClientIp = (req: FastifyRequest) => string;

/** Адрес клиента: доверенный заголовок CDN (если настроен) или req.ip с учётом trustProxy. */
export function makeClientIp(config: Pick<Config, 'clientIpHeader'>): ClientIp {
  const header = config.clientIpHeader;
  return (req) => {
    if (header) {
      const raw = req.headers[header];
      const value = (Array.isArray(raw) ? raw[0] : raw)?.split(',')[0]?.trim();
      if (value) return value;
    }
    return req.ip;
  };
}
