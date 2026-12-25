import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { z } from 'zod';
import type { SupabaseService } from '../services/supabase.service.js';
import type { Database, ProfileRow } from '../types/database.js';
import type { Env } from '../utils/env.js';
import { AppError, unauthorizedError } from '../utils/errors.js';

export interface AuthUserLike {
  id: string;
  email?: string | null;
  user_metadata?: Record<string, unknown>;
}

export interface AuthSessionLike {
  access_token: string;
}

export interface AuthResponseLike {
  data: {
    user: AuthUserLike | null;
    session: AuthSessionLike | null;
  };
  error: {
    message: string;
    status?: number;
    code?: string;
  } | null;
}

export interface AuthClientLike {
  auth: {
    signUp(credentials: {
      email: string;
      password: string;
      options?: { data?: Record<string, unknown> };
    }): Promise<AuthResponseLike>;
    signInWithPassword(credentials: {
      email: string;
      password: string;
    }): Promise<AuthResponseLike>;
  };
}

const AUTH_RATE_LIMIT = {
  max: 15,
  timeWindow: 60_000,
} as const;

const signupBodySchema = z
  .object({
    email: z.string().trim().email().max(255),
    password: z.string().min(8).max(128),
    fullName: z.string().trim().max(120).optional(),
  })
  .strict();

const signinBodySchema = z
  .object({
    email: z.string().trim().email().max(255),
    password: z.string().min(1).max(128),
  })
  .strict();

function createAnonAuthClient(
  env: Pick<Env, 'SUPABASE_URL' | 'SUPABASE_ANON_KEY'>,
): AuthClientLike {
  return createClient<Database>(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

function buildFallbackProfile(
  userId: string,
  email: string | null,
  fullName: string | null,
): ProfileRow {
  const now = new Date().toISOString();
  return {
    id: userId,
    email,
    full_name: fullName,
    avatar_url: null,
    preferred_unit: 'mm',
    created_at: now,
    updated_at: now,
  };
}

async function fetchProfileSafely(
  client: SupabaseClient<Database>,
  userId: string,
): Promise<ProfileRow | null> {
  try {
    const { data, error } = await client
      .from('profiles')
      .select('id, email, full_name, avatar_url, preferred_unit, created_at, updated_at')
      .eq('id', userId)
      .maybeSingle();

    if (error || !data) {
      return null;
    }

    return data;
  } catch {
    return null;
  }
}

function isDuplicateEmailError(error: { message: string; status?: number; code?: string }): boolean {
  if (error.code === 'user_already_exists' || error.status === 422) {
    return true;
  }
  return /already\s*(been\s*)?registered|already\s*exists/i.test(error.message);
}

export function registerAuthRoutes(
  app: FastifyInstance,
  authenticate: preHandlerHookHandler,
  env: Pick<Env, 'SUPABASE_URL' | 'SUPABASE_ANON_KEY'>,
  supabaseService: Pick<SupabaseService, 'createUserClient'>,
  injectedAuthClient?: AuthClientLike,
): void {
  const authClient = injectedAuthClient ?? createAnonAuthClient(env);

  app.post(
    '/api/v1/auth/signup',
    {
      config: {
        rateLimit: AUTH_RATE_LIMIT,
      },
    },
    async (request, reply) => {
      const input = signupBodySchema.parse(request.body);
      const normalizedFullName = input.fullName && input.fullName.length > 0 ? input.fullName : null;

      const { data, error } = await authClient.auth.signUp({
        email: input.email,
        password: input.password,
        options: {
          data: normalizedFullName ? { full_name: normalizedFullName } : undefined,
        },
      });

      if (error) {
        if (isDuplicateEmailError(error)) {
          throw new AppError('EMAIL_EXISTS', 409, error.message || 'Email already registered');
        }
        throw new AppError('VALIDATION_ERROR', 400, error.message || 'Sign up failed');
      }

      if (!data.user) {
        throw new AppError('VALIDATION_ERROR', 400, 'Sign up did not return a user');
      }

      const resolvedEmail = data.user.email ?? input.email;
      const accessToken = data.session?.access_token ?? null;

      let profile: ProfileRow | null = null;
      if (accessToken) {
        const userClient = supabaseService.createUserClient(accessToken);
        profile = await fetchProfileSafely(userClient, data.user.id);
      }

      const resolvedProfile =
        profile ?? buildFallbackProfile(data.user.id, resolvedEmail, normalizedFullName);

      return reply.status(201).send({
        accessToken,
        needsConfirmation: !data.session,
        user: {
          id: data.user.id,
          email: resolvedEmail,
          fullName: resolvedProfile.full_name ?? normalizedFullName,
        },
        profile: resolvedProfile,
      });
    },
  );

  app.post(
    '/api/v1/auth/signin',
    {
      config: {
        rateLimit: AUTH_RATE_LIMIT,
      },
    },
    async (request) => {
      const input = signinBodySchema.parse(request.body);

      const { data, error } = await authClient.auth.signInWithPassword({
        email: input.email,
        password: input.password,
      });

      if (error || !data.session?.access_token || !data.user) {
        throw unauthorizedError('Invalid email or password');
      }

      const accessToken = data.session.access_token;
      const resolvedEmail = data.user.email ?? input.email;
      const metadataFullName =
        typeof data.user.user_metadata?.full_name === 'string'
          ? data.user.user_metadata.full_name
          : null;

      const userClient = supabaseService.createUserClient(accessToken);
      const profile =
        (await fetchProfileSafely(userClient, data.user.id)) ??
        buildFallbackProfile(data.user.id, resolvedEmail, metadataFullName);

      return {
        accessToken,
        user: {
          id: data.user.id,
          email: resolvedEmail,
          fullName: profile.full_name ?? null,
        },
        profile,
      };
    },
  );

  app.get('/api/v1/auth/me', { preHandler: [authenticate] }, async (request) => {
    if (!request.auth || !request.supabase) {
      throw unauthorizedError();
    }

    const { data, error } = await request.supabase
      .from('profiles')
      .select('*')
      .eq('id', request.auth.userId)
      .maybeSingle();

    if (error) {
      throw new AppError('DATABASE_ERROR', 502, 'Failed to fetch profile');
    }

    return {
      user: {
        id: request.auth.userId,
        email: request.auth.email ?? null,
        fullName: data?.full_name ?? null,
      },
      profile: data,
    };
  });
}
