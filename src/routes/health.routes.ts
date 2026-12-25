import type { FastifyInstance } from 'fastify';
import type { SupabaseService } from '../services/supabase.service.js';

export function registerHealthRoutes(
  app: FastifyInstance,
  supabaseService: Pick<SupabaseService, 'checkHealth'>,
): void {
  app.get('/health', async () => {
    return {
      status: 'ok',
      service: 'desqoo-cad-studio-lite-api',
      timestamp: new Date().toISOString(),
    };
  });

  app.get('/health/ready', async (_request, reply) => {
    try {
      await supabaseService.checkHealth();
      return {
        status: 'ready',
        supabase: 'ok',
        timestamp: new Date().toISOString(),
      };
    } catch {
      return reply.status(503).send({
        status: 'not_ready',
        supabase: 'unreachable',
        timestamp: new Date().toISOString(),
      });
    }
  });
}
