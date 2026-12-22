import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import type { RowDataPacket } from 'mysql2/promise';
import { updateProfileSchema } from '../schemas/profile.schema.js';
import { toIsoTimestamp, type MysqlService } from '../services/db.service.js';
import type { ProfileRow } from '../types/database.js';
import { AppError, notFoundError, unauthorizedError } from '../utils/errors.js';

function mapProfileRow(row: ProfileRow): ProfileRow {
  return {
    id: row.id,
    email: row.email,
    full_name: row.full_name,
    avatar_url: row.avatar_url,
    preferred_unit: row.preferred_unit,
    created_at: toIsoTimestamp(row.created_at),
    updated_at: toIsoTimestamp(row.updated_at),
  };
}

export function registerProfileRoutes(
  app: FastifyInstance,
  authenticate: preHandlerHookHandler,
  mysqlService: MysqlService,
): void {
  app.get('/api/v1/profile', { preHandler: [authenticate] }, async (request) => {
    if (!request.auth) {
      throw unauthorizedError();
    }

    let rows: (RowDataPacket & ProfileRow)[];
    try {
      rows = await mysqlService.query<(RowDataPacket & ProfileRow)[]>(
        `SELECT id, email, full_name, avatar_url, preferred_unit, created_at, updated_at
         FROM users WHERE id = ? LIMIT 1`,
        [request.auth.userId],
      );
    } catch {
      throw new AppError('DATABASE_ERROR', 502, 'Failed to fetch profile');
    }

    const row = rows[0];
    if (!row) {
      throw notFoundError('Profile not found');
    }

    return { profile: mapProfileRow(row) };
  });

  app.patch('/api/v1/profile', { preHandler: [authenticate] }, async (request) => {
    if (!request.auth) {
      throw unauthorizedError();
    }

    const input = updateProfileSchema.parse(request.body);
    const setClauses: string[] = [];
    const params: unknown[] = [];

    if (input.fullName !== undefined) {
      setClauses.push('full_name = ?');
      params.push(input.fullName);
    }
    if (input.avatarUrl !== undefined) {
      setClauses.push('avatar_url = ?');
      params.push(input.avatarUrl);
    }
    if (input.preferredUnit !== undefined) {
      setClauses.push('preferred_unit = ?');
      params.push(input.preferredUnit);
    }

    if (setClauses.length > 0) {
      params.push(request.auth.userId);
      try {
        const result = await mysqlService.execute(
          `UPDATE users SET ${setClauses.join(', ')} WHERE id = ?`,
          params,
        );
        if (result.affectedRows === 0) {
          throw notFoundError('Profile not found');
        }
      } catch (error) {
        if (error instanceof AppError) throw error;
        throw new AppError('DATABASE_ERROR', 502, 'Failed to update profile');
      }
    }

    let rows: (RowDataPacket & ProfileRow)[];
    try {
      rows = await mysqlService.query<(RowDataPacket & ProfileRow)[]>(
        `SELECT id, email, full_name, avatar_url, preferred_unit, created_at, updated_at
         FROM users WHERE id = ? LIMIT 1`,
        [request.auth.userId],
      );
    } catch {
      throw new AppError('DATABASE_ERROR', 502, 'Failed to fetch updated profile');
    }

    const row = rows[0];
    if (!row) {
      throw notFoundError('Profile not found');
    }

    return { profile: mapProfileRow(row) };
  });
}
