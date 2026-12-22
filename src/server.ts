import { buildApp } from './app.js';
import { createMysqlService } from './services/db.service.js';
import { getEnv } from './utils/env.js';

async function start(): Promise<void> {
  const env = getEnv();
  const mysqlService = createMysqlService(env);

  try {
    await mysqlService.ensureMysqlSchema();
  } catch (error) {
    console.error('Failed to initialize MySQL schema:', error);
    process.exit(1);
  }

  const app = await buildApp({ env, mysqlService });

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'Shutting down Fastify server');
    await app.close();
    await mysqlService.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  try {
    await app.listen({ port: env.PORT, host: env.HOST });
    app.log.info({ port: env.PORT, host: env.HOST }, 'Desqoo CAD Studio Lite API listening');
  } catch (error) {
    app.log.error({ err: error }, 'Failed to start server');
    await mysqlService.close();
    process.exit(1);
  }
}

void start();
