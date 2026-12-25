import type { FastifyRequest, preHandlerHookHandler } from 'fastify';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { uuidSchema } from '../schemas/common.schema.js';
import type { SupabaseService } from '../services/supabase.service.js';
import type { Env } from '../utils/env.js';
import { unauthorizedError } from '../utils/errors.js';

export type JwtEnv = Pick<
  Env,
  | 'JWT_VERIFY_MODE'
  | 'SUPABASE_JWKS_URL'
  | 'SUPABASE_JWT_ISSUER'
  | 'SUPABASE_JWT_AUDIENCE'
  | 'SUPABASE_JWT_SECRET'
>;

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
  supabaseService: Pick<SupabaseService, 'createUserClient'>,
  customKeyResolver?: JWTVerifyGetKey,
): preHandlerHookHandler {
  const isHs256 = env.JWT_VERIFY_MODE === 'hs256';
  const algorithms: ('ES256' | 'RS256' | 'HS256')[] = isHs256
    ? ['HS256']
    : ['ES256', 'RS256'];

  let keyResolver: JWTVerifyGetKey | Uint8Array;
  if (customKeyResolver) {
    keyResolver = customKeyResolver;
  } else if (isHs256) {
    if (!env.SUPABASE_JWT_SECRET) {
      throw new Error('SUPABASE_JWT_SECRET is required when JWT_VERIFY_MODE is hs256');
    }
    keyResolver = new TextEncoder().encode(env.SUPABASE_JWT_SECRET);
  } else {
    keyResolver = createRemoteJWKSet(new URL(env.SUPABASE_JWKS_URL));
  }

  return async function authenticateRequest(request: FastifyRequest): Promise<void> {
    const token = extractBearerToken(request);

    try {
      const { payload } = await jwtVerify(
        token,
        keyResolver as Parameters<typeof jwtVerify>[1],
        {
          issuer: env.SUPABASE_JWT_ISSUER,
          audience: env.SUPABASE_JWT_AUDIENCE,
          algorithms,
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
      request.supabase = supabaseService.createUserClient(token);
    } catch (error) {
      if (error instanceof Error && error.name === 'AppError') {
        throw error;
      }
      throw unauthorizedError('Invalid or expired authentication token');
    }
  };
}
