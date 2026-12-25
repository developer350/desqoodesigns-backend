import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { AllocateVersionInput, ConfirmVersionInput } from '../schemas/version.schema.js';
import type { Database, ProjectVersionRow } from '../types/database.js';
import { AppError, notFoundError, unauthorizedError } from '../utils/errors.js';
import {
  isValidCadStoragePath,
  MAX_CAD_FILE_BYTES,
  sanitizeStepFilename,
} from '../utils/step-validator.js';
import type { SignedUploadResult, SupabaseService } from './supabase.service.js';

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

export function createVersionsService(
  supabaseService: Pick<
    SupabaseService,
    'createSignedUploadUrl' | 'createSignedDownloadUrl' | 'verifyStepObjectHeader'
  >,
) {
  return {
    async listVersions(
      client: SupabaseClient<Database>,
      userId: string,
      projectId: string,
    ): Promise<ProjectVersionRow[]> {
      const { data: project, error: projectError } = await client
        .from('projects')
        .select('id')
        .eq('id', projectId)
        .eq('owner_id', userId)
        .maybeSingle();

      if (projectError) {
        throw new AppError('DATABASE_ERROR', 502, 'Failed to verify project');
      }

      if (!project) {
        throw notFoundError('Project not found');
      }

      const { data, error } = await client
        .from('project_versions')
        .select('*')
        .eq('project_id', projectId)
        .eq('owner_id', userId)
        .order('version_number', { ascending: false });

      if (error) {
        throw new AppError('DATABASE_ERROR', 502, 'Failed to list project versions');
      }

      return data ?? [];
    },

    async allocateVersion(
      client: SupabaseClient<Database>,
      _userId: string,
      projectId: string,
      input: AllocateVersionInput,
    ): Promise<AllocateVersionResult> {
      const safeName = input.filename ? sanitizeStepFilename(input.filename) : 'model.step';

      const { data, error } = await client.rpc('allocate_project_version', {
        p_project_id: projectId,
        p_filename: safeName,
      });

      if (error) {
        if (error.code === 'P0002') {
          throw notFoundError('Project not found');
        }
        if (error.code === '42501') {
          throw unauthorizedError('Authentication required');
        }
        throw new AppError('DATABASE_ERROR', 502, 'Failed to allocate project version');
      }

      const row = Array.isArray(data) ? data[0] : data;
      if (!row) {
        throw new AppError('DATABASE_ERROR', 502, 'Failed to allocate project version');
      }

      const upload = await supabaseService.createSignedUploadUrl(client, row.storage_path);

      return {
        versionNumber: row.version_number,
        storagePath: row.storage_path,
        upload,
      };
    },

    async confirmVersion(
      client: SupabaseClient<Database>,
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

      const { data: project, error: projectError } = await client
        .from('projects')
        .select('id, version_count')
        .eq('id', projectId)
        .eq('owner_id', userId)
        .maybeSingle();

      if (projectError) {
        throw new AppError('DATABASE_ERROR', 502, 'Failed to verify project');
      }

      if (!project) {
        throw notFoundError('Project not found');
      }

      if (input.versionNumber > project.version_count) {
        throw new AppError(
          'VALIDATION_ERROR',
          400,
          `Version ${input.versionNumber} has not been allocated for this project`,
        );
      }

      // Verify uploaded STEP file exists, is within size limit, and starts with ISO-10303-21;
      const verification = await supabaseService.verifyStepObjectHeader(
        client,
        input.storagePath,
      );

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

      const versionId = randomUUID();

      const { data: inserted, error: insertError } = await client
        .from('project_versions')
        .insert({
          id: versionId,
          project_id: projectId,
          owner_id: userId,
          version_number: input.versionNumber,
          label: input.label ?? null,
          storage_path: input.storagePath,
          size_bytes: actualSize,
          scale_mode: input.scaleMode,
          scale_x: input.scaleX,
          scale_y: input.scaleY,
          scale_z: input.scaleZ,
          target_x_mm: input.targetXMm,
          target_y_mm: input.targetYMm,
          target_z_mm: input.targetZMm,
          brep_valid: true,
          checksum_sha256: input.checksumSha256 ?? null,
        })
        .select('*')
        .single();

      if (insertError) {
        if (insertError.code === '23505') {
          throw new AppError(
            'CONFLICT',
            409,
            `Version ${input.versionNumber} has already been confirmed`,
          );
        }
        throw new AppError('DATABASE_ERROR', 502, 'Failed to record project version');
      }

      if (!inserted) {
        throw new AppError('DATABASE_ERROR', 502, 'Failed to fetch confirmed project version');
      }

      const { error: updateError } = await client
        .from('projects')
        .update({ current_version_id: inserted.id })
        .eq('id', projectId)
        .eq('owner_id', userId);

      if (updateError) {
        throw new AppError('DATABASE_ERROR', 502, 'Failed to update project current version');
      }

      return inserted;
    },

    async getVersionDownloadUrl(
      client: SupabaseClient<Database>,
      userId: string,
      projectId: string,
      versionId: string,
    ): Promise<VersionDownloadResult> {
      const { data: version, error } = await client
        .from('project_versions')
        .select('*')
        .eq('id', versionId)
        .eq('project_id', projectId)
        .eq('owner_id', userId)
        .maybeSingle();

      if (error) {
        throw new AppError('DATABASE_ERROR', 502, 'Failed to fetch project version');
      }

      if (!version) {
        throw notFoundError('Project version not found');
      }

      const filename = path.posix.basename(version.storage_path);
      const { signedUrl } = await supabaseService.createSignedDownloadUrl(
        client,
        version.storage_path,
        filename,
      );

      return {
        downloadUrl: signedUrl,
        storagePath: version.storage_path,
        filename,
      };
    },
  };
}

export type VersionsService = ReturnType<typeof createVersionsService>;
