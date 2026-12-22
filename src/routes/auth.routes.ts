import { randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { SignJWT } from 'jose';
import type { RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import { JWT_AUDIENCE, JWT_ISSUER } from '../middleware/auth.middleware.js';
import { isMysqlDuplicateError, toIsoTimestamp, type MysqlService } from '../services/db.service.js';
import type { ProfileRow, UserRow } from '../types/database.js';
import type { Env } from '../utils/env.js';
import { AppError, notFoundError, unauthorizedError } from '../utils/errors.js';

const signupSchema = z
  .object({
    email: z.string().trim().email().max(255).transform((v) => v.toLowerCase()),
    password: z.string().min(8, 'Password must be at least 8 characters').max(128),
    fullName: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

const signinSchema = z
  .object({
    email: z.string().trim().email().max(255).transform((v) => v.toLowerCase()),
    password: z.string().min(1).max(128),
  })
  .strict();

const scryptAsync = promisify(scrypt) as (
  password: string,
  salt: string,
  keylen: number,
) => Promise<Buffer>;

const DUMMY_PASSWORD_HASH = `00000000000000000000000000000000:${'0'.repeat(128)}`;
const AUTH_RATE_LIMIT = { config: { rateLimit: { max: 15, timeWindow: '1 minute' } } } as const;

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  const derived = await scryptAsync(password, salt, 64);
  return `${salt}:${derived.toString('hex')}`;
}

async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split(':');
  if (parts.length !== 2 || !parts[0] || !parts[1] || !/^[0-9a-f]{128}$/i.test(parts[1])) {
    return false;
  }
  const [salt, hexHash] = parts;
  const expectedBuf = Buffer.from(hexHash, 'hex');
  if (expectedBuf.length !== 64) {
    return false;
  }
  const actualBuf = await scryptAsync(password, salt, 64);
  return timingSafeEqual(actualBuf, expectedBuf);
}

function toProfileRow(row: UserRow | Omit<UserRow, 'password_hash'>): ProfileRow {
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

async function signAccessToken(
  userId: string,
  email: string,
  env: Pick<Env, 'JWT_SECRET' | 'JWT_EXPIRES_IN'>,
): Promise<string> {
  return new SignJWT({ email, role: 'authenticated' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(userId)
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(env.JWT_EXPIRES_IN)
    .sign(new TextEncoder().encode(env.JWT_SECRET));
}

export function registerAuthRoutes(
  app: FastifyInstance,
  authenticate: preHandlerHookHandler,
  mysqlService: MysqlService,
  env: Pick<Env, 'JWT_SECRET' | 'JWT_EXPIRES_IN'>,
): void {
  app.post('/api/v1/auth/signup', AUTH_RATE_LIMIT, async (request, reply) => {
    const input = signupSchema.parse(request.body);

    const existing = await mysqlService.query<(RowDataPacket & { id: string })[]>(
      'SELECT id FROM users WHERE email = ? LIMIT 1',
      [input.email],
    );
    if (existing.length > 0) {
      throw new AppError('EMAIL_EXISTS', 409, 'An account with this email already exists');
    }

    const userId = randomUUID();
    const passwordHash = await hashPassword(input.password);

    try {
      await mysqlService.execute(
        `INSERT INTO users (id, email, password_hash, full_name, preferred_unit)
         VALUES (?, ?, ?, ?, 'mm')`,
        [userId, input.email, passwordHash, input.fullName ?? null],
      );
    } catch (error) {
      if (isMysqlDuplicateError(error)) {
        throw new AppError('EMAIL_EXISTS', 409, 'An account with this email already exists');
      }
      throw new AppError('DATABASE_ERROR', 502, 'Failed to create user account');
    }

    const rows = await mysqlService.query<(RowDataPacket & Omit<UserRow, 'password_hash'>)[]>(
      `SELECT id, email, full_name, avatar_url, preferred_unit, created_at, updated_at
       FROM users WHERE id = ? LIMIT 1`,
      [userId],
    );

    const profileRow = rows[0];
    if (!profileRow) {
      throw new AppError('DATABASE_ERROR', 502, 'Failed to load newly created user profile');
    }

    const profile = toProfileRow(profileRow);
    const accessToken = await signAccessToken(userId, profile.email, env);

    return reply.status(201).send({
      accessToken,
      user: { id: profile.id, email: profile.email },
      profile,
    });
  });

  app.post('/api/v1/auth/signin', AUTH_RATE_LIMIT, async (request) => {
    const input = signinSchema.parse(request.body);

    const rows = await mysqlService.query<(RowDataPacket & UserRow)[]>(
      `SELECT id, email, password_hash, full_name, avatar_url, preferred_unit, created_at, updated_at
       FROM users WHERE email = ? LIMIT 1`,
      [input.email],
    );

    const user = rows[0];
    const passwordValid = await verifyPassword(
      input.password,
      user ? user.password_hash : DUMMY_PASSWORD_HASH,
    );
    if (!user || !passwordValid) {
      throw new AppError('INVALID_CREDENTIALS', 401, 'Invalid email or password');
    }

    const profile = toProfileRow(user);
    const accessToken = await signAccessToken(profile.id, profile.email, env);

    return {
      accessToken,
      user: { id: profile.id, email: profile.email },
      profile,
    };
  });

  app.get('/api/v1/auth/me', { preHandler: [authenticate] }, async (request) => {
    if (!request.auth) {
      throw unauthorizedError();
    }

    const rows = await mysqlService.query<(RowDataPacket & Omit<UserRow, 'password_hash'>)[]>(
      `SELECT id, email, full_name, avatar_url, preferred_unit, created_at, updated_at
       FROM users WHERE id = ? LIMIT 1`,
      [request.auth.userId],
    );

    const user = rows[0];
    if (!user) {
      throw notFoundError('User not found');
    }

    const profile = toProfileRow(user);
    return {
      user: { id: profile.id, email: profile.email },
      profile,
    };
  });
}
