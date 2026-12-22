import { SignJWT } from 'jose';
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { JWT_AUDIENCE, JWT_ISSUER } from '../src/middleware/auth.middleware.js';
import type { MysqlService } from '../src/services/db.service.js';
import type { UserRow } from '../src/types/database.js';
import { loadEnv } from '../src/utils/env.js';

const TEST_USER_ID = '11111111-1111-4111-8111-111111111111';
const TEST_SECRET = 'test-super-secret-jwt-key-32-chars-min';

function createTestEnv() {
  return loadEnv({
    NODE_ENV: 'test',
    JWT_SECRET: TEST_SECRET,
    JWT_EXPIRES_IN: '1h',
    STORAGE_DIR: './storage/test-cad-files',
  });
}

function createMockMysqlService(usersStore: UserRow[]): MysqlService {
  return {
    query: async <T extends RowDataPacket[]>(sql: string, params: unknown[] = []): Promise<T> => {
      if (sql.includes('SELECT id FROM users WHERE email = ?')) {
        const email = params[0] as string;
        const found = usersStore.filter((u) => u.email === email).map((u) => ({ id: u.id }));
        return found as unknown as T;
      }
      if (sql.includes('FROM users WHERE email = ?')) {
        const email = params[0] as string;
        return usersStore.filter((u) => u.email === email) as unknown as T;
      }
      if (sql.includes('FROM users WHERE id = ?')) {
        const id = params[0] as string;
        return usersStore.filter((u) => u.id === id) as unknown as T;
      }
      return [] as unknown as T;
    },
    execute: async (sql: string, params: unknown[] = []): Promise<ResultSetHeader> => {
      if (sql.includes('INSERT INTO users')) {
        const [id, email, password_hash, full_name] = params as [
          string,
          string,
          string,
          string | null,
        ];
        usersStore.push({
          id,
          email,
          password_hash,
          full_name,
          avatar_url: null,
          preferred_unit: 'mm',
          created_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-01-01T00:00:00.000Z',
        });
        return { affectedRows: 1 } as ResultSetHeader;
      }
      return { affectedRows: 0 } as ResultSetHeader;
    },
    withTransaction: async <T>(fn: (conn: PoolConnection) => Promise<T>): Promise<T> => {
      return fn({} as PoolConnection);
    },
    ping: async () => undefined,
    ensureMysqlSchema: async () => undefined,
    close: async () => undefined,
  };
}

