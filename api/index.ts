import type { IncomingMessage, ServerResponse } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { createMysqlService } from '../src/services/db.service.js';
import { getEnv } from '../src/utils/env.js';

let appPromise: Promise<FastifyInstance> | null = null;

async function getApp(): Promise<FastifyInstance> {
  if (!appPromise) {
    appPromise = (async () => {
      const env = getEnv();
      const mysqlService = createMysqlService(env);

      try {
        await mysqlService.ensureMysqlSchema();
      } catch (err) {
        // Do not crash the serverless container on cold start; /health/ready reports 503
        console.warn('MySQL schema bootstrap skipped/failed on Vercel cold start:', err);
      }

      const app = await buildApp({ env, mysqlService });
      await app.ready();
      return app;
    })();
  }
  return appPromise;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const app = await getApp();
  app.server.emit('request', req, res);
}
