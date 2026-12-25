import type { SupabaseClient } from '@supabase/supabase-js';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import type { AuthClientLike } from '../src/routes/auth.routes.js';
import type { SupabaseService } from '../src/services/supabase.service.js';
import type { Database, ProfileRow } from '../src/types/database.js';
import { loadEnv } from '../src/utils/env.js';

const TEST_USER_ID = '11111111-1111-4111-8111-111111111111';
const TEST_SECRET = 'test-super-secret-jwt-key-32-chars-min';
const TEST_SUPABASE_URL = 'https://example.supabase.co';
const TEST_ISSUER = `${TEST_SUPABASE_URL}/auth/v1`;
const TEST_AUDIENCE = 'authenticated';

function createTestEnv(mode: 'jwks' | 'hs256' = 'hs256') {
  return loadEnv({
    NODE_ENV: 'test',
    SUPABASE_URL: TEST_SUPABASE_URL,
    SUPABASE_ANON_KEY: 'test-anon-key',
    JWT_VERIFY_MODE: mode,
    SUPABASE_JWT_AUDIENCE: TEST_AUDIENCE,
    ...(mode === 'hs256' ? { SUPABASE_JWT_SECRET: TEST_SECRET } : {}),
  });
}

function createMockSupabaseService(profile: ProfileRow): SupabaseService {
  const mockClient = {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: profile, error: null }),
        }),
      }),
    }),
  } as unknown as SupabaseClient<Database>;

  return {
    createUserClient: vi.fn(() => mockClient),
    checkHealth: vi.fn(async () => undefined),
    createSignedUploadUrl: vi.fn(),
    createSignedDownloadUrl: vi.fn(),
    verifyStepObjectHeader: vi.fn(),
    removeStorageObjects: vi.fn(),
  };
}

