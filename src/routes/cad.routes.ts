import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { z } from 'zod';
import type { CadProcessingProvider } from '../services/cad-processor.service.js';
import { AppError, unauthorizedError } from '../utils/errors.js';
import { isValidCadStoragePath } from '../utils/step-validator.js';

const validateCadBodySchema = z
  .object({
    storagePath: z.string().trim().min(1).max(512),
  })
  .strict();

export function registerCadRoutes(
  app: FastifyInstance,
  authenticate: preHandlerHookHandler,
  cadProcessor: CadProcessingProvider,
): void {
  app.post('/api/v1/cad/validate', { preHandler: [authenticate] }, async (request) => {
    if (!request.auth) {
      throw unauthorizedError();
    }

    const input = validateCadBodySchema.parse(request.body);
    const parts = input.storagePath.split('/');
    const pathProjectId = parts[1] ?? '';
    const pathKind = parts[2];

    if (
      (pathKind !== 'original' && pathKind !== 'versions') ||
      !isValidCadStoragePath(input.storagePath, request.auth.userId, pathProjectId, pathKind)
    ) {
      throw new AppError(
        'VALIDATION_ERROR',
        400,
        'Invalid storagePath for authenticated user CAD object',
      );
    }

    return cadProcessor.validateStep({
      storagePath: input.storagePath,
      userId: request.auth.userId,
    });
  });
}
