import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { PaginationInput } from '../schemas/common.schema.js';
import type { CreateProjectInput, UpdateProjectInput } from '../schemas/project.schema.js';
import type { Database, ProjectRow } from '../types/database.js';
import { AppError, notFoundError } from '../utils/errors.js';
import { buildCadStoragePath, sanitizeStepFilename } from '../utils/step-validator.js';
import type { SignedUploadResult, SupabaseService } from './supabase.service.js';

export interface CreateProjectResult {
  project: ProjectRow;
  upload: SignedUploadResult;
}

export interface ProjectListResult {
  items: ProjectRow[];
  total: number;
}

export interface DownloadUrlResult {
  downloadUrl: string;
  storagePath: string;
  filename: string;
}

export function createProjectsService(
  supabaseService: Pick<
    SupabaseService,
    'createSignedUploadUrl' | 'createSignedDownloadUrl' | 'removeStorageObjects'
  >,
) {
  return {
    async listProjects(
      client: SupabaseClient<Database>,
      userId: string,
      pagination: PaginationInput,
    ): Promise<ProjectListResult> {
      const from = pagination.offset;
      const to = pagination.offset + pagination.limit - 1;

      const { data, count, error } = await client
        .from('projects')
        .select('*', { count: 'exact' })
        .eq('owner_id', userId)
        .order('updated_at', { ascending: false })
        .range(from, to);

      if (error) {
        throw new AppError('DATABASE_ERROR', 502, 'Failed to list projects');
      }

      return {
        items: data ?? [],
        total: count ?? 0,
      };
    },

    async getProjectById(
      client: SupabaseClient<Database>,
      userId: string,
      projectId: string,
    ): Promise<ProjectRow> {
      const { data, error } = await client
        .from('projects')
        .select('*')
        .eq('id', projectId)
        .eq('owner_id', userId)
        .maybeSingle();

      if (error) {
        throw new AppError('DATABASE_ERROR', 502, 'Failed to fetch project');
      }

      if (!data) {
        throw notFoundError('Project not found');
      }

      return data;
    },

    async createProject(
      client: SupabaseClient<Database>,
      userId: string,
      input: CreateProjectInput,
    ): Promise<CreateProjectResult> {
      const projectId = randomUUID();
      const safeFilename = sanitizeStepFilename(input.originalFilename);
      const storagePath = buildCadStoragePath(userId, projectId, 'original', safeFilename);

      const { data, error } = await client
        .from('projects')
        .insert({
          id: projectId,
          owner_id: userId,
          name: input.name,
          description: input.description ?? null,
          original_filename: safeFilename,
          original_storage_path: storagePath,
          original_size_bytes: input.originalSizeBytes,
          original_bbox_x_mm: input.bbox?.xMm ?? null,
          original_bbox_y_mm: input.bbox?.yMm ?? null,
          original_bbox_z_mm: input.bbox?.zMm ?? null,
        })
        .select('*')
        .single();

      if (error || !data) {
        throw new AppError('DATABASE_ERROR', 502, 'Failed to create project');
      }

      const upload = await supabaseService.createSignedUploadUrl(client, storagePath);

      return {
        project: data,
        upload,
      };
    },

    async updateProject(
      client: SupabaseClient<Database>,
      userId: string,
      projectId: string,
      input: UpdateProjectInput,
    ): Promise<ProjectRow> {
      const updates: Database['public']['Tables']['projects']['Update'] = {};

      if (input.name !== undefined) {
        updates.name = input.name;
      }
      if (input.description !== undefined) {
        updates.description = input.description;
      }
      if (input.bbox !== undefined) {
        updates.original_bbox_x_mm = input.bbox.xMm;
        updates.original_bbox_y_mm = input.bbox.yMm;
        updates.original_bbox_z_mm = input.bbox.zMm;
      }

      if (Object.keys(updates).length === 0) {
        return this.getProjectById(client, userId, projectId);
      }

      const { data, error } = await client
        .from('projects')
        .update(updates)
        .eq('id', projectId)
        .eq('owner_id', userId)
        .select('*')
        .maybeSingle();

      if (error) {
        throw new AppError('DATABASE_ERROR', 502, 'Failed to update project');
      }

      if (!data) {
        throw notFoundError('Project not found');
      }

      return data;
    },

    async deleteProject(
      client: SupabaseClient<Database>,
      userId: string,
      projectId: string,
    ): Promise<void> {
      const project = await this.getProjectById(client, userId, projectId);

      const { data: versions, error: versionsError } = await client
        .from('project_versions')
        .select('storage_path')
        .eq('project_id', projectId)
        .eq('owner_id', userId);

      if (versionsError) {
        throw new AppError(
          'DATABASE_ERROR',
          502,
          'Failed to list project version files for deletion',
        );
      }

      const pathsToRemove = [
        project.original_storage_path,
        ...(versions ?? []).map((v) => v.storage_path),
      ];

      // Storage-first deletion so orphaned CAD blobs are not left behind
      await supabaseService.removeStorageObjects(client, pathsToRemove);

      const { error: deleteError } = await client
        .from('projects')
        .delete()
        .eq('id', projectId)
        .eq('owner_id', userId);

      if (deleteError) {
        throw new AppError('DATABASE_ERROR', 502, 'Failed to delete project record');
      }
    },

    async getOriginalDownloadUrl(
      client: SupabaseClient<Database>,
      userId: string,
      projectId: string,
    ): Promise<DownloadUrlResult> {
      const project = await this.getProjectById(client, userId, projectId);
      const { signedUrl } = await supabaseService.createSignedDownloadUrl(
        client,
        project.original_storage_path,
        project.original_filename,
      );

      return {
        downloadUrl: signedUrl,
        storagePath: project.original_storage_path,
        filename: project.original_filename,
      };
    },
  };
}

export type ProjectsService = ReturnType<typeof createProjectsService>;