describe('auth middleware (JWKS & HS256)', () => {
  let profile: ProfileRow;

  beforeEach(() => {
    profile = {
      id: TEST_USER_ID,
      email: 'cad@example.com',
      full_name: 'CAD User',
      avatar_url: null,
      preferred_unit: 'mm',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    };
  });

  it('returns 401 when Authorization header is missing or malformed', async () => {
    const app = await buildApp({
      env: createTestEnv('hs256'),
      supabaseService: createMockSupabaseService(profile),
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

  it('verifies ES256 tokens via JWKS resolver and rejects wrong issuer', async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    const jwk = await exportJWK(publicKey);
    jwk.kid = 'test-es256-key';
    jwk.alg = 'ES256';
    jwk.use = 'sig';

    const localJwks = createLocalJWKSet({ keys: [jwk] });
    const supabaseService = createMockSupabaseService(profile);

    const app = await buildApp({
      env: createTestEnv('jwks'),
      supabaseService,
      customKeyResolver: localJwks,
    });

    const validJwt = await new SignJWT({ email: 'cad@example.com', role: 'authenticated' })
      .setProtectedHeader({ alg: 'ES256', kid: 'test-es256-key' })
      .setSubject(TEST_USER_ID)
      .setIssuer(TEST_ISSUER)
      .setAudience(TEST_AUDIENCE)
      .setExpirationTime('1h')
      .sign(privateKey);

    const okRes = await app.inject({
      method: 'GET',
      url: '/api/v1/profile',
      headers: { authorization: `Bearer ${validJwt}` },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json().profile.id).toBe(TEST_USER_ID);
    expect(supabaseService.createUserClient).toHaveBeenCalledWith(validJwt);

    const badIssuerJwt = await new SignJWT({ email: 'cad@example.com', role: 'authenticated' })
      .setProtectedHeader({ alg: 'ES256', kid: 'test-es256-key' })
      .setSubject(TEST_USER_ID)
      .setIssuer('https://wrong-issuer.example.com/auth/v1')
      .setAudience(TEST_AUDIENCE)
      .setExpirationTime('1h')
      .sign(privateKey);

    const badRes = await app.inject({
      method: 'GET',
      url: '/api/v1/profile',
      headers: { authorization: `Bearer ${badIssuerJwt}` },
    });
    expect(badRes.statusCode).toBe(401);

    await app.close();
  });

  it('verifies HS256 dev tokens and rejects wrong issuer', async () => {
    const app = await buildApp({
      env: createTestEnv('hs256'),
      supabaseService: createMockSupabaseService(profile),
    });

    const badJwt = await new SignJWT({ email: 'cad@example.com', role: 'authenticated' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(TEST_USER_ID)
      .setIssuer('https://wrong-issuer.example.com')
      .setAudience(TEST_AUDIENCE)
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
      .setIssuer(TEST_ISSUER)
      .setAudience(TEST_AUDIENCE)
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
    const app = await buildApp({
      env: createTestEnv('hs256'),
      supabaseService: createMockSupabaseService(profile),
    });

    const nonUuidSubToken = await new SignJWT({ email: 'cad@example.com', role: 'authenticated' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('not-a-uuid')
      .setIssuer(TEST_ISSUER)
      .setAudience(TEST_AUDIENCE)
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
      .setIssuer(TEST_ISSUER)
      .setAudience(TEST_AUDIENCE)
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
});

describe('auth proxy routes (/api/v1/auth/*)', () => {
  let profile: ProfileRow;

  beforeEach(() => {
    profile = {
      id: TEST_USER_ID,
      email: 'cad@example.com',
      full_name: 'CAD User',
      avatar_url: null,
      preferred_unit: 'mm',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    };
  });

  it('POST /api/v1/auth/signup returns 201 with session & profile, or needsConfirmation when session is null', async () => {
    const signUpMock = vi
      .fn()
      .mockResolvedValueOnce({
        data: {
          user: { id: TEST_USER_ID, email: 'cad@example.com' },
          session: { access_token: 'access-token-123' },
        },
        error: null,
      })
      .mockResolvedValueOnce({
        data: {
          user: { id: TEST_USER_ID, email: 'pending@example.com' },
          session: null,
        },
        error: null,
      });

    const authClient: AuthClientLike = {
      auth: {
        signUp: signUpMock,
        signInWithPassword: vi.fn(),
      },
    };

    const supabaseService = createMockSupabaseService(profile);
    const app = await buildApp({
      env: createTestEnv('hs256'),
      supabaseService,
      authClient,
    });

    const resWithSession = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/signup',
      payload: {
        email: 'cad@example.com',
        password: 'password123',
        fullName: 'CAD User',
      },
    });

    expect(resWithSession.statusCode).toBe(201);
    const body1 = resWithSession.json();
    expect(body1.accessToken).toBe('access-token-123');
    expect(body1.needsConfirmation).toBe(false);
    expect(body1.user).toEqual({
      id: TEST_USER_ID,
      email: 'cad@example.com',
      fullName: 'CAD User',
    });
    expect(body1.profile.id).toBe(TEST_USER_ID);
    expect(supabaseService.createUserClient).toHaveBeenCalledWith('access-token-123');

    const resPending = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/signup',
      payload: {
        email: 'pending@example.com',
        password: 'password123',
      },
    });

    expect(resPending.statusCode).toBe(201);
    const body2 = resPending.json();
    expect(body2.accessToken).toBeNull();
    expect(body2.needsConfirmation).toBe(true);
    expect(body2.user).toEqual({
      id: TEST_USER_ID,
      email: 'pending@example.com',
      fullName: null,
    });
    expect(body2.profile.preferred_unit).toBe('mm');

    await app.close();
  });

  it('POST /api/v1/auth/signup maps duplicate email to 409 EMAIL_EXISTS and rejects invalid payloads', async () => {
    const authClient: AuthClientLike = {
      auth: {
        signUp: vi.fn().mockResolvedValue({
          data: { user: null, session: null },
          error: { message: 'User already registered', status: 422, code: 'user_already_exists' },
        }),
        signInWithPassword: vi.fn(),
      },
    };

    const app = await buildApp({
      env: createTestEnv('hs256'),
      supabaseService: createMockSupabaseService(profile),
      authClient,
    });

    const dupRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/signup',
      payload: {
        email: 'cad@example.com',
        password: 'password123',
      },
    });
    expect(dupRes.statusCode).toBe(409);
    expect(dupRes.json().error.code).toBe('EMAIL_EXISTS');

    const invalidRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/signup',
      payload: {
        email: 'not-an-email',
        password: 'short',
        extraField: 'nope',
      },
    });
    expect(invalidRes.statusCode).toBe(400);
    expect(invalidRes.json().error.code).toBe('VALIDATION_ERROR');

    await app.close();
  });

  it('POST /api/v1/auth/signin returns 200 with token & profile, and 401 on invalid credentials', async () => {
    const signInMock = vi
      .fn()
      .mockResolvedValueOnce({
        data: {
          user: { id: TEST_USER_ID, email: 'cad@example.com' },
          session: { access_token: 'signin-token-456' },
        },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { user: null, session: null },
        error: { message: 'Invalid login credentials', status: 400 },
      });

    const authClient: AuthClientLike = {
      auth: {
        signUp: vi.fn(),
        signInWithPassword: signInMock,
      },
    };

    const supabaseService = createMockSupabaseService(profile);
    const app = await buildApp({
      env: createTestEnv('hs256'),
      supabaseService,
      authClient,
    });

    const okRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/signin',
      payload: {
        email: 'cad@example.com',
        password: 'password123',
      },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json()).toEqual({
      accessToken: 'signin-token-456',
      user: {
        id: TEST_USER_ID,
        email: 'cad@example.com',
        fullName: 'CAD User',
      },
      profile,
    });
    expect(supabaseService.createUserClient).toHaveBeenCalledWith('signin-token-456');

    const failRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/signin',
      payload: {
        email: 'cad@example.com',
        password: 'wrong-password',
      },
    });
    expect(failRes.statusCode).toBe(401);
    expect(failRes.json().error.code).toBe('UNAUTHORIZED');
    expect(failRes.json().error.message).toBe('Invalid email or password');

    await app.close();
  });

  it('GET /api/v1/auth/me requires authentication and returns current user & profile', async () => {
    const app = await buildApp({
      env: createTestEnv('hs256'),
      supabaseService: createMockSupabaseService(profile),
    });

    const unauthRes = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
    });
    expect(unauthRes.statusCode).toBe(401);
    expect(unauthRes.json().error.code).toBe('UNAUTHORIZED');

    const validJwt = await new SignJWT({ email: 'cad@example.com', role: 'authenticated' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(TEST_USER_ID)
      .setIssuer(TEST_ISSUER)
      .setAudience(TEST_AUDIENCE)
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode(TEST_SECRET));

    const meRes = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${validJwt}` },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json()).toEqual({
      user: {
        id: TEST_USER_ID,
        email: 'cad@example.com',
        fullName: 'CAD User',
      },
      profile,
    });

    await app.close();
  });
});
