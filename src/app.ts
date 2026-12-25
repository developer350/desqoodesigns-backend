import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import type { JWTVerifyGetKey } from 'jose';
import { createAuthPreHandler } from './middleware/auth.middleware.js';
import { registerErrorHandler } from './middleware/error-handler.js';
import { type AuthClientLike, registerAuthRoutes } from './routes/auth.routes.js';
import { registerCadRoutes } from './routes/cad.routes.js';
import { registerHealthRoutes } from './routes/health.routes.js';
import { registerProfileRoutes } from './routes/profile.routes.js';
import { registerProjectRoutes } from './routes/projects.routes.js';
import { registerVersionRoutes } from './routes/versions.routes.js';
import {
  type CadProcessingProvider,
  NoopCadProcessingProvider,
} from './services/cad-processor.service.js';
import { createProjectsService, type ProjectsService } from './services/projects.service.js';
import { createSupabaseService, type SupabaseService } from './services/supabase.service.js';
import { createVersionsService, type VersionsService } from './services/versions.service.js';
import { type Env, getEnv } from './utils/env.js';
import { createLoggerConfig } from './utils/logger.js';

export interface BuildAppOptions {
  env?: Env;
  supabaseService?: SupabaseService;
  authClient?: AuthClientLike;
  projectsService?: ProjectsService;
  versionsService?: VersionsService;
  cadProcessor?: CadProcessingProvider;
  customKeyResolver?: JWTVerifyGetKey;
}

export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const env = options.env ?? getEnv();

  const trustProxy: boolean | ((address: string, hop: number) => boolean) =
    typeof env.TRUST_PROXY === 'number'
      ? (_address: string, hop: number) => hop < (env.TRUST_PROXY as number)
      : env.TRUST_PROXY;

  const app = Fastify({
    logger: createLoggerConfig(env),
    trustProxy,
    bodyLimit: 1024 * 1024, // 1 MiB for JSON metadata payloads (CAD files upload via signed storage URLs)
  });

  app.setErrorHandler(registerErrorHandler(env.NODE_ENV === 'production'));

  await app.register(helmet, {
    contentSecurityPolicy: false,
  });

  const allowedOrigins = env.CORS_ORIGIN.split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  await app.register(cors, {
    origin: allowedOrigins.length === 1 ? allowedOrigins[0] : allowedOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type'],
  });

  await app.register(rateLimit, {
    max: env.RATE_LIMIT_MAX,
    timeWindow: env.RATE_LIMIT_WINDOW_MS,
  });

  const supabaseService = options.supabaseService ?? createSupabaseService(env);
  const projectsService = options.projectsService ?? createProjectsService(supabaseService);
  const versionsService = options.versionsService ?? createVersionsService(supabaseService);
  const cadProcessor = options.cadProcessor ?? new NoopCadProcessingProvider();

  const authenticate = createAuthPreHandler(env, supabaseService, options.customKeyResolver);

  registerHealthRoutes(app, supabaseService);
  registerAuthRoutes(app, authenticate, env, supabaseService, options.authClient);
  registerProfileRoutes(app, authenticate);
  registerProjectRoutes(app, authenticate, projectsService);
  registerVersionRoutes(app, authenticate, versionsService);
  registerCadRoutes(app, authenticate, cadProcessor);

  return app;
}
