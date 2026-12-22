import { describe, expect, it } from 'vitest';
import { createProjectSchema, updateProjectSchema } from '../src/schemas/project.schema.js';
import { allocateVersionSchema, confirmVersionSchema } from '../src/schemas/version.schema.js';
import { loadEnv } from '../src/utils/env.js';
import { createLoggerConfig } from '../src/utils/logger.js';
import { MAX_CAD_FILE_BYTES } from '../src/utils/step-validator.js';

const VALID_PATH =
  '11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222/versions/v1_part.step';

describe('Zod schemas', () => {
  describe('createProjectSchema', () => {
    it('accepts a valid project creation payload', () => {
      const parsed = createProjectSchema.safeParse({
        name: 'Motor Mount',
        description: 'Aluminum bracket',
        originalFilename: 'mount.step',
        originalSizeBytes: 2048,
        bbox: { xMm: 120, yMm: 80, zMm: 45 },
      });
      expect(parsed.success).toBe(true);
    });

    it('rejects non-STEP extensions and oversized files', () => {
      const badExt = createProjectSchema.safeParse({
        name: 'Mesh',
        originalFilename: 'mesh.stl',
        originalSizeBytes: 1024,
      });
      expect(badExt.success).toBe(false);

      const tooBig = createProjectSchema.safeParse({
        name: 'Huge Assembly',
        originalFilename: 'huge.step',
        originalSizeBytes: MAX_CAD_FILE_BYTES + 1,
      });
      expect(tooBig.success).toBe(false);

      const traversal = createProjectSchema.safeParse({
        name: 'Traversal',
        originalFilename: '../mount.step',
        originalSizeBytes: 1024,
      });
      expect(traversal.success).toBe(false);

      const spaces = createProjectSchema.safeParse({
        name: 'Spaces',
        originalFilename: 'flange adapter.step',
        originalSizeBytes: 1024,
      });
      expect(spaces.success).toBe(false);
    });
  });

  describe('updateProjectSchema', () => {
    it('requires at least one updatable field', () => {
      expect(updateProjectSchema.safeParse({}).success).toBe(false);
      expect(updateProjectSchema.safeParse({ name: 'Renamed' }).success).toBe(true);
    });
  });

  describe('allocateVersionSchema', () => {
    it('allows empty body or valid .step/.stp filename', () => {
      expect(allocateVersionSchema.safeParse({}).success).toBe(true);
      expect(allocateVersionSchema.safeParse({ filename: 'scaled.stp' }).success).toBe(true);
      expect(allocateVersionSchema.safeParse({ filename: 'scaled.obj' }).success).toBe(false);
    });
  });

  describe('confirmVersionSchema', () => {
    const validBase = {
      versionNumber: 1,
      storagePath: VALID_PATH,
      sizeBytes: 4096,
      label: '2x Uniform',
      scaleMode: 'uniform' as const,
      scaleX: 2,
      scaleY: 2,
      scaleZ: 2,
      targetXMm: 200,
      targetYMm: 100,
      targetZMm: 50,
      brepValid: true as const,
    };

    it('accepts valid uniform and non-uniform payloads when brepValid is true', () => {
      expect(confirmVersionSchema.safeParse(validBase).success).toBe(true);
      expect(
        confirmVersionSchema.safeParse({
          ...validBase,
          scaleMode: 'non_uniform',
          scaleX: 1.5,
          scaleY: 2.0,
          scaleZ: 0.75,
        }).success,
      ).toBe(true);
    });

    it('rejects brepValid: false (B-Rep validity gating)', () => {
      const result = confirmVersionSchema.safeParse({
        ...validBase,
        brepValid: false,
      });
      expect(result.success).toBe(false);
    });

    it('rejects uniform scaleMode when axis scale factors differ', () => {
      const result = confirmVersionSchema.safeParse({
        ...validBase,
        scaleMode: 'uniform',
        scaleX: 2,
        scaleY: 1.5,
        scaleZ: 2,
      });
      expect(result.success).toBe(false);
    });

    it('rejects non-positive scale or target dimensions', () => {
      const result = confirmVersionSchema.safeParse({
        ...validBase,
        scaleX: 0,
        targetZMm: -10,
      });
      expect(result.success).toBe(false);
    });
  });

  describe('env parsing', () => {
    const baseEnv = {
      NODE_ENV: 'test',
      DB_CONNECTION: 'mysql',
      DB_HOST: '127.0.0.1',
      DB_PORT: '3306',
      DB_DATABASE: 'desqoo_cad_studio_lite',
      DB_USERNAME: 'root',
      DB_PASSWORD: '',
      JWT_SECRET: 'test-super-secret-jwt-key-32-chars-min',
    };

    it('defaults TRUST_PROXY to false and supports boolean or hop count', () => {
      expect(loadEnv(baseEnv).TRUST_PROXY).toBe(false);
      expect(loadEnv({ ...baseEnv, TRUST_PROXY: 'true' }).TRUST_PROXY).toBe(true);
      expect(loadEnv({ ...baseEnv, TRUST_PROXY: '2' }).TRUST_PROXY).toBe(2);
      expect(() => loadEnv({ ...baseEnv, TRUST_PROXY: 'invalid' })).toThrow();
    });

    it('rejects default dev JWT_SECRET in production mode', () => {
      expect(() =>
        loadEnv({
          NODE_ENV: 'production',
        }),
      ).toThrow();
    });

    it('rejects JWT_SECRET shorter than 32 chars and insecure production defaults', () => {
      expect(() =>
        loadEnv({
          ...baseEnv,
          JWT_SECRET: 'too-short-secret-under-32',
        }),
      ).toThrow();

      expect(() =>
        loadEnv({
          ...baseEnv,
          NODE_ENV: 'production',
          CORS_ORIGIN: '*',
          DB_USERNAME: 'desqoo_app',
          DB_PASSWORD: 'strong-password',
        }),
      ).toThrow();

      expect(() =>
        loadEnv({
          ...baseEnv,
          NODE_ENV: 'production',
          CORS_ORIGIN: 'https://cad.desqoo.dev',
          DB_USERNAME: 'root',
          DB_PASSWORD: 'strong-password',
        }),
      ).toThrow();

      expect(() =>
        loadEnv({
          ...baseEnv,
          NODE_ENV: 'production',
          CORS_ORIGIN: 'https://cad.desqoo.dev',
          DB_USERNAME: 'desqoo_app',
          DB_PASSWORD: '',
        }),
      ).toThrow();
    });
  });

  describe('logger config', () => {
    it('redacts JWT_SECRET and DB_PASSWORD and strips token query params from req.url', () => {
      const config = createLoggerConfig({ LOG_LEVEL: 'info', NODE_ENV: 'production' });
      expect(config).toBeTypeOf('object');
      if (typeof config === 'object' && config !== null) {
        const redact = config.redact as { paths: string[] };
        expect(redact.paths).toContain('*.JWT_SECRET');
        expect(redact.paths).toContain('*.DB_PASSWORD');
        expect(redact.paths).not.toContain('*.SUPABASE_JWT_SECRET');

        const reqSerializer = (config.serializers as { req: (r: unknown) => { url: string } }).req;
        const serialized = reqSerializer({
          method: 'PUT',
          url: '/api/v1/storage/upload?token=secret.jwt.here&foo=bar',
          host: 'localhost:3001',
          ip: '127.0.0.1',
        });
        expect(serialized.url).toBe('/api/v1/storage/upload?token=[REDACTED]&foo=bar');
      }
    });
  });
});
