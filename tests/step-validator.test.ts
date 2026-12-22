import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createStorageService } from '../src/services/storage.service.js';
import {
  buildCadStoragePath,
  hasValidStepHeader,
  isValidCadStoragePath,
  isValidStepFilename,
  sanitizeStepFilename,
} from '../src/utils/step-validator.js';

describe('step-validator & local storage service', () => {
  describe('hasValidStepHeader', () => {
    it('accepts a valid ISO-10303-21; header from string and Buffer', () => {
      const valid = 'ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((\'test\'),\'2;1\');\nENDSEC;\n';
      expect(hasValidStepHeader(valid)).toBe(true);
      expect(hasValidStepHeader(Buffer.from(valid, 'utf-8'))).toBe(true);
    });

    it('accepts leading UTF-8 BOM and whitespace before ISO-10303-21;', () => {
      const withBom = '\uFEFF  \n\tISO-10303-21;\nHEADER;';
      expect(hasValidStepHeader(withBom)).toBe(true);
      expect(hasValidStepHeader(Buffer.from(withBom, 'utf-8'))).toBe(true);
    });

    it('rejects STL, empty, or arbitrary binary/text headers', () => {
      expect(hasValidStepHeader('')).toBe(false);
      expect(hasValidStepHeader('solid my_mesh\nfacet normal 0 0 1')).toBe(false);
      expect(hasValidStepHeader('iso-10303-21;')).toBe(false);
      expect(hasValidStepHeader(Uint8Array.from([0x00, 0x01, 0x02, 0x03]))).toBe(false);
    });
  });

  describe('sanitizeStepFilename', () => {
    it('strips directory traversal and replaces unsafe characters', () => {
      expect(sanitizeStepFilename('../../etc/my bracket (v1).step')).toBe('my_bracket__v1_.step');
      expect(sanitizeStepFilename('C:\\fakepath\\gear.stp')).toBe('gear.stp');
    });

    it('appends .step if missing a valid STEP extension', () => {
      expect(sanitizeStepFilename('housing')).toBe('housing.step');
    });

    it('falls back to model.step for empty or dot-only names', () => {
      expect(sanitizeStepFilename('...')).toBe('model.step');
      expect(sanitizeStepFilename('   ')).toBe('model.step');
    });
  });

  describe('isValidStepFilename & isValidCadStoragePath', () => {
    const uid = '11111111-1111-4111-8111-111111111111';
    const projectId = '22222222-2222-4222-8222-222222222222';

    it('validates safe filenames and canonical storage paths', () => {
      expect(isValidStepFilename('part_01.step')).toBe(true);
      expect(isValidStepFilename('part_01.STP')).toBe(true);
      expect(isValidStepFilename('../part.step')).toBe(false);
      expect(isValidStepFilename('part.stl')).toBe(false);

      const storagePath = buildCadStoragePath(uid, projectId, 'original', 'part 01.step');
      expect(storagePath).toBe(`${uid}/${projectId}/original/part_01.step`);
      expect(isValidCadStoragePath(storagePath, uid, projectId, 'original')).toBe(true);
      expect(isValidCadStoragePath(storagePath, uid, projectId, 'versions')).toBe(false);
    });
  });

  describe('createStorageService', () => {
    let tempDir: string;

    beforeEach(async () => {
      tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'desqoo-storage-test-'));
    });

    afterEach(async () => {
      await fs.rm(tempDir, { recursive: true, force: true });
    });

    it('writes, verifies STEP header/size, signs tokens, and prevents path traversal', async () => {
      const storage = createStorageService({
        JWT_SECRET: 'test-super-secret-jwt-key-32-chars-min',
        STORAGE_DIR: tempDir,
        MAX_CAD_FILE_BYTES: 1024 * 1024,
        SIGNED_URL_TTL_SECONDS: 300,
      });

      const relPath =
        '11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222/original/part.step';

      const upload = await storage.createSignedUploadUrl(relPath);
      expect(upload.signedUrl).toContain('/api/v1/storage/upload?token=');
      const verifiedUpload = storage.verifySignedToken(upload.token, 'upload');
      expect(verifiedUpload.storagePath).toBe(relPath);

      const content = Buffer.from('ISO-10303-21;\nHEADER;\nENDSEC;\n', 'utf-8');
      await storage.writeUploadedFile(relPath, content);

      const check = await storage.verifyStepObjectHeader(relPath);
      expect(check.validHeader).toBe(true);
      expect(check.sizeBytes).toBe(content.byteLength);

      await expect(storage.writeUploadedFile('../escape.step', content)).rejects.toThrow();
      await expect(storage.createSignedUploadUrl('/abs/path.step')).rejects.toThrow();
    });
  });
});