describe('auth middleware & auth routes', () => {
  let usersStore: UserRow[];

  beforeEach(() => {
    usersStore = [
      {
        id: TEST_USER_ID,
        email: 'cad@example.com',
        password_hash: 'unused',
        full_name: 'CAD User',
        avatar_url: null,
        preferred_unit: 'mm',
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
      },
    ];
  });

  it('returns 401 when Authorization header is missing or malformed', async () => {
    const app = await buildApp({
      env: createTestEnv(),
      mysqlService: createMockMysqlService(usersStore),
    });

    const missingRes = await app.inject({ method: 'GET', url: '/api/v1/profile' });
    expect(missingRes.statusCode).toBe(401);
    expect(missingRes.json().error.code).toBe('UNAUTHORIZED');

    const malformedRes = await app.inject({
      method: 'GET',
      url: '/api/v1/profile',
      headers: { authorization: 'Basic abc123' },
    });
    expect(malformedRes.statusCode).toBe(401);
    await app.close();
  });

  it('returns 401 for an invalid or wrong-issuer HS256 JWT and 200 for a valid one', async () => {
    const env = createTestEnv();
    const app = await buildApp({
      env,
      mysqlService: createMockMysqlService(usersStore),
    });

    const badJwt = await new SignJWT({ email: 'cad@example.com', role: 'authenticated' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(TEST_USER_ID)
      .setIssuer('https://wrong-issuer.example.com')
      .setAudience(JWT_AUDIENCE)
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode(TEST_SECRET));

    const badRes = await app.inject({
      method: 'GET',
      url: '/api/v1/profile',
      headers: { authorization: `Bearer ${badJwt}` },
    });
    expect(badRes.statusCode).toBe(401);

    const validJwt = await new SignJWT({ email: 'cad@example.com', role: 'authenticated' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(TEST_USER_ID)
      .setIssuer(JWT_ISSUER)
      .setAudience(JWT_AUDIENCE)
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode(TEST_SECRET));

    const okRes = await app.inject({
      method: 'GET',
      url: '/api/v1/profile',
      headers: { authorization: `Bearer ${validJwt}` },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json().profile.id).toBe(TEST_USER_ID);

    await app.close();
  });

  it('rejects tokens with non-UUID sub or non-authenticated role', async () => {
    const env = createTestEnv();
    const app = await buildApp({
      env,
      mysqlService: createMockMysqlService(usersStore),
    });

    const nonUuidSubToken = await new SignJWT({ email: 'cad@example.com', role: 'authenticated' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('not-a-uuid')
      .setIssuer(JWT_ISSUER)
      .setAudience(JWT_AUDIENCE)
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode(TEST_SECRET));

    const nonUuidRes = await app.inject({
      method: 'GET',
      url: '/api/v1/profile',
      headers: { authorization: `Bearer ${nonUuidSubToken}` },
    });
    expect(nonUuidRes.statusCode).toBe(401);

    const anonRoleToken = await new SignJWT({ email: 'cad@example.com', role: 'anon' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(TEST_USER_ID)
      .setIssuer(JWT_ISSUER)
      .setAudience(JWT_AUDIENCE)
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode(TEST_SECRET));

    const anonRes = await app.inject({
      method: 'GET',
      url: '/api/v1/profile',
      headers: { authorization: `Bearer ${anonRoleToken}` },
    });
    expect(anonRes.statusCode).toBe(401);

    await app.close();
  });

  it('supports signup, duplicate email rejection, signin, invalid credentials, and /auth/me', async () => {
    const env = createTestEnv();
    const app = await buildApp({
      env,
      mysqlService: createMockMysqlService(usersStore),
    });

    // 1. Signup new user
    const signupRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/signup',
      payload: {
        email: 'NewUser@Desqoo.dev',
        password: 'strong-password-123',
        fullName: 'New Engineer',
      },
    });
    expect(signupRes.statusCode).toBe(201);
    const signupBody = signupRes.json();
    expect(signupBody.accessToken).toBeTypeOf('string');
    expect(signupBody.user.email).toBe('newuser@desqoo.dev');
    expect(signupBody.profile.full_name).toBe('New Engineer');

    // 2. Duplicate email -> 409 EMAIL_EXISTS
    const dupRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/signup',
      payload: {
        email: 'newuser@desqoo.dev',
        password: 'strong-password-123',
      },
    });
    expect(dupRes.statusCode).toBe(409);
    expect(dupRes.json().error.code).toBe('EMAIL_EXISTS');

    // 3. Signin with wrong password -> 401 INVALID_CREDENTIALS
    const badSigninRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/signin',
      payload: {
        email: 'newuser@desqoo.dev',
        password: 'wrong-password',
      },
    });
    expect(badSigninRes.statusCode).toBe(401);
    expect(badSigninRes.json().error.code).toBe('INVALID_CREDENTIALS');

    // 4. Signin with valid password -> 200
    const signinRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/signin',
      payload: {
        email: 'newuser@desqoo.dev',
        password: 'strong-password-123',
      },
    });
    expect(signinRes.statusCode).toBe(200);
    const { accessToken } = signinRes.json();
    expect(accessToken).toBeTypeOf('string');

    // 5. GET /api/v1/auth/me with accessToken
    const meRes = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json().user.email).toBe('newuser@desqoo.dev');
    expect(meRes.json().profile.preferred_unit).toBe('mm');

    // 6. Signin with unknown email -> 401 INVALID_CREDENTIALS (runs dummy scrypt)
    const unknownRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/signin',
      payload: {
        email: 'nobody@desqoo.dev',
        password: 'strong-password-123',
      },
    });
    expect(unknownRes.statusCode).toBe(401);
    expect(unknownRes.json().error.code).toBe('INVALID_CREDENTIALS');

    await app.close();
  });

  it('enforces per-route rate limit (max 15/min) on /api/v1/auth/signin', async () => {
    const app = await buildApp({
      env: createTestEnv(),
      mysqlService: createMockMysqlService(usersStore),
    });

    for (let i = 0; i < 15; i += 1) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/signin',
        payload: { email: 'nobody@desqoo.dev', password: 'wrong' },
      });
      expect(res.statusCode).toBe(401);
    }

    const rateLimitedRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/signin',
      payload: { email: 'nobody@desqoo.dev', password: 'wrong' },
    });
    expect(rateLimitedRes.statusCode).toBe(429);
    expect(rateLimitedRes.json().error.code).toBe('RATE_LIMITED');

    await app.close();
  });
});
