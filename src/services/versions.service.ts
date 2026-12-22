import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { RowDataPacket } from 'mysql2/promise';
import type { AllocateVersionInput, ConfirmVersionInput } from '../schemas/version.schema.js';
import type { ProjectVersionRow } from '../types/database.js';
import { AppError, notFoundError } from '../utils/errors.js';
import {
  buildCadStoragePath,
  isValidCadStoragePath,
  MAX_CAD_FILE_BYTES,
  sanitizeStepFilename,
} from '../utils/step-validator.js';
import { isMysqlDuplicateError, toIsoTimestamp, type MysqlService } from './db.service.js';
import type { SignedUploadResult, StorageService } from './storage.service.js';

export interface AllocateVersionResult {
  versionNumber: number;
  storagePath: string;
  upload: SignedUploadResult;
}

export interface VersionDownloadResult {
  downloadUrl: string;
  storagePath: string;
  filename: string;
}

function mapVersionRow(row: ProjectVersionRow): ProjectVersionRow {
  return {
    ...row,
    version_number: Number(row.version_number),
    size_bytes: Number(row.size_bytes),
    scale_x: Number(row.scale_x),
    scale_y: Number(row.scale_y),
    scale_z: Number(row.scale_z),
    target_x_mm: Number(row.target_x_mm),
    target_y_mm: Number(row.target_y_mm),
    target_z_mm: Number(row.target_z_mm),
    brep_valid: Boolean(row.brep_valid),
    created_at: toIsoTimestamp(row.created_at),
  };
}

