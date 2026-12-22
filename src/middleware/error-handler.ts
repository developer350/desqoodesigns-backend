import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import { AppError } from '../utils/errors.js';

export interface ErrorEnvelope {
  error: {
    code: string;
    message: string;
    details?: unknown;
    requestId: string;
  };
}

export function registerErrorHandler(isProduction: boolean) {
  return function errorHandler(
    error: FastifyError | AppError | ZodError | Error,
    request: FastifyRequest,
    reply: FastifyReply,
  ): FastifyReply {
    const requestId = request.id;

    if (error instanceof AppError) {
      const includeDetails =
        error.details !== undefined &&
        (!isProduction ||
          (error.statusCode >= 400 &&
            error.statusCode < 500 &&
            error.code !== 'DATABASE_ERROR' &&
            error.code !== 'STORAGE_ERROR'));

      const payload: ErrorEnvelope = {
        error: {
          code: error.code,
          message: error.message,
          ...(includeDetails ? { details: error.details } : {}),
          requestId,
        },
      };
      return reply.status(error.statusCode).send(payload);
    }

    if (error instanceof ZodError) {
      const payload: ErrorEnvelope = {
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Request validation failed',
          details: error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
          requestId,
        },
      };
      return reply.status(400).send(payload);
    }

    const fastifyErr = error as FastifyError;
    if (fastifyErr.statusCode === 429) {
      return reply.status(429).send({
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many requests; please try again later',
          requestId,
        },
      } satisfies ErrorEnvelope);
    }

    if (typeof fastifyErr.statusCode === 'number' && fastifyErr.statusCode >= 400 && fastifyErr.statusCode < 500) {
      return reply.status(fastifyErr.statusCode).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: fastifyErr.message,
          requestId,
        },
      } satisfies ErrorEnvelope);
    }

    request.log.error({ err: error, requestId }, 'Unhandled server error');

    return reply.status(500).send({
      error: {
        code: 'INTERNAL_ERROR',
        message: isProduction ? 'An unexpected error occurred' : error.message,
        requestId,
      },
    } satisfies ErrorEnvelope);
  };
}
