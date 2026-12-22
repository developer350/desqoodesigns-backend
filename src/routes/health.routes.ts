import type { FastifyInstance } from 'fastify';
import type { MysqlService } from '../services/db.service.js';

export function registerHealthRoutes(app: FastifyInstance, mysqlService: MysqlService): void {
  app.get('/health', async () => {
    return {
      status: 'ok',
      service: 'desqoo-cad-studio-lite-api',
      timestamp: new Date().toISOString(),
    };
  });

  app.get('/health/ready', async (_request, reply) => {
    try {
      await mysqlService.ping();
      return {
        status: 'ready',
        database: 'mysql',
        timestamp: new Date().toISOString(),
      };
    } catch {
      return reply.status(503).send({
        status: 'not_ready',
        database: 'mysql',
        timestamp: new Date().toISOString(),
      });
    }
  });
}
