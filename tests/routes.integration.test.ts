import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SignJWT } from 'jose';
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { JWT_AUDIENCE, JWT_ISSUER } from '../src/middleware/auth.middleware.js';
import type { MysqlService } from '../src/services/db.service.js';
import { createStorageService, type StorageService } from '../src/services/storage.service.js';
import type { ProjectRow, ProjectVersionRow } from '../src/types/database.js';
import { loadEnv } from '../src/utils/env.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const PROJECT_ID = '22222222-2222-4222-8222-222222222222';
const VERSION_ID = '33333333-3333-4333-8333-333333333333';
const TEST_SECRET = 'test-super-secret-jwt-key-32-chars-min';

function createTestEnv(storageDir: string, nodeEnv: 'test' | 'production' = 'test') {
  return loadEnv({
    NODE_ENV: nodeEnv,
    JWT_SECRET: TEST_SECRET,
    JWT_EXPIRES_IN: '1h',
    STORAGE_DIR: storageDir,
    DB_USERNAME: 'desqoo_app',
    DB_PASSWORD: 'test-db-password',
  });
}

async function signTestJwt(): Promise<string> {
  return new SignJWT({ email: 'engineer@desqoo.dev', role: 'authenticated' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(USER_ID)
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setExpirationTime('1h')
    .sign(new TextEncoder().encode(TEST_SECRET));
}

describe('API routes integration (app.inject)', () => {
  let tempDir: string;
  let projectsStore: ProjectRow[];
  let versionsStore: ProjectVersionRow[];
  let token: string;
  let pingMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'desqoo-routes-test-'));
    token = await signTestJwt();
    pingMock = vi.fn(async () => undefined);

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

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  function buildMockedMysqlService(): MysqlService {
    const queryHandler = async <T extends RowDataPacket[]>(
      sql: string,
      params: unknown[] = [],
    ): Promise<T> => {
      if (sql.includes('SELECT COUNT(*) AS total FROM projects')) {
        const ownerId = params[0] as string;
        const count = projectsStore.filter((p) => p.owner_id === ownerId).length;
        return [{ total: count }] as unknown as T;
      }
      if (sql.includes('FROM projects') && sql.includes('ORDER BY updated_at DESC')) {
        const ownerId = params[0] as string;
        return projectsStore.filter((p) => p.owner_id === ownerId) as unknown as T;
      }
      if (sql.includes('SELECT version_count FROM projects WHERE id = ? AND owner_id = ?')) {
        const [projectId, ownerId] = params as [string, string];
        return projectsStore
          .filter((p) => p.id === projectId && p.owner_id === ownerId)
          .map((p) => ({ version_count: p.version_count })) as unknown as T;
      }
      if (sql.includes('SELECT id, version_count FROM projects WHERE id = ? AND owner_id = ?')) {
        const [projectId, ownerId] = params as [string, string];
        return projectsStore
          .filter((p) => p.id === projectId && p.owner_id === ownerId)
          .map((p) => ({ id: p.id, version_count: p.version_count })) as unknown as T;
      }
      if (sql.includes('SELECT id FROM projects WHERE id = ? AND owner_id = ?')) {
        const [projectId, ownerId] = params as [string, string];
        return projectsStore
          .filter((p) => p.id === projectId && p.owner_id === ownerId)
          .map((p) => ({ id: p.id })) as unknown as T;
      }
      if (sql.includes('SELECT * FROM projects WHERE id = ? AND owner_id = ?')) {
        const [projectId, ownerId] = params as [string, string];
        return projectsStore.filter(
          (p) => p.id === projectId && p.owner_id === ownerId,
        ) as unknown as T;
      }
      if (sql.includes('SELECT storage_path FROM project_versions WHERE project_id = ? AND owner_id = ?')) {
        const [projectId, ownerId] = params as [string, string];
        return versionsStore
          .filter((v) => v.project_id === projectId && v.owner_id === ownerId)
          .map((v) => ({ storage_path: v.storage_path })) as unknown as T;
      }
      if (sql.includes('FROM project_versions') && sql.includes('ORDER BY version_number DESC')) {
        const [projectId, ownerId] = params as [string, string];
        return versionsStore
          .filter((v) => v.project_id === projectId && v.owner_id === ownerId)
          .sort((a, b) => b.version_number - a.version_number) as unknown as T;
      }
      if (sql.includes('SELECT * FROM project_versions WHERE id = ? AND project_id = ? AND owner_id = ?')) {
        const [versionId, projectId, ownerId] = params as [string, string, string];
        return versionsStore.filter(
          (v) => v.id === versionId && v.project_id === projectId && v.owner_id === ownerId,
        ) as unknown as T;
      }
      if (sql.includes('SELECT * FROM project_versions WHERE id = ? AND owner_id = ?')) {
        const [versionId, ownerId] = params as [string, string];
        return versionsStore.filter(
          (v) => v.id === versionId && v.owner_id === ownerId,
        ) as unknown as T;
      }
      return [] as unknown as T;
    };

    const executeHandler = async (
      sql: string,
      params: unknown[] = [],
    ): Promise<ResultSetHeader> => {
      if (sql.includes('INSERT INTO projects')) {
        const [
          id,
          owner_id,
          name,
          description,
          original_filename,
          original_storage_path,
          original_size_bytes,
          original_bbox_x_mm,
          original_bbox_y_mm,
          original_bbox_z_mm,
        ] = params as [
          string,
          string,
          string,
          string | null,
          string,
          string,
          number,
          number | null,
          number | null,
          number | null,
        ];
        projectsStore.push({
          id,
          owner_id,
          name,
          description,
          original_filename,
          original_storage_path,
          original_size_bytes,
          original_bbox_x_mm,
          original_bbox_y_mm,
          original_bbox_z_mm,
          current_version_id: null,
          version_count: 0,
          created_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-01-01T00:00:00.000Z',
        });
        return { affectedRows: 1 } as ResultSetHeader;
      }
      if (sql.includes('UPDATE projects SET version_count = ?')) {
        const [versionCount, projectId, ownerId] = params as [number, string, string];
        const target = projectsStore.find((p) => p.id === projectId && p.owner_id === ownerId);
        if (!target) return { affectedRows: 0 } as ResultSetHeader;
        target.version_count = versionCount;
        return { affectedRows: 1 } as ResultSetHeader;
      }
      if (sql.includes('UPDATE projects SET current_version_id = ?')) {
        const [versionId, projectId, ownerId] = params as [string, string, string];
        const target = projectsStore.find((p) => p.id === projectId && p.owner_id === ownerId);
        if (!target) return { affectedRows: 0 } as ResultSetHeader;
        target.current_version_id = versionId;
        return { affectedRows: 1 } as ResultSetHeader;
      }
      if (sql.includes('DELETE FROM projects WHERE id = ? AND owner_id = ?')) {
        const [projectId, ownerId] = params as [string, string];
        const before = projectsStore.length;
        projectsStore = projectsStore.filter(
          (p) => !(p.id === projectId && p.owner_id === ownerId),
        );
        return { affectedRows: before - projectsStore.length } as ResultSetHeader;
      }
      if (sql.includes('INSERT INTO project_versions')) {
        const [
          id,
          project_id,
          owner_id,
          version_number,
          label,
          storage_path,
          size_bytes,
          scale_mode,
          scale_x,
          scale_y,
          scale_z,
          target_x_mm,
          target_y_mm,
          target_z_mm,
          brep_valid,
          checksum_sha256,
        ] = params as [
          string,
          string,
          string,
          number,
          string | null,
          string,
          number,
          'uniform' | 'non_uniform',
          number,
          number,
          number,
          number,
          number,
          number,
          boolean,
          string | null,
        ];
        versionsStore.push({
          id,
          project_id,
          owner_id,
          version_number,
          label,
          storage_path,
          size_bytes,
          scale_mode,
          scale_x,
          scale_y,
          scale_z,
          target_x_mm,
          target_y_mm,
          target_z_mm,
          brep_valid,
          checksum_sha256,
          created_at: '2026-01-01T00:00:00.000Z',
        });
        return { affectedRows: 1 } as ResultSetHeader;
      }
      return { affectedRows: 0 } as ResultSetHeader;
    };

    const mockConn = {
      query: async (sql: string, params: unknown[] = []) => [await queryHandler(sql, params), []],
      execute: async (sql: string, params: unknown[] = []) => [
        await executeHandler(sql, params),
        [],
      ],
    } as unknown as PoolConnection;

    return {
      query: queryHandler,
      execute: executeHandler,
      withTransaction: async <T>(fn: (conn: PoolConnection) => Promise<T>): Promise<T> =>
        fn(mockConn),
      ping: pingMock,
      ensureMysqlSchema: async () => undefined,
      close: async () => undefined,
    };
  }

  it('serves /health and /health/ready (200 and 503) without auth', async () => {
    const env = createTestEnv(tempDir);
    const app = await buildApp({
      env,
      mysqlService: buildMockedMysqlService(),
      storageService: createStorageService(env),
    });

    const health = await app.inject({ method: 'GET', url: '/health' });
    expect(health.statusCode).toBe(200);
    expect(health.json().status).toBe('ok');

    const ready = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(ready.statusCode).toBe(200);
    expect(ready.json().status).toBe('ready');
    expect(ready.json().database).toBe('mysql');

    pingMock.mockRejectedValueOnce(new Error('MySQL down'));
    const notReady = await app.inject({ method: 'GET', url: '/health/ready' });
    expect(notReady.statusCode).toBe(503);
    expect(notReady.json().status).toBe('not_ready');

    await app.close();
  });

  it('creates a project, uploads via signed URL, and downloads via signed URL', async () => {
    const env = createTestEnv(tempDir);
    const app = await buildApp({
      env,
      mysqlService: buildMockedMysqlService(),
      storageService: createStorageService(env),
    });

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        name: 'Flange Adapter',
        originalFilename: 'flange_adapter.step',
        originalSizeBytes: 32,
        bbox: { xMm: 50, yMm: 50, zMm: 20 },
      },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.project.original_filename).toBe('flange_adapter.step');
    expect(body.upload.signedUrl).toContain('/api/v1/storage/upload?token=');

    const stepPayload = 'ISO-10303-21;\nHEADER;\nENDSEC;\n';
    const uploadRes = await app.inject({
      method: 'PUT',
      url: body.upload.signedUrl,
      headers: { 'content-type': 'application/step' },
      payload: stepPayload,
    });
    expect(uploadRes.statusCode).toBe(200);
    expect(uploadRes.json().ok).toBe(true);

    const dlUrlRes = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${body.project.id}/original-download-url`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(dlUrlRes.statusCode).toBe(200);

    const dlRes = await app.inject({
      method: 'GET',
      url: dlUrlRes.json().downloadUrl,
    });
    expect(dlRes.statusCode).toBe(200);
    expect(dlRes.headers['content-disposition']).toBe('attachment; filename="flange_adapter.step"');
    expect(dlRes.headers['cache-control']).toBe('private, no-store');
    expect(dlRes.body).toBe(stepPayload);

    await app.close();
  });

  it('allocates, uploads, and confirms a valid B-Rep version, rejects invalid STEP, and deletes storage-first', async () => {
    const env = createTestEnv(tempDir);
    const storageService = createStorageService(env);
    const removeSpy = vi.spyOn(storageService, 'removeStorageObjects');

    const app = await buildApp({
      env,
      mysqlService: buildMockedMysqlService(),
      storageService,
    });

    // 1. Allocate version
    const allocRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${PROJECT_ID}/versions/allocate`,
      headers: { authorization: `Bearer ${token}` },
      payload: { filename: 'housing_2x.step' },
    });
    expect(allocRes.statusCode).toBe(201);
    const { versionNumber, storagePath, upload } = allocRes.json();
    expect(versionNumber).toBe(1);

    // 2. Reject brepValid: false
    const invalidBrepRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${PROJECT_ID}/versions/confirm`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        versionNumber,
        storagePath,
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
    expect(invalidBrepRes.json().error.code).toBe('VALIDATION_ERROR');

    // 3. Upload invalid STEP content -> upload itself rejects with 422 INVALID_STEP_FILE
    const invalidUploadRes = await app.inject({
      method: 'PUT',
      url: upload.signedUrl,
      headers: { 'content-type': 'application/step' },
      payload: 'solid not_a_step_file\nendsolid',
    });
    expect(invalidUploadRes.statusCode).toBe(422);
    expect(invalidUploadRes.json().error.code).toBe('INVALID_STEP_FILE');

    // Confirm without a valid uploaded file -> 404
    const missingFileConfirmRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${PROJECT_ID}/versions/confirm`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        versionNumber,
        storagePath,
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
    expect(missingFileConfirmRes.statusCode).toBe(404);

    // 4. Upload valid STEP content and confirm
    const validStepPayload = 'ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n';
    const validUploadRes = await app.inject({
      method: 'PUT',
      url: upload.signedUrl,
      headers: { 'content-type': 'application/step' },
      payload: validStepPayload,
    });
    expect(validUploadRes.statusCode).toBe(200);

    // Replaying the same signed upload URL on a versions/ path must be rejected with 409 CONFLICT
    const replayUploadRes = await app.inject({
      method: 'PUT',
      url: upload.signedUrl,
      headers: { 'content-type': 'application/step' },
      payload: validStepPayload,
    });
    expect(replayUploadRes.statusCode).toBe(409);
    expect(replayUploadRes.json().error.code).toBe('CONFLICT');

    // Confirm with mismatched checksumSha256 -> 422 CHECKSUM_MISMATCH
    const badChecksumRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${PROJECT_ID}/versions/confirm`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        versionNumber,
        storagePath,
        sizeBytes: 9999,
        scaleMode: 'uniform',
        scaleX: 2,
        scaleY: 2,
        scaleZ: 2,
        targetXMm: 200,
        targetYMm: 160,
        targetZMm: 100,
        brepValid: true,
        checksumSha256: '0'.repeat(64),
      },
    });
    expect(badChecksumRes.statusCode).toBe(422);
    expect(badChecksumRes.json().error.code).toBe('CHECKSUM_MISMATCH');

    const confirmRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${PROJECT_ID}/versions/confirm`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        versionNumber,
        storagePath,
        sizeBytes: 9999, // server uses authoritative size on disk
        label: '2x Scale',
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
    const confirmedVersionId = confirmRes.json().version.id as string;
    expect(confirmedVersionId).toBeTypeOf('string');
    expect(confirmRes.json().version.size_bytes).toBeGreaterThan(0);
    expect(confirmRes.json().version.size_bytes).not.toBe(9999);
    expect(confirmRes.json().version.checksum_sha256).toMatch(/^[0-9a-f]{64}$/);

    // 5. Get version download URL
    const dlRes = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${PROJECT_ID}/versions/${confirmedVersionId}/download-url`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(dlRes.statusCode).toBe(200);
    expect(dlRes.json().downloadUrl).toContain('/api/v1/storage/download?token=');

    // 6. Delete project (verifies storage-first delete includes original + version)
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/projects/${PROJECT_ID}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(delRes.statusCode).toBe(204);
    expect(removeSpy).toHaveBeenCalledTimes(1);
    const removedPaths = removeSpy.mock.calls[0]?.[0] as string[];
    expect(removedPaths).toContain(`${USER_ID}/${PROJECT_ID}/original/housing.step`);
    expect(removedPaths).toContain(storagePath);

    await app.close();
  });

  it('returns 501 SERVER_CAD_UNAVAILABLE from POST /api/v1/cad/validate for valid user path and 400 for invalid path', async () => {
    const env = createTestEnv(tempDir);
    const app = await buildApp({
      env,
      mysqlService: buildMockedMysqlService(),
      storageService: createStorageService(env),
    });

    const otherUserRes = await app.inject({
      method: 'POST',
      url: '/api/v1/cad/validate',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        storagePath: `99999999-9999-4999-8999-999999999999/${PROJECT_ID}/original/housing.step`,
      },
    });
    expect(otherUserRes.statusCode).toBe(400);
    expect(otherUserRes.json().error.code).toBe('VALIDATION_ERROR');

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/cad/validate',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        storagePath: `${USER_ID}/${PROJECT_ID}/original/housing.step`,
      },
    });

    expect(res.statusCode).toBe(501);
    expect(res.json().error.code).toBe('SERVER_CAD_UNAVAILABLE');

    await app.close();
  });

  it('rejects confirmVersion when storagePath prefix or allocated versionNumber mismatches, or sizeBytes is null', async () => {
    const env = createTestEnv(tempDir);
    const storageService: StorageService = {
      ...createStorageService(env),
      verifyStepObjectHeader: vi.fn(async () => ({ validHeader: true, sizeBytes: null })),
    };

    const app = await buildApp({
      env,
      mysqlService: buildMockedMysqlService(),
      storageService,
    });

    // Allocate v1 so version_count = 1
    const allocRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${PROJECT_ID}/versions/allocate`,
      headers: { authorization: `Bearer ${token}` },
      payload: { filename: 'housing_v1.step' },
    });
    expect(allocRes.statusCode).toBe(201);
    const { storagePath } = allocRes.json();

    // 1. Mismatched storagePath version prefix (v2_ vs versionNumber: 1)
    const prefixMismatchRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${PROJECT_ID}/versions/confirm`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        versionNumber: 1,
        storagePath: `${USER_ID}/${PROJECT_ID}/versions/v2_housing.step`,
        sizeBytes: 4096,
        scaleMode: 'uniform',
        scaleX: 1,
        scaleY: 1,
        scaleZ: 1,
        targetXMm: 100,
        targetYMm: 80,
        targetZMm: 50,
        brepValid: true,
      },
    });
    expect(prefixMismatchRes.statusCode).toBe(400);
    expect(prefixMismatchRes.json().error.code).toBe('VALIDATION_ERROR');

    // 2. Unallocated versionNumber (versionNumber: 2 > version_count: 1)
    const unallocatedRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${PROJECT_ID}/versions/confirm`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        versionNumber: 2,
        storagePath: `${USER_ID}/${PROJECT_ID}/versions/v2_housing.step`,
        sizeBytes: 4096,
        scaleMode: 'uniform',
        scaleX: 1,
        scaleY: 1,
        scaleZ: 1,
        targetXMm: 100,
        targetYMm: 80,
        targetZMm: 50,
        brepValid: true,
      },
    });
    expect(unallocatedRes.statusCode).toBe(400);
    expect(unallocatedRes.json().error.code).toBe('VALIDATION_ERROR');

    // 3. Missing authoritative sizeBytes from storage (no fallback to client sizeBytes)
    const missingSizeRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${PROJECT_ID}/versions/confirm`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        versionNumber: 1,
        storagePath,
        sizeBytes: 4096,
        scaleMode: 'uniform',
        scaleX: 1,
        scaleY: 1,
        scaleZ: 1,
        targetXMm: 100,
        targetYMm: 80,
        targetZMm: 50,
        brepValid: true,
      },
    });
    expect(missingSizeRes.statusCode).toBe(502);
    expect(missingSizeRes.json().error.code).toBe('STORAGE_ERROR');

    await app.close();
  });

  it('omits error.details for 5xx / STORAGE_ERROR in production mode', async () => {
    const prodEnv = createTestEnv(tempDir, 'production');
    const storageService: StorageService = {
      ...createStorageService(prodEnv),
      verifyStepObjectHeader: async () => ({ validHeader: true, sizeBytes: null }),
    };

    const app = await buildApp({
      env: prodEnv,
      mysqlService: buildMockedMysqlService(),
      storageService,
    });

    const allocRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${PROJECT_ID}/versions/allocate`,
      headers: { authorization: `Bearer ${token}` },
      payload: { filename: 'housing_v1.step' },
    });
    const { storagePath } = allocRes.json();

    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${PROJECT_ID}/versions/confirm`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        versionNumber: 1,
        storagePath,
        sizeBytes: 4096,
        scaleMode: 'uniform',
        scaleX: 1,
        scaleY: 1,
        scaleZ: 1,
        targetXMm: 100,
        targetYMm: 80,
        targetZMm: 50,
        brepValid: true,
      },
    });
    expect(res.statusCode).toBe(502);
    expect(res.json().error.code).toBe('STORAGE_ERROR');
    expect(res.json().error.details).toBeUndefined();

    await app.close();
  });

  it('rejects unauthenticated or invalid-token PUT /api/v1/storage/upload with 401 before body parsing', async () => {
    const env = createTestEnv(tempDir);
    const app = await buildApp({
      env,
      mysqlService: buildMockedMysqlService(),
      storageService: createStorageService(env),
    });

    // Missing token, even with unsupported content-type and payload, must fail in onRequest with 401
    const missingTokenRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/storage/upload',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ junk: true }),
    });
    expect(missingTokenRes.statusCode).toBe(401);
    expect(missingTokenRes.json().error.code).toBe('UNAUTHORIZED');

    // Invalid token must fail in onRequest with 401
    const badTokenRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/storage/upload?token=invalid.token',
      headers: { 'content-type': 'application/step' },
      payload: 'ISO-10303-21;\nHEADER;\nENDSEC;\n',
    });
    expect(badTokenRes.statusCode).toBe(401);
    expect(badTokenRes.json().error.code).toBe('UNAUTHORIZED');

    await app.close();
  });
});
