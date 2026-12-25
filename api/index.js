import { buildApp } from '../dist/app.js';
import { getEnv } from '../dist/utils/env.js';

let appPromise = null;

async function getApp() {
  if (!appPromise) {
    appPromise = (async () => {
      const env = getEnv();
      const app = await buildApp({ env });
      await app.ready();
      return app;
    })().catch((err) => {
      appPromise = null;
      throw err;
    });
  }
  return appPromise;
}

export default async function handler(req, res) {
  try {
    const app = await getApp();
    app.server.emit('request', req, res);
  } catch (err) {
    console.error('Vercel handler initialization failed:', err);
    const isProd = process.env.NODE_ENV === 'production' || process.env.VERCEL_ENV === 'production';
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(
      JSON.stringify({
        error: 'BACKEND_INIT_FAILED',
        message: isProd
          ? 'Backend initialization failed'
          : err instanceof Error
            ? err.message
            : 'Unknown initialization error',
      }),
    );
  }
}
