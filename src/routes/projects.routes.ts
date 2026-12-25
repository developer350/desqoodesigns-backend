import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { paginationSchema } from '../schemas/common.schema.js';
import {
  createProjectSchema,
  projectIdParamSchema,
  updateProjectSchema,
} from '../schemas/project.schema.js';
import type { ProjectsService } from '../services/projects.service.js';
import { unauthorizedError } from '../utils/errors.js';

export function registerProjectRoutes(
  app: FastifyInstance,
  authenticate: preHandlerHookHandler,
  projectsService: ProjectsService,
): void {
  app.get('/api/v1/projects', { preHandler: [authenticate] }, async (request) => {
    if (!request.auth || !request.supabase) {
      throw unauthorizedError();
    }

    const pagination = paginationSchema.parse(request.query);
    return projectsService.listProjects(request.supabase, request.auth.userId, pagination);
  });

  app.post('/api/v1/projects', { preHandler: [authenticate] }, async (request, reply) => {
    if (!request.auth || !request.supabase) {
      throw unauthorizedError();
    }

    const input = createProjectSchema.parse(request.body);
    const result = await projectsService.createProject(
      request.supabase,
      request.auth.userId,
      input,
    );

    return reply.status(201).send(result);
  });

  app.get('/api/v1/projects/:projectId', { preHandler: [authenticate] }, async (request) => {
    if (!request.auth || !request.supabase) {
      throw unauthorizedError();
    }

    const { projectId } = projectIdParamSchema.parse(request.params);
    const project = await projectsService.getProjectById(
      request.supabase,
      request.auth.userId,
      projectId,
    );

    return { project };
  });

  app.patch('/api/v1/projects/:projectId', { preHandler: [authenticate] }, async (request) => {
    if (!request.auth || !request.supabase) {
      throw unauthorizedError();
    }

    const { projectId } = projectIdParamSchema.parse(request.params);
    const input = updateProjectSchema.parse(request.body);
    const project = await projectsService.updateProject(
      request.supabase,
      request.auth.userId,
      projectId,
      input,
    );

    return { project };
  });

  app.delete('/api/v1/projects/:projectId', { preHandler: [authenticate] }, async (request, reply) => {
    if (!request.auth || !request.supabase) {
      throw unauthorizedError();
    }

    const { projectId } = projectIdParamSchema.parse(request.params);
    await projectsService.deleteProject(request.supabase, request.auth.userId, projectId);

    return reply.status(204).send();
  });

  app.get(
    '/api/v1/projects/:projectId/original-download-url',
    { preHandler: [authenticate] },
    async (request) => {
      if (!request.auth || !request.supabase) {
        throw unauthorizedError();
      }

      const { projectId } = projectIdParamSchema.parse(request.params);
      return projectsService.getOriginalDownloadUrl(
        request.supabase,
        request.auth.userId,
        projectId,
      );
    },
  );
}
