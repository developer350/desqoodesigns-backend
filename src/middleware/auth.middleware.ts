import type { FastifyRequest, preHandlerHookHandler } from 'fastify';
import { jwtVerify, type JWTVerifyGetKey } from 'jose';
import { uuidSchema } from '../schemas/common.schema.js';
import type { Env } from '../utils/env.js';
import { unauthorizedError } from '../utils/errors.js';

export const JWT_ISSUER = 'desqoo-cad-studio-lite';
export const JWT_AUDIENCE = 'authenticated';

export type JwtEnv = Pick<Env, 'JWT_SECRET'>;

function extractBearerToken(request: FastifyRequest): string {
  const authHeader = request.headers.authorization;
  if (!authHeader) {
    throw unauthorizedError('Missing Authorization header');
  }

  const [scheme, token, ...rest] = authHeader.trim().split(/\s+/);
  if (scheme?.toLowerCase() !== 'bearer' || !token || rest.length > 0) {
    throw unauthorizedError('Invalid Authorization header format; expected Bearer <token>');
  }

  return token;
}

export function createAuthPreHandler(
  env: JwtEnv,
  customKeyResolver?: JWTVerifyGetKey,
): preHandlerHookHandler {
  const keyResolver: JWTVerifyGetKey | Uint8Array =
    customKeyResolver ?? new TextEncoder().encode(env.JWT_SECRET);

  return async function authenticateRequest(request: FastifyRequest): Promise<void> {
    const token = extractBearerToken(request);

    try {
      const { payload } = await jwtVerify(
        token,
        keyResolver as Parameters<typeof jwtVerify>[1],
        {
          issuer: JWT_ISSUER,
          audience: JWT_AUDIENCE,
          algorithms: ['HS256'],
        },
      );

      if (typeof payload.sub !== 'string' || !uuidSchema.safeParse(payload.sub).success) {
        throw unauthorizedError('Token subject (sub) claim is missing or invalid');
      }

      if (payload.role !== 'authenticated') {
        throw unauthorizedError('Token role claim must be authenticated');
      }

      request.auth = {
        userId: payload.sub,
        email: typeof payload.email === 'string' ? payload.email : undefined,
        role: typeof payload.role === 'string' ? payload.role : undefined,
        accessToken: token,
      };
    } catch (error) {
      if (error instanceof Error && error.name === 'AppError') {
        throw error;
      }
      throw unauthorizedError('Invalid or expired authentication token');
    }
  };
}