export function createVersionsService(
  mysqlService: MysqlService,
  storageService: StorageService,
) {
  return {
    async listVersions(
      userId: string,
      projectId: string,
    ): Promise<ProjectVersionRow[]> {
      let projectRows: (RowDataPacket & { id: string })[];
      try {
        projectRows = await mysqlService.query<(RowDataPacket & { id: string })[]>(
          'SELECT id FROM projects WHERE id = ? AND owner_id = ? LIMIT 1',
          [projectId, userId],
        );
      } catch {
        throw new AppError('DATABASE_ERROR', 502, 'Failed to verify project');
      }

      if (projectRows.length === 0) {
        throw notFoundError('Project not found');
      }

      try {
        const rows = await mysqlService.query<(RowDataPacket & ProjectVersionRow)[]>(
          `SELECT * FROM project_versions
           WHERE project_id = ? AND owner_id = ?
           ORDER BY version_number DESC`,
          [projectId, userId],
        );
        return rows.map(mapVersionRow);
      } catch {
        throw new AppError('DATABASE_ERROR', 502, 'Failed to list project versions');
      }
    },

    async allocateVersion(
      userId: string,
      projectId: string,
      input: AllocateVersionInput,
    ): Promise<AllocateVersionResult> {
      const safeName = sanitizeStepFilename(input.filename ?? 'model.step');

      const { versionNumber, storagePath } = await mysqlService.withTransaction(async (conn) => {
        const [rows] = await conn.query<(RowDataPacket & { version_count: number })[]>(
          'SELECT version_count FROM projects WHERE id = ? AND owner_id = ? FOR UPDATE',
          [projectId, userId],
        );

        const project = rows[0];
        if (!project) {
          throw notFoundError('Project not found');
        }

        const nextVersion = Number(project.version_count) + 1;
        await conn.execute(
          'UPDATE projects SET version_count = ? WHERE id = ? AND owner_id = ?',
          [nextVersion, projectId, userId],
        );

        const allocatedPath = buildCadStoragePath(
          userId,
          projectId,
          'versions',
          `v${nextVersion}_${safeName}`,
        );

        return {
          versionNumber: nextVersion,
          storagePath: allocatedPath,
        };
      });

      const upload = await storageService.createSignedUploadUrl(storagePath);

      return {
        versionNumber,
        storagePath,
        upload,
      };
    },

    async confirmVersion(
      userId: string,
      projectId: string,
      input: ConfirmVersionInput,
    ): Promise<ProjectVersionRow> {
      if (!input.brepValid) {
        throw new AppError(
          'BREP_INVALID',
          422,
          'Cannot commit version: B-Rep geometry validation failed',
        );
      }

      if (!isValidCadStoragePath(input.storagePath, userId, projectId, 'versions')) {
        throw new AppError(
          'VALIDATION_ERROR',
          400,
          'Invalid storagePath for project version',
        );
      }

      const expectedPrefix = `${userId}/${projectId}/versions/v${input.versionNumber}_`;
      if (!input.storagePath.startsWith(expectedPrefix)) {
        throw new AppError(
          'VALIDATION_ERROR',
          400,
          'storagePath does not match the specified versionNumber',
        );
      }

      let projectRows: (RowDataPacket & { id: string; version_count: number })[];
      try {
        projectRows = await mysqlService.query<
          (RowDataPacket & { id: string; version_count: number })[]
        >(
          'SELECT id, version_count FROM projects WHERE id = ? AND owner_id = ? LIMIT 1',
          [projectId, userId],
        );
      } catch {
        throw new AppError('DATABASE_ERROR', 502, 'Failed to verify project');
      }

      const project = projectRows[0];
      if (!project) {
        throw notFoundError('Project not found');
      }

      if (input.versionNumber > Number(project.version_count)) {
        throw new AppError(
          'VALIDATION_ERROR',
          400,
          `Version ${input.versionNumber} has not been allocated for this project`,
        );
      }

      // Verify uploaded STEP file exists, is within size limit, and starts with ISO-10303-21;
      const verification = await storageService.verifyStepObjectHeader(input.storagePath);
      if (!verification.validHeader) {
        throw new AppError(
          'INVALID_STEP_FILE',
          422,
          'Uploaded file does not have a valid ISO-10303-21; STEP header',
        );
      }

      if (verification.sizeBytes === null) {
        throw new AppError(
          'STORAGE_ERROR',
          502,
          'Unable to determine authoritative STEP file size from storage',
        );
      }

      const actualSize = verification.sizeBytes;
      if (actualSize <= 0 || actualSize > MAX_CAD_FILE_BYTES) {
        throw new AppError(
          'PAYLOAD_TOO_LARGE',
          413,
          `STEP file size must be between 1 and ${MAX_CAD_FILE_BYTES} bytes`,
        );
      }

      const actualChecksumSha256 = await storageService.computeFileSha256(input.storagePath);
      if (
        input.checksumSha256 &&
        input.checksumSha256.toLowerCase() !== actualChecksumSha256.toLowerCase()
      ) {
        throw new AppError(
          'CHECKSUM_MISMATCH',
          422,
          'Uploaded STEP file checksum does not match provided checksumSha256',
        );
      }

      const versionId = randomUUID();

      try {
        await mysqlService.withTransaction(async (conn) => {
          await conn.execute(
            `INSERT INTO project_versions (
              id, project_id, owner_id, version_number, label,
              storage_path, size_bytes, scale_mode,
              scale_x, scale_y, scale_z,
              target_x_mm, target_y_mm, target_z_mm,
              brep_valid, checksum_sha256
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              versionId,
              projectId,
              userId,
              input.versionNumber,
              input.label ?? null,
              input.storagePath,
              actualSize,
              input.scaleMode,
              input.scaleX,
              input.scaleY,
              input.scaleZ,
              input.targetXMm,
              input.targetYMm,
              input.targetZMm,
              true,
              actualChecksumSha256,
            ],
          );

          await conn.execute(
            'UPDATE projects SET current_version_id = ? WHERE id = ? AND owner_id = ?',
            [versionId, projectId, userId],
          );
        });
      } catch (error) {
        if (error instanceof AppError) throw error;
        if (isMysqlDuplicateError(error)) {
          throw new AppError(
            'CONFLICT',
            409,
            `Version ${input.versionNumber} has already been confirmed`,
          );
        }
        throw new AppError('DATABASE_ERROR', 502, 'Failed to record project version');
      }

      const insertedRows = await mysqlService.query<(RowDataPacket & ProjectVersionRow)[]>(
        'SELECT * FROM project_versions WHERE id = ? AND owner_id = ? LIMIT 1',
        [versionId, userId],
      );
      const inserted = insertedRows[0];
      if (!inserted) {
        throw new AppError('DATABASE_ERROR', 502, 'Failed to fetch confirmed project version');
      }

      return mapVersionRow(inserted);
    },

    async getVersionDownloadUrl(
      userId: string,
      projectId: string,
      versionId: string,
    ): Promise<VersionDownloadResult> {
      let rows: (RowDataPacket & ProjectVersionRow)[];
      try {
        rows = await mysqlService.query<(RowDataPacket & ProjectVersionRow)[]>(
          'SELECT * FROM project_versions WHERE id = ? AND project_id = ? AND owner_id = ? LIMIT 1',
          [versionId, projectId, userId],
        );
      } catch {
        throw new AppError('DATABASE_ERROR', 502, 'Failed to fetch project version');
      }

      const version = rows[0];
      if (!version) {
        throw notFoundError('Project version not found');
      }

      const filename = path.posix.basename(version.storage_path);
      const downloadUrl = await storageService.createSignedDownloadUrl(
        version.storage_path,
        undefined,
        filename,
      );

      return {
        downloadUrl,
        storagePath: version.storage_path,
        filename,
      };
    },
  };
}

export type VersionsService = ReturnType<typeof createVersionsService>;
