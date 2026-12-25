import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { projectIdParamSchema } from '../schemas/project.schema.js';
import {
  allocateVersionSchema,
  confirmVersionSchema,
  versionIdParamSchema,
} from '../schemas/version.schema.js';
import type { VersionsService } from '../services/versions.service.js';
import { unauthorizedError } from '../utils/errors.js';

export function registerVersionRoutes(
  app: FastifyInstance,
  authenticate: preHandlerHookHandler,
  versionsService: VersionsService,
): void {
  app.get(
    '/api/v1/projects/:projectId/versions',
    { preHandler: [authenticate] },
    async (request) => {
      if (!request.auth || !request.supabase) {
        throw unauthorizedError();
      }

      const { projectId } = projectIdParamSchema.parse(request.params);
      const versions = await versionsService.listVersions(
        request.supabase,
        request.auth.userId,
        projectId,
      );

      return { items: versions };
    },
  );

  app.post(
    '/api/v1/projects/:projectId/versions/allocate',
    { preHandler: [authenticate] },
    async (request, reply) => {
      if (!request.auth || !request.supabase) {
        throw unauthorizedError();
      }

      const { projectId } = projectIdParamSchema.parse(request.params);
      const input = allocateVersionSchema.parse(request.body ?? {});
      const allocation = await versionsService.allocateVersion(
        request.supabase,
        request.auth.userId,
        projectId,
        input,
      );

      return reply.status(201).send(allocation);
    },
  );

  app.post(
    '/api/v1/projects/:projectId/versions/confirm',
    { preHandler: [authenticate] },
    async (request, reply) => {
      if (!request.auth || !request.supabase) {
        throw unauthorizedError();
      }

      const { projectId } = projectIdParamSchema.parse(request.params);
      const input = confirmVersionSchema.parse(request.body);
      const version = await versionsService.confirmVersion(
        request.supabase,
        request.auth.userId,
        projectId,
        input,
      );

      return reply.status(201).send({ version });
    },
  );

  app.get(
    '/api/v1/projects/:projectId/versions/:versionId/download-url',
    { preHandler: [authenticate] },
    async (request) => {
      if (!request.auth || !request.supabase) {
        throw unauthorizedError();
      }

      const { projectId, versionId } = versionIdParamSchema.parse(request.params);
      return versionsService.getVersionDownloadUrl(
        request.supabase,
        request.auth.userId,
        projectId,
        versionId,
      );
    },
  );
}
