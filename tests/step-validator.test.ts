import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSupabaseService } from '../src/services/supabase.service.js';
import type { Database } from '../src/types/database.js';
import {
  buildCadStoragePath,
  hasValidStepHeader,
  isValidCadStoragePath,
  isValidStepFilename,
  sanitizeStepFilename,
} from '../src/utils/step-validator.js';

describe('step-validator & supabase storage verification', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('hasValidStepHeader', () => {
    it('accepts a valid ISO-10303-21; header from string and Buffer', () => {
      const valid = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('test'),'2;1');\nENDSEC;\n";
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

  describe('supabaseService.verifyStepObjectHeader', () => {
    it('streams at most 512 bytes and parses authoritative size from content-range (206)', async () => {
      const supabaseService = createSupabaseService({
        SUPABASE_URL: 'https://example.supabase.co',
        SUPABASE_ANON_KEY: 'test-anon-key',
        SUPABASE_STORAGE_BUCKET: 'cad-files',
        SIGNED_URL_TTL_SECONDS: 300,
      });

      const mockClient = {
        storage: {
          from: () => ({
            createSignedUrl: vi.fn(async () => ({
              data: { signedUrl: 'https://example.supabase.co/storage/v1/object/sign/cad-files/test.step?token=abc' },
              error: null,
            })),
          }),
        },
      } as unknown as SupabaseClient<Database>;

      const stepHeader = new TextEncoder().encode('ISO-10303-21;\nHEADER;\nENDSEC;\n');
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(stepHeader);
          controller.close();
        },
      });

      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          new Response(stream, {
            status: 206,
            headers: {
              'content-range': 'bytes 0-511/4096',
            },
          }),
        ),
      );

      const result = await supabaseService.verifyStepObjectHeader(
        mockClient,
        '11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222/versions/v1_part.step',
      );

      expect(result.validHeader).toBe(true);
      expect(result.sizeBytes).toBe(4096);
    });

    it('falls back to content-length on 200 response and rejects invalid headers', async () => {
      const supabaseService = createSupabaseService({
        SUPABASE_URL: 'https://example.supabase.co',
        SUPABASE_ANON_KEY: 'test-anon-key',
        SUPABASE_STORAGE_BUCKET: 'cad-files',
        SIGNED_URL_TTL_SECONDS: 300,
      });

      const mockClient = {
        storage: {
          from: () => ({
            createSignedUrl: vi.fn(async () => ({
              data: { signedUrl: 'https://example.supabase.co/storage/v1/object/sign/cad-files/bad.step?token=abc' },
              error: null,
            })),
          }),
        },
      } as unknown as SupabaseClient<Database>;

      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          new Response('solid not_a_step_file', {
            status: 200,
            headers: {
              'content-length': '21',
            },
          }),
        ),
      );

      const result = await supabaseService.verifyStepObjectHeader(
        mockClient,
        '11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222/versions/v1_bad.step',
      );

      expect(result.validHeader).toBe(false);
      expect(result.sizeBytes).toBe(21);
    });
  });
});
