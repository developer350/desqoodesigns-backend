import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { updateProfileSchema } from '../schemas/profile.schema.js';
import type { Database } from '../types/database.js';
import { AppError, notFoundError, unauthorizedError } from '../utils/errors.js';

export function registerProfileRoutes(
  app: FastifyInstance,
  authenticate: preHandlerHookHandler,
): void {
  app.get('/api/v1/profile', { preHandler: [authenticate] }, async (request) => {
    if (!request.auth || !request.supabase) {
      throw unauthorizedError();
    }

    const { data, error } = await request.supabase
      .from('profiles')
      .select('id, email, full_name, avatar_url, preferred_unit, created_at, updated_at')
      .eq('id', request.auth.userId)
      .maybeSingle();

    if (error) {
      throw new AppError('DATABASE_ERROR', 502, 'Failed to fetch profile');
    }

    if (!data) {
      throw notFoundError('Profile not found');
    }

    return { profile: data };
  });

  app.patch('/api/v1/profile', { preHandler: [authenticate] }, async (request) => {
    if (!request.auth || !request.supabase) {
      throw unauthorizedError();
    }

    const input = updateProfileSchema.parse(request.body);
    const updates: Database['public']['Tables']['profiles']['Update'] = {};

    if (input.fullName !== undefined) {
      updates.full_name = input.fullName;
    }
    if (input.avatarUrl !== undefined) {
      updates.avatar_url = input.avatarUrl;
    }
    if (input.preferredUnit !== undefined) {
      updates.preferred_unit = input.preferredUnit;
    }

    if (Object.keys(updates).length === 0) {
      const { data, error } = await request.supabase
        .from('profiles')
        .select('id, email, full_name, avatar_url, preferred_unit, created_at, updated_at')
        .eq('id', request.auth.userId)
        .maybeSingle();

      if (error) {
        throw new AppError('DATABASE_ERROR', 502, 'Failed to fetch profile');
      }
      if (!data) {
        throw notFoundError('Profile not found');
      }
      return { profile: data };
    }

    const { data, error } = await request.supabase
      .from('profiles')
      .update(updates)
      .eq('id', request.auth.userId)
      .select('id, email, full_name, avatar_url, preferred_unit, created_at, updated_at')
      .maybeSingle();

    if (error) {
      throw new AppError('DATABASE_ERROR', 502, 'Failed to update profile');
    }

    if (!data) {
      throw notFoundError('Profile not found');
    }

    return { profile: data };
  });
}
