import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createReadStream, type ReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Env } from '../utils/env.js';
import { AppError, notFoundError, unauthorizedError } from '../utils/errors.js';
import { hasValidStepHeader, sanitizeStepFilename } from '../utils/step-validator.js';

export type StorageAction = 'upload' | 'download';

export interface SignedStorageTokenPayload {
  action: StorageAction;
  storagePath: string;
  filename?: string;
  exp: number;
}

export interface SignedUploadResult {
  signedUrl: string;
  token: string;
  path: string;
}

export interface StepObjectVerification {
  validHeader: boolean;
  sizeBytes: number | null;
}

export interface DownloadStreamResult {
  stream: ReadStream;
  sizeBytes: number;
  filename: string;
}

export interface WriteUploadOptions {
  allowOverwrite?: boolean;
}

export interface StorageService {
  createSignedUploadUrl(storagePath: string): Promise<SignedUploadResult>;
  createSignedDownloadUrl(
    storagePath: string,
    expiresInSeconds?: number,
    downloadFilename?: string,
  ): Promise<string>;
  verifySignedToken(token: string, expectedAction: StorageAction): SignedStorageTokenPayload;
  writeUploadedFile(
    storagePath: string,
    data: Buffer,
    options?: WriteUploadOptions,
  ): Promise<void>;
  openDownloadStream(storagePath: string, downloadFilename?: string): Promise<DownloadStreamResult>;
  verifyStepObjectHeader(storagePath: string): Promise<StepObjectVerification>;
  computeFileSha256(storagePath: string): Promise<string>;
  removeStorageObjects(storagePaths: string[]): Promise<void>;
}

export type StorageEnv = Pick<
  Env,
  'JWT_SECRET' | 'STORAGE_DIR' | 'MAX_CAD_FILE_BYTES' | 'SIGNED_URL_TTL_SECONDS'
>;

