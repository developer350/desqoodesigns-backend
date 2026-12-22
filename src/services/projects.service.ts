import { randomUUID } from 'node:crypto';
import type { RowDataPacket } from 'mysql2/promise';
import type { PaginationInput } from '../schemas/common.schema.js';
import type { CreateProjectInput, UpdateProjectInput } from '../schemas/project.schema.js';
import type { ProjectRow } from '../types/database.js';
import { AppError, notFoundError } from '../utils/errors.js';
import { buildCadStoragePath, sanitizeStepFilename } from '../utils/step-validator.js';
import { toIsoTimestamp, type MysqlService } from './db.service.js';
import type { SignedUploadResult, StorageService } from './storage.service.js';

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

function mapProjectRow(row: ProjectRow): ProjectRow {
  return {
    ...row,
    original_size_bytes: Number(row.original_size_bytes),
    original_bbox_x_mm: row.original_bbox_x_mm !== null ? Number(row.original_bbox_x_mm) : null,
    original_bbox_y_mm: row.original_bbox_y_mm !== null ? Number(row.original_bbox_y_mm) : null,
    original_bbox_z_mm: row.original_bbox_z_mm !== null ? Number(row.original_bbox_z_mm) : null,
    version_count: Number(row.version_count),
    created_at: toIsoTimestamp(row.created_at),
    updated_at: toIsoTimestamp(row.updated_at),
  };
}

export function createProjectsService(
  mysqlService: MysqlService,
  storageService: StorageService,
) {
  return {
    async listProjects(
      userId: string,
      pagination: PaginationInput,
    ): Promise<ProjectListResult> {
      try {
        const countRows = await mysqlService.query<(RowDataPacket & { total: number })[]>(
          'SELECT COUNT(*) AS total FROM projects WHERE owner_id = ?',
          [userId],
        );
        const total = Number(countRows[0]?.total ?? 0);

        const rows = await mysqlService.query<(RowDataPacket & ProjectRow)[]>(
          `SELECT * FROM projects
           WHERE owner_id = ?
           ORDER BY updated_at DESC
           LIMIT ? OFFSET ?`,
          [userId, Number(pagination.limit), Number(pagination.offset)],
        );

        return {
          items: rows.map(mapProjectRow),
          total,
        };
      } catch (error) {
        if (error instanceof AppError) throw error;
        throw new AppError('DATABASE_ERROR', 502, 'Failed to list projects');
      }
    },

    async getProjectById(userId: string, projectId: string): Promise<ProjectRow> {
      let rows: (RowDataPacket & ProjectRow)[];
      try {
        rows = await mysqlService.query<(RowDataPacket & ProjectRow)[]>(
          'SELECT * FROM projects WHERE id = ? AND owner_id = ? LIMIT 1',
          [projectId, userId],
        );
      } catch {
        throw new AppError('DATABASE_ERROR', 502, 'Failed to fetch project');
      }

      const project = rows[0];
      if (!project) {
        throw notFoundError('Project not found');
      }

      return mapProjectRow(project);
    },

    async createProject(
      userId: string,
      input: CreateProjectInput,
    ): Promise<CreateProjectResult> {
      const projectId = randomUUID();
      const safeFilename = sanitizeStepFilename(input.originalFilename);
      const storagePath = buildCadStoragePath(userId, projectId, 'original', safeFilename);

      try {
        await mysqlService.execute(
          `INSERT INTO projects (
            id, owner_id, name, description,
            original_filename, original_storage_path, original_size_bytes,
            original_bbox_x_mm, original_bbox_y_mm, original_bbox_z_mm
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            projectId,
            userId,
            input.name,
            input.description ?? null,
            safeFilename,
            storagePath,
            input.originalSizeBytes,
            input.bbox?.xMm ?? null,
            input.bbox?.yMm ?? null,
            input.bbox?.zMm ?? null,
          ],
        );
      } catch {
        throw new AppError('DATABASE_ERROR', 502, 'Failed to create project');
      }

      const project = await this.getProjectById(userId, projectId);
      const upload = await storageService.createSignedUploadUrl(storagePath);

      return {
        project,
        upload,
      };
    },

    async updateProject(
      userId: string,
      projectId: string,
      input: UpdateProjectInput,
    ): Promise<ProjectRow> {
      const setClauses: string[] = [];
      const params: unknown[] = [];

      if (input.name !== undefined) {
        setClauses.push('name = ?');
        params.push(input.name);
      }
      if (input.description !== undefined) {
        setClauses.push('description = ?');
        params.push(input.description);
      }
      if (input.bbox !== undefined) {
        setClauses.push('original_bbox_x_mm = ?, original_bbox_y_mm = ?, original_bbox_z_mm = ?');
        params.push(input.bbox.xMm, input.bbox.yMm, input.bbox.zMm);
      }

      if (setClauses.length === 0) {
        return this.getProjectById(userId, projectId);
      }

      params.push(projectId, userId);

      let affectedRows = 0;
      try {
        const result = await mysqlService.execute(
          `UPDATE projects SET ${setClauses.join(', ')} WHERE id = ? AND owner_id = ?`,
          params,
        );
        affectedRows = result.affectedRows;
      } catch {
        throw new AppError('DATABASE_ERROR', 502, 'Failed to update project');
      }

      if (affectedRows === 0) {
        throw notFoundError('Project not found');
      }

      return this.getProjectById(userId, projectId);
    },

    async deleteProject(userId: string, projectId: string): Promise<void> {
      const project = await this.getProjectById(userId, projectId);

      let versions: (RowDataPacket & { storage_path: string })[];
      try {
        versions = await mysqlService.query<(RowDataPacket & { storage_path: string })[]>(
          'SELECT storage_path FROM project_versions WHERE project_id = ? AND owner_id = ?',
          [projectId, userId],
        );
      } catch {
        throw new AppError('DATABASE_ERROR', 502, 'Failed to list project version files for deletion');
      }

      const pathsToRemove = [
        project.original_storage_path,
        ...versions.map((v) => v.storage_path),
      ];

      // Storage-first deletion so orphaned CAD blobs are not left behind
      await storageService.removeStorageObjects(pathsToRemove);

      try {
        await mysqlService.execute(
          'DELETE FROM projects WHERE id = ? AND owner_id = ?',
          [projectId, userId],
        );
      } catch {
        throw new AppError('DATABASE_ERROR', 502, 'Failed to delete project record');
      }
    },

    async getOriginalDownloadUrl(
      userId: string,
      projectId: string,
    ): Promise<DownloadUrlResult> {
      const project = await this.getProjectById(userId, projectId);
      const downloadUrl = await storageService.createSignedDownloadUrl(
        project.original_storage_path,
        undefined,
        project.original_filename,
      );

      return {
        downloadUrl,
        storagePath: project.original_storage_path,
        filename: project.original_filename,
      };
    },
  };
}

export type ProjectsService = ReturnType<typeof createProjectsService>;
