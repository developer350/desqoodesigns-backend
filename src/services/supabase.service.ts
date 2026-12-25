import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database.js';
import type { Env } from '../utils/env.js';
import { AppError } from '../utils/errors.js';
import { hasValidStepHeader } from '../utils/step-validator.js';

export interface SignedUploadResult {
  signedUrl: string;
  token: string;
  path: string;
}

export interface SignedDownloadResult {
  signedUrl: string;
}

export interface StepObjectVerification {
  validHeader: boolean;
  sizeBytes: number | null;
}

export type SupabaseEnv = Pick<
  Env,
  'SUPABASE_URL' | 'SUPABASE_ANON_KEY' | 'SUPABASE_STORAGE_BUCKET' | 'SIGNED_URL_TTL_SECONDS'
>;

function parseAuthoritativeSize(response: Response): number | null {
  if (response.status === 206) {
    const contentRange = response.headers.get('content-range');
    if (contentRange) {
      const match = /\/(\d+)$/.exec(contentRange.trim());
      if (match?.[1]) {
        const parsed = Number.parseInt(match[1], 10);
        return Number.isFinite(parsed) ? parsed : null;
      }
    }
    return null;
  }

  if (response.status === 200) {
    const contentLength = response.headers.get('content-length');
    if (contentLength && /^\d+$/.test(contentLength.trim())) {
      const parsed = Number.parseInt(contentLength.trim(), 10);
      return Number.isFinite(parsed) ? parsed : null;
    }
  }

  return null;
}

async function readUpTo512Bytes(response: Response): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) {
    const buffer = await response.arrayBuffer();
    return new Uint8Array(buffer).subarray(0, 512);
  }

  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (total < 512) {
      const { done, value } = await reader.read();
      if (done || !value) {
        break;
      }
      const remaining = 512 - total;
      const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      chunks.push(slice);
      total += slice.byteLength;
      if (total >= 512) {
        await reader.cancel();
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

export function createSupabaseService(env: SupabaseEnv) {
  const bucket = env.SUPABASE_STORAGE_BUCKET;

  return {
    createUserClient(accessToken: string): SupabaseClient<Database> {
      return createClient<Database>(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false,
        },
        global: {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      });
    },

    async checkHealth(): Promise<void> {
      let response: Response;
      try {
        response = await fetch(`${env.SUPABASE_URL}/auth/v1/health`, {
          method: 'GET',
          headers: {
            apikey: env.SUPABASE_ANON_KEY,
          },
          signal: AbortSignal.timeout(5000),
        });
      } catch {
        throw new AppError('DATABASE_ERROR', 503, 'Supabase health check request failed');
      }

      if (!response.ok) {
        throw new AppError(
          'DATABASE_ERROR',
          503,
          `Supabase health check returned status ${response.status}`,
        );
      }
    },

    async createSignedUploadUrl(
      client: SupabaseClient<Database>,
      storagePath: string,
    ): Promise<SignedUploadResult> {
      const { data, error } = await client.storage
        .from(bucket)
        .createSignedUploadUrl(storagePath);

      if (error || !data) {
        throw new AppError('STORAGE_ERROR', 502, 'Failed to create signed upload URL');
      }

      return {
        signedUrl: data.signedUrl,
        token: data.token,
        path: data.path,
      };
    },

    async createSignedDownloadUrl(
      client: SupabaseClient<Database>,
      storagePath: string,
      downloadFilename?: string,
    ): Promise<SignedDownloadResult> {
      const { data, error } = await client.storage
        .from(bucket)
        .createSignedUrl(storagePath, env.SIGNED_URL_TTL_SECONDS, {
          ...(downloadFilename ? { download: downloadFilename } : {}),
        });

      if (error || !data?.signedUrl) {
        throw new AppError('STORAGE_ERROR', 502, 'Failed to create signed download URL');
      }

      return {
        signedUrl: data.signedUrl,
      };
    },

    async verifyStepObjectHeader(
      client: SupabaseClient<Database>,
      storagePath: string,
    ): Promise<StepObjectVerification> {
      const { data, error } = await client.storage
        .from(bucket)
        .createSignedUrl(storagePath, 60);

      if (error || !data?.signedUrl) {
        throw new AppError('STORAGE_ERROR', 502, 'Failed to sign CAD object for verification');
      }

      let response: Response;
      try {
        response = await fetch(data.signedUrl, {
          method: 'GET',
          headers: {
            Range: 'bytes=0-511',
          },
          signal: AbortSignal.timeout(5000),
        });
      } catch {
        throw new AppError('STORAGE_ERROR', 502, 'Failed to fetch CAD object header from storage');
      }

      if (response.status === 404) {
        throw new AppError('NOT_FOUND', 404, 'Uploaded STEP file not found in storage');
      }

      if (response.status !== 200 && response.status !== 206) {
        throw new AppError(
          'STORAGE_ERROR',
          502,
          `Unexpected storage response status ${response.status}`,
        );
      }

      const sizeBytes = parseAuthoritativeSize(response);
      const headerBytes = await readUpTo512Bytes(response);
      const validHeader = hasValidStepHeader(headerBytes);

      return {
        validHeader,
        sizeBytes,
      };
    },

    async removeStorageObjects(
      client: SupabaseClient<Database>,
      storagePaths: string[],
    ): Promise<void> {
      if (storagePaths.length === 0) {
        return;
      }

      const { error } = await client.storage.from(bucket).remove(storagePaths);
      if (error) {
        throw new AppError('STORAGE_ERROR', 502, 'Failed to remove CAD objects from storage');
      }
    },
  };
}

export type SupabaseService = ReturnType<typeof createSupabaseService>;