export function createStorageService(env: StorageEnv): StorageService {
  const storageRoot = path.resolve(env.STORAGE_DIR);

  function resolveSafeStoragePath(storagePath: string): string {
    if (
      !storagePath ||
      storagePath.includes('\0') ||
      storagePath.includes('\\') ||
      storagePath.startsWith('/')
    ) {
      throw new AppError('VALIDATION_ERROR', 400, 'Invalid storage path');
    }

    const segments = storagePath.split('/');
    if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
      throw new AppError('VALIDATION_ERROR', 400, 'Invalid storage path segments');
    }

    const resolved = path.resolve(storageRoot, storagePath);
    if (!resolved.startsWith(`${storageRoot}${path.sep}`)) {
      throw new AppError('VALIDATION_ERROR', 400, 'Storage path escapes STORAGE_DIR');
    }

    return resolved;
  }

  function signPayload(payload: SignedStorageTokenPayload): string {
    const encoded = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
    const sig = createHmac('sha256', env.JWT_SECRET).update(encoded).digest('base64url');
    return `${encoded}.${sig}`;
  }

  function verifySignedToken(
    token: string,
    expectedAction: StorageAction,
  ): SignedStorageTokenPayload {
    const parts = token.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      throw unauthorizedError('Invalid storage token format');
    }

    const [encoded, providedSig] = parts;
    const expectedSig = createHmac('sha256', env.JWT_SECRET).update(encoded).digest('base64url');

    const providedBuf = Buffer.from(providedSig, 'utf-8');
    const expectedBuf = Buffer.from(expectedSig, 'utf-8');
    if (
      providedBuf.length !== expectedBuf.length ||
      !timingSafeEqual(providedBuf, expectedBuf)
    ) {
      throw unauthorizedError('Invalid storage token signature');
    }

    let payload: SignedStorageTokenPayload;
    try {
      payload = JSON.parse(
        Buffer.from(encoded, 'base64url').toString('utf-8'),
      ) as SignedStorageTokenPayload;
    } catch {
      throw unauthorizedError('Malformed storage token payload');
    }

    if (
      !payload ||
      payload.action !== expectedAction ||
      typeof payload.storagePath !== 'string' ||
      typeof payload.exp !== 'number'
    ) {
      throw unauthorizedError('Invalid storage token claims');
    }

    if (payload.exp <= Math.floor(Date.now() / 1000)) {
      throw unauthorizedError('Storage token has expired');
    }

    // Ensure path is safe before returning
    resolveSafeStoragePath(payload.storagePath);

    return payload;
  }

  return {
    async createSignedUploadUrl(storagePath: string): Promise<SignedUploadResult> {
      resolveSafeStoragePath(storagePath);
      const exp = Math.floor(Date.now() / 1000) + env.SIGNED_URL_TTL_SECONDS;
      const token = signPayload({
        action: 'upload',
        storagePath,
        exp,
      });

      return {
        signedUrl: `/api/v1/storage/upload?token=${encodeURIComponent(token)}`,
        token,
        path: storagePath,
      };
    },

    async createSignedDownloadUrl(
      storagePath: string,
      expiresInSeconds = env.SIGNED_URL_TTL_SECONDS,
      downloadFilename?: string,
    ): Promise<string> {
      resolveSafeStoragePath(storagePath);
      const safeFilename = sanitizeStepFilename(
        downloadFilename ?? path.posix.basename(storagePath),
      );
      const exp = Math.floor(Date.now() / 1000) + expiresInSeconds;
      const token = signPayload({
        action: 'download',
        storagePath,
        filename: safeFilename,
        exp,
      });

      return `/api/v1/storage/download?token=${encodeURIComponent(token)}`;
    },

    verifySignedToken,

    async writeUploadedFile(
      storagePath: string,
      data: Buffer,
      options?: WriteUploadOptions,
    ): Promise<void> {
      if (data.byteLength <= 0) {
        throw new AppError('VALIDATION_ERROR', 400, 'Uploaded file cannot be empty');
      }
      if (data.byteLength > env.MAX_CAD_FILE_BYTES) {
        throw new AppError(
          'PAYLOAD_TOO_LARGE',
          413,
          `STEP file exceeds maximum allowed size of ${env.MAX_CAD_FILE_BYTES} bytes`,
        );
      }
      if (!hasValidStepHeader(data.subarray(0, 512))) {
        throw new AppError(
          'INVALID_STEP_FILE',
          422,
          'Uploaded file does not have a valid ISO-10303-21; STEP header',
        );
      }

      const resolved = resolveSafeStoragePath(storagePath);
      await fs.mkdir(path.dirname(resolved), { recursive: true });

      const allowOverwrite = options?.allowOverwrite ?? storagePath.split('/')[2] !== 'versions';
      try {
        await fs.writeFile(resolved, data, allowOverwrite ? undefined : { flag: 'wx' });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          throw new AppError(
            'CONFLICT',
            409,
            'Version file already exists in storage and cannot be overwritten',
          );
        }
        throw error;
      }
    },

    async openDownloadStream(
      storagePath: string,
      downloadFilename?: string,
    ): Promise<DownloadStreamResult> {
      const resolved = resolveSafeStoragePath(storagePath);
      let stat;
      try {
        stat = await fs.stat(resolved);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          throw notFoundError('CAD file not found in storage');
        }
        throw new AppError('STORAGE_ERROR', 502, 'Failed to read CAD file from storage');
      }

      if (!stat.isFile()) {
        throw notFoundError('CAD file not found in storage');
      }

      const safeFilename = sanitizeStepFilename(
        downloadFilename ?? path.posix.basename(storagePath),
      );

      return {
        stream: createReadStream(resolved),
        sizeBytes: stat.size,
        filename: safeFilename,
      };
    },

    async verifyStepObjectHeader(storagePath: string): Promise<StepObjectVerification> {
      const resolved = resolveSafeStoragePath(storagePath);
      let handle: fs.FileHandle | undefined;
      try {
        handle = await fs.open(resolved, 'r');
        const stat = await handle.stat();

        if (stat.size <= 0 || stat.size > env.MAX_CAD_FILE_BYTES) {
          throw new AppError(
            'PAYLOAD_TOO_LARGE',
            413,
            `STEP file size must be between 1 and ${env.MAX_CAD_FILE_BYTES} bytes`,
          );
        }

        const headerBuf = Buffer.alloc(Math.min(512, stat.size));
        const { bytesRead } = await handle.read(headerBuf, 0, headerBuf.length, 0);
        const validHeader = hasValidStepHeader(headerBuf.subarray(0, bytesRead));

        return {
          validHeader,
          sizeBytes: stat.size,
        };
      } catch (error) {
        if (error instanceof AppError) {
          throw error;
        }
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          throw notFoundError('Uploaded STEP file not found in storage');
        }
        throw new AppError('STORAGE_ERROR', 502, 'Failed to inspect STEP file in storage');
      } finally {
        await handle?.close().catch(() => undefined);
      }
    },

    async computeFileSha256(storagePath: string): Promise<string> {
      const resolved = resolveSafeStoragePath(storagePath);
      return new Promise((resolve, reject) => {
        const hash = createHash('sha256');
        const stream = createReadStream(resolved);
        stream.on('data', (chunk) => hash.update(chunk));
        stream.on('end', () => resolve(hash.digest('hex')));
        stream.on('error', (error) => {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            reject(notFoundError('Uploaded STEP file not found in storage'));
          } else {
            reject(new AppError('STORAGE_ERROR', 502, 'Failed to hash STEP file in storage'));
          }
        });
      });
    },

    async removeStorageObjects(storagePaths: string[]): Promise<void> {
      const uniquePaths = [...new Set(storagePaths.filter((p) => p.length > 0))];
      for (const storagePath of uniquePaths) {
        const resolved = resolveSafeStoragePath(storagePath);
        try {
          await fs.unlink(resolved);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw new AppError('STORAGE_ERROR', 502, 'Failed to delete CAD files from storage');
          }
        }
      }
    },
  };
}
