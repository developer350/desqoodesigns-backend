import { buildApp } from '../dist/app.js';
import { createMysqlService } from '../dist/services/db.service.js';
import { getEnv } from '../dist/utils/env.js';

let appPromise = null;

async function getApp() {
  if (!appPromise) {
    appPromise = (async () => {
      const env = getEnv();
      const mysqlService = createMysqlService(env);

      try {
        await mysqlService.ensureMysqlSchema();
      } catch (err) {
        console.warn('MySQL schema bootstrap skipped/failed on Vercel cold start:', err);
      }

      const app = await buildApp({ env, mysqlService });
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
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        error: 'BACKEND_INIT_FAILED',
        message: err instanceof Error ? err.message : 'Unknown initialization error',
      }),
    );
  }
}
