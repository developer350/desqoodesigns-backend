import type { FastifyServerOptions } from 'fastify';
import type { Env } from './env.js';

export function createLoggerConfig(
  env: Pick<Env, 'LOG_LEVEL' | 'NODE_ENV'>,
): FastifyServerOptions['logger'] {
  if (env.NODE_ENV === 'test') {
    return false;
  }

  return {
    level: env.LOG_LEVEL,
    serializers: {
      req(req) {
        const rawUrl = req.url ?? '';
        const sanitizedUrl = rawUrl.replace(/([?&]token)=[^&]*/gi, '$1=[REDACTED]');
        return {
          method: req.method,
          url: sanitizedUrl,
          host: req.host,
          remoteAddress: req.ip,
          remotePort: req.socket?.remotePort,
        };
      },
    },
    redact: {
      paths: [
        'req.headers.authorization',
        'req.raw.headers.authorization',
        'req.headers.apikey',
        'req.headers.cookie',
        "res.headers['set-cookie']",
        '*.token',
        '*.accessToken',
        '*.refreshToken',
        '*.password',
        '*.secret',
        '*.SUPABASE_JWT_SECRET',
        '*.SUPABASE_ANON_KEY',
      ],
      censor: '[REDACTED]',
    },
  };
}
