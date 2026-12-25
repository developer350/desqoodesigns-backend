import type { SupabaseClient } from '@supabase/supabase-js';
import { SignJWT } from 'jose';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import type { SupabaseService } from '../src/services/supabase.service.js';
import type {
  Database,
  ProfileRow,
  ProjectRow,
  ProjectVersionRow,
} from '../src/types/database.js';
import { loadEnv } from '../src/utils/env.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '99999999-9999-4999-8999-999999999999';
const PROJECT_ID = '22222222-2222-4222-8222-222222222222';
const TEST_SECRET = 'test-super-secret-jwt-key-32-chars-min';
const TEST_SUPABASE_URL = 'https://example.supabase.co';

function createTestEnv(overrides: Record<string, string> = {}) {
  return loadEnv({
    NODE_ENV: 'test',
    SUPABASE_URL: TEST_SUPABASE_URL,
    SUPABASE_ANON_KEY: 'test-anon-key',
    JWT_VERIFY_MODE: 'hs256',
    SUPABASE_JWT_SECRET: TEST_SECRET,
    ...overrides,
  });
}

async function signTestJwt(userId = USER_ID): Promise<string> {
  return new SignJWT({ email: 'engineer@desqoo.dev', role: 'authenticated' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(userId)
    .setIssuer(`${TEST_SUPABASE_URL}/auth/v1`)
    .setAudience('authenticated')
    .setExpirationTime('1h')
    .sign(new TextEncoder().encode(TEST_SECRET));
}

describe('API routes integration (app.inject)', () => {
  let profilesStore: ProfileRow[];
  let projectsStore: ProjectRow[];
  let versionsStore: ProjectVersionRow[];
  let token: string;
  let checkHealthMock: ReturnType<typeof vi.fn>;
  let verifyStepHeaderResult: { validHeader: boolean; sizeBytes: number | null };
  let removedPaths: string[];

  beforeEach(async () => {
    token = await signTestJwt();
    checkHealthMock = vi.fn(async () => undefined);
    verifyStepHeaderResult = { validHeader: true, sizeBytes: 4096 };
    removedPaths = [];

    profilesStore = [
      {
        id: USER_ID,
        email: 'engineer@desqoo.dev',
        full_name: 'CAD Engineer',
        avatar_url: null,
        preferred_unit: 'mm',
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
      },
    ];

    projectsStore = [
      {
        id: PROJECT_ID,
        owner_id: USER_ID,
        name: 'Gearbox Housing',
        description: null,
        original_filename: 'housing.step',
        original_storage_path: `${USER_ID}/${PROJECT_ID}/original/housing.step`,
        original_size_bytes: 2048,
        original_bbox_x_mm: 100,
        original_bbox_y_mm: 80,
        original_bbox_z_mm: 50,
        current_version_id: null,
        version_count: 0,
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
      },
    ];

    versionsStore = [];
  });

  function createMockSupabaseService(): SupabaseService {
    const createTableBuilder = (table: 'profiles' | 'projects' | 'project_versions') => {
      const filters: Array<{ col: string; val: unknown }> = [];
      let orderBy: { col: string; ascending: boolean } | null = null;
      let rangeBounds: { from: number; to: number } | null = null;
      let wantCount = false;

      const applyFilters = <T extends Record<string, unknown>>(rows: T[]): T[] => {
        let result = rows.filter((row) =>
          filters.every((f) => row[f.col] === f.val),
        );
        if (orderBy) {
          const { col, ascending } = orderBy;
          result = [...result].sort((a, b) => {
            const av = a[col] as number | string;
            const bv = b[col] as number | string;
            if (av < bv) return ascending ? -1 : 1;
            if (av > bv) return ascending ? 1 : -1;
            return 0;
          });
        }
        return result;
      };

      const getStore = (): Record<string, unknown>[] => {
        if (table === 'profiles') return profilesStore as unknown as Record<string, unknown>[];
        if (table === 'projects') return projectsStore as unknown as Record<string, unknown>[];
        return versionsStore as unknown as Record<string, unknown>[];
      };

      const builder: Record<string, unknown> = {
        select(_cols?: string, opts?: { count?: string }) {
          if (opts?.count === 'exact') {
            wantCount = true;
          }
          return builder;
        },
        eq(col: string, val: unknown) {
          filters.push({ col, val });
          return builder;
        },
        order(col: string, opts?: { ascending?: boolean }) {
          orderBy = { col, ascending: opts?.ascending ?? true };
          return builder;
        },
        range(from: number, to: number) {
          rangeBounds = { from, to };
          return builder;
        },
        async maybeSingle() {
          const matched = applyFilters(getStore());
          return { data: matched[0] ?? null, error: null };
        },
        async single() {
          const matched = applyFilters(getStore());
          return { data: matched[0] ?? null, error: null };
        },
        insert(payload: Record<string, unknown>) {
          const now = new Date().toISOString();
          const row = {
            ...payload,
            created_at: payload.created_at ?? now,
            ...(table === 'projects'
              ? {
                  updated_at: payload.updated_at ?? now,
                  version_count: payload.version_count ?? 0,
                  current_version_id: payload.current_version_id ?? null,
                }
              : {}),
          };

          if (table === 'project_versions') {
            const dup = versionsStore.find(
              (v) =>
                v.project_id === row.project_id &&
                v.version_number === row.version_number,
            );
            if (dup) {
              return {
                select: () => ({
                  single: async () => ({
                    data: null,
                    error: { code: '23505', message: 'duplicate key value' },
                  }),
                }),
              };
            }
          }

          getStore().push(row);
          return {
            select: () => ({
              single: async () => ({ data: row, error: null }),
            }),
          };
        },
        update(updates: Record<string, unknown>) {
          const updateFilters: Array<{ col: string; val: unknown }> = [];
          const updateBuilder: Record<string, unknown> = {
            eq(col: string, val: unknown) {
              updateFilters.push({ col, val });
              return updateBuilder;
            },
            select() {
              return {
                maybeSingle: async () => {
                  const store = getStore();
                  const idx = store.findIndex((row) =>
                    updateFilters.every((f) => row[f.col] === f.val),
                  );
                  if (idx === -1) {
                    return { data: null, error: null };
                  }
                  const updated = {
                    ...store[idx],
                    ...updates,
                    updated_at: new Date().toISOString(),
                  };
                  store[idx] = updated;
                  return { data: updated, error: null };
                },
              };
            },
            then(resolve: (value: { error: null }) => void) {
              const store = getStore();
              for (let i = 0; i < store.length; i += 1) {
                const row = store[i];
                if (row && updateFilters.every((f) => row[f.col] === f.val)) {
                  store[i] = { ...row, ...updates, updated_at: new Date().toISOString() };
                }
              }
              resolve({ error: null });
            },
          };
          return updateBuilder;
        },
        delete() {
          const deleteFilters: Array<{ col: string; val: unknown }> = [];
          const deleteBuilder: Record<string, unknown> = {
            eq(col: string, val: unknown) {
              deleteFilters.push({ col, val });
              return deleteBuilder;
            },
            then(resolve: (value: { error: null }) => void) {
              if (table === 'projects') {
                projectsStore = projectsStore.filter(
                  (row) =>
                    !deleteFilters.every(
                      (f) => (row as unknown as Record<string, unknown>)[f.col] === f.val,
                    ),
                );
              }
              resolve({ error: null });
            },
          };
          return deleteBuilder;
        },
        then(resolve: (value: { data: unknown[]; count?: number; error: null }) => void) {
          const matched = applyFilters(getStore());
          const sliced = rangeBounds
            ? matched.slice(rangeBounds.from, rangeBounds.to + 1)
            : matched;
          resolve({
            data: sliced,
            ...(wantCount ? { count: matched.length } : {}),
            error: null,
          });
        },
      };

      return builder;
    };

    const mockClient = {
      from: (table: 'profiles' | 'projects' | 'project_versions') => createTableBuilder(table),
      rpc: async (
        fn: string,
        args: { p_project_id: string; p_filename?: string | null },
      ) => {
        if (fn === 'allocate_project_version') {
          const project = projectsStore.find(
            (p) => p.id === args.p_project_id && p.owner_id === USER_ID,
          );
          if (!project) {
            return {
              data: null,
              error: { code: 'P0002', message: 'Project not found or access denied' },
            };
          }
          project.version_count += 1;
          const filename = args.p_filename || 'model.step';
          const storagePath = `${USER_ID}/${project.id}/versions/v${project.version_count}_${filename}`;
          return {
            data: [{ version_number: project.version_count, storage_path: storagePath }],
            error: null,
          };
        }
        return { data: null, error: { code: '42883', message: 'Unknown RPC' } };
      },
    } as unknown as SupabaseClient<Database>;

    return {
      createUserClient: () => mockClient,
      checkHealth: checkHealthMock as unknown as () => Promise<void>,
      createSignedUploadUrl: async (_client, storagePath) => ({
        signedUrl: `https://example.supabase.co/storage/v1/object/upload/sign/cad-files/${storagePath}?token=upload-tok`,
        token: 'upload-tok',
        path: storagePath,
      }),
      createSignedDownloadUrl: async (_client, storagePath, downloadFilename) => ({
        signedUrl: `https://example.supabase.co/storage/v1/object/sign/cad-files/${storagePath}?token=dl-tok&download=${encodeURIComponent(downloadFilename ?? '')}`,
      }),
      verifyStepObjectHeader: async () => verifyStepHeaderResult,
      removeStorageObjects: async (_client, paths) => {
        removedPaths.push(...paths);
      },
    };
  }

  it('GET /health and /health/ready return 200 when Supabase is healthy and 503 when unreachable', async () => {
    const app = await buildApp({
      env: createTestEnv(),
      supabaseService: createMockSupabaseService(),
    });

    const healthRes = await app.inject({ method: 'GET', url: '/health' });
    expect(healthRes.statusCode).toBe(200);
    expect(healthRes.json().status).toBe('ok');

    const readyRes = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(readyRes.statusCode).toBe(200);
    expect(readyRes.json()).toMatchObject({ status: 'ready', supabase: 'ok' });

    checkHealthMock.mockRejectedValueOnce(new Error('Supabase unreachable'));
    const notReadyRes = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(notReadyRes.statusCode).toBe(503);
    expect(notReadyRes.json()).toMatchObject({ status: 'not_ready', supabase: 'unreachable' });

    await app.close();
  });

  it('strips trailing slashes from CORS_ORIGIN', async () => {
    const app = await buildApp({
      env: createTestEnv({ CORS_ORIGIN: 'https://cad.desqoo.dev/' }),
      supabaseService: createMockSupabaseService(),
    });

    const res = await app.inject({
      method: 'OPTIONS',
      url: '/health',
      headers: {
        origin: 'https://cad.desqoo.dev',
        'access-control-request-method': 'GET',
      },
    });
    expect(res.headers['access-control-allow-origin']).toBe('https://cad.desqoo.dev');

    await app.close();
  });

  it('reads and updates user profile via /api/v1/profile', async () => {
    const app = await buildApp({
      env: createTestEnv(),
      supabaseService: createMockSupabaseService(),
    });

    const getRes = await app.inject({
      method: 'GET',
      url: '/api/v1/profile',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json().profile.preferred_unit).toBe('mm');

    const patchRes = await app.inject({
      method: 'PATCH',
      url: '/api/v1/profile',
      headers: { authorization: `Bearer ${token}` },
      payload: { fullName: 'Updated Engineer', preferredUnit: 'in' },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().profile.full_name).toBe('Updated Engineer');
    expect(patchRes.json().profile.preferred_unit).toBe('in');

    await app.close();
  });

  it('supports project CRUD, signed download URL, and storage-first delete', async () => {
    const app = await buildApp({
      env: createTestEnv(),
      supabaseService: createMockSupabaseService(),
    });

    // List
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/projects?limit=10&offset=0',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().total).toBe(1);

    // Create
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        name: 'Turbine Blade',
        originalFilename: 'blade.step',
        originalSizeBytes: 4096,
        bbox: { xMm: 50, yMm: 30, zMm: 10 },
      },
    });
    expect(createRes.statusCode).toBe(201);
    const createdProject = createRes.json().project as ProjectRow;
    expect(createRes.json().upload.signedUrl).toContain('blade.step');

    // Update
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/projects/${createdProject.id}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { name: 'Turbine Blade Rev2' },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().project.name).toBe('Turbine Blade Rev2');

    // Original download URL
    const dlRes = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${createdProject.id}/original-download-url`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(dlRes.statusCode).toBe(200);
    expect(dlRes.json().downloadUrl).toContain('download=blade.step');

    // Delete (storage-first)
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/projects/${createdProject.id}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(delRes.statusCode).toBe(204);
    expect(removedPaths).toContain(createdProject.original_storage_path);

    await app.close();
  });

  it('allocates, verifies STEP header, confirms version, and serves version download URL', async () => {
    const app = await buildApp({
      env: createTestEnv(),
      supabaseService: createMockSupabaseService(),
    });

    // 1. Allocate version
    const allocRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${PROJECT_ID}/versions/allocate`,
      headers: { authorization: `Bearer ${token}` },
      payload: { filename: 'housing_2x.step' },
    });
    expect(allocRes.statusCode).toBe(201);
    const allocBody = allocRes.json();
    expect(allocBody.versionNumber).toBe(1);
    expect(allocBody.storagePath).toBe(
      `${USER_ID}/${PROJECT_ID}/versions/v1_housing_2x.step`,
    );

    // 2. Reject brepValid: false
    const invalidBrepRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${PROJECT_ID}/versions/confirm`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        versionNumber: 1,
        storagePath: allocBody.storagePath,
        sizeBytes: 4096,
        scaleMode: 'uniform',
        scaleX: 2,
        scaleY: 2,
        scaleZ: 2,
        targetXMm: 200,
        targetYMm: 160,
        targetZMm: 100,
        brepValid: false,
      },
    });
    expect(invalidBrepRes.statusCode).toBe(400);

    // 3. Reject invalid STEP header (422 INVALID_STEP_FILE)
    verifyStepHeaderResult = { validHeader: false, sizeBytes: 4096 };
    const badStepRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${PROJECT_ID}/versions/confirm`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        versionNumber: 1,
        storagePath: allocBody.storagePath,
        sizeBytes: 4096,
        scaleMode: 'uniform',
        scaleX: 2,
        scaleY: 2,
        scaleZ: 2,
        targetXMm: 200,
        targetYMm: 160,
        targetZMm: 100,
        brepValid: true,
      },
    });
    expect(badStepRes.statusCode).toBe(422);
    expect(badStepRes.json().error.code).toBe('INVALID_STEP_FILE');

    // 4. Confirm valid version
    verifyStepHeaderResult = { validHeader: true, sizeBytes: 4096 };
    const confirmRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${PROJECT_ID}/versions/confirm`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        versionNumber: 1,
        storagePath: allocBody.storagePath,
        sizeBytes: 4096,
        label: '2x Uniform',
        scaleMode: 'uniform',
        scaleX: 2,
        scaleY: 2,
        scaleZ: 2,
        targetXMm: 200,
        targetYMm: 160,
        targetZMm: 100,
        brepValid: true,
      },
    });
    expect(confirmRes.statusCode).toBe(201);
    const version = confirmRes.json().version as ProjectVersionRow;
    expect(version.version_number).toBe(1);
    expect(version.size_bytes).toBe(4096);

    // 5. List versions
    const listVersionsRes = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${PROJECT_ID}/versions`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(listVersionsRes.statusCode).toBe(200);
    expect(listVersionsRes.json().items).toHaveLength(1);

    // 6. Download URL
    const dlRes = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${PROJECT_ID}/versions/${version.id}/download-url`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(dlRes.statusCode).toBe(200);
    expect(dlRes.json().filename).toBe('v1_housing_2x.step');

    await app.close();
  });

  it('handles /api/v1/cad/validate path ownership and 501 noop provider', async () => {
    const app = await buildApp({
      env: createTestEnv(),
      supabaseService: createMockSupabaseService(),
    });

    const otherUserRes = await app.inject({
      method: 'POST',
      url: '/api/v1/cad/validate',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        storagePath: `${OTHER_USER_ID}/${PROJECT_ID}/original/housing.step`,
      },
    });
    expect(otherUserRes.statusCode).toBe(400);

    const validPathRes = await app.inject({
      method: 'POST',
      url: '/api/v1/cad/validate',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        storagePath: `${USER_ID}/${PROJECT_ID}/original/housing.step`,
      },
    });
    expect(validPathRes.statusCode).toBe(501);
    expect(validPathRes.json().error.code).toBe('SERVER_CAD_UNAVAILABLE');

    await app.close();
  });
});
