import mysql, {
  type Pool,
  type PoolConnection,
  type ResultSetHeader,
  type RowDataPacket,
} from 'mysql2/promise';
import type { Env } from '../utils/env.js';

export type MysqlEnv = Pick<
  Env,
  'DB_HOST' | 'DB_PORT' | 'DB_DATABASE' | 'DB_USERNAME' | 'DB_PASSWORD'
>;

export interface MysqlService {
  query<T extends RowDataPacket[]>(sql: string, params?: unknown[]): Promise<T>;
  execute(sql: string, params?: unknown[]): Promise<ResultSetHeader>;
  withTransaction<T>(fn: (conn: PoolConnection) => Promise<T>): Promise<T>;
  ping(): Promise<void>;
  ensureMysqlSchema(): Promise<void>;
  close(): Promise<void>;
}

const CREATE_USERS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS \`users\` (
  \`id\` CHAR(36) NOT NULL,
  \`email\` VARCHAR(255) NOT NULL,
  \`password_hash\` VARCHAR(255) NOT NULL,
  \`full_name\` VARCHAR(255) NULL,
  \`avatar_url\` TEXT NULL,
  \`preferred_unit\` ENUM('mm', 'cm', 'm', 'in') NOT NULL DEFAULT 'mm',
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  \`updated_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`uq_users_email\` (\`email\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
`;

const CREATE_PROJECTS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS \`projects\` (
  \`id\` CHAR(36) NOT NULL,
  \`owner_id\` CHAR(36) NOT NULL,
  \`name\` VARCHAR(255) NOT NULL,
  \`description\` TEXT NULL,
  \`original_filename\` VARCHAR(255) NOT NULL,
  \`original_storage_path\` VARCHAR(512) NOT NULL,
  \`original_size_bytes\` BIGINT UNSIGNED NOT NULL,
  \`original_bbox_x_mm\` DOUBLE NULL,
  \`original_bbox_y_mm\` DOUBLE NULL,
  \`original_bbox_z_mm\` DOUBLE NULL,
  \`current_version_id\` CHAR(36) NULL,
  \`version_count\` INT UNSIGNED NOT NULL DEFAULT 0,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  \`updated_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`uq_projects_original_storage_path\` (\`original_storage_path\`),
  KEY \`idx_projects_owner_updated\` (\`owner_id\`, \`updated_at\`),
  CONSTRAINT \`fk_projects_owner\` FOREIGN KEY (\`owner_id\`) REFERENCES \`users\` (\`id\`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
`;

const CREATE_PROJECT_VERSIONS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS \`project_versions\` (
  \`id\` CHAR(36) NOT NULL,
  \`project_id\` CHAR(36) NOT NULL,
  \`owner_id\` CHAR(36) NOT NULL,
  \`version_number\` INT UNSIGNED NOT NULL,
  \`label\` VARCHAR(255) NULL,
  \`storage_path\` VARCHAR(512) NOT NULL,
  \`size_bytes\` BIGINT UNSIGNED NOT NULL,
  \`scale_mode\` ENUM('uniform', 'non_uniform') NOT NULL,
  \`scale_x\` DOUBLE NOT NULL,
  \`scale_y\` DOUBLE NOT NULL,
  \`scale_z\` DOUBLE NOT NULL,
  \`target_x_mm\` DOUBLE NOT NULL,
  \`target_y_mm\` DOUBLE NOT NULL,
  \`target_z_mm\` DOUBLE NOT NULL,
  \`brep_valid\` BOOLEAN NOT NULL DEFAULT TRUE,
  \`checksum_sha256\` CHAR(64) NULL,
  \`created_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`uq_project_versions_storage_path\` (\`storage_path\`),
  UNIQUE KEY \`uq_project_versions_project_version\` (\`project_id\`, \`version_number\`),
  KEY \`idx_project_versions_project_owner\` (\`project_id\`, \`owner_id\`, \`version_number\`),
  CONSTRAINT \`fk_project_versions_project\` FOREIGN KEY (\`project_id\`) REFERENCES \`projects\` (\`id\`) ON DELETE CASCADE,
  CONSTRAINT \`fk_project_versions_owner\` FOREIGN KEY (\`owner_id\`) REFERENCES \`users\` (\`id\`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
`;

export function toIsoTimestamp(value: Date | string): string {
  if (value instanceof Date) {
    return value.toISOString();
  }
  return value;
}

export function isMysqlDuplicateError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const err = error as { code?: string; errno?: number };
  return err.code === 'ER_DUP_ENTRY' || err.errno === 1062;
}

export function createMysqlService(env: MysqlEnv): MysqlService {
  let pool: Pool | null = null;

  function getPool(): Pool {
    if (!pool) {
      pool = mysql.createPool({
        host: env.DB_HOST,
        port: env.DB_PORT,
        database: env.DB_DATABASE,
        user: env.DB_USERNAME,
        password: env.DB_PASSWORD,
        waitForConnections: true,
        connectionLimit: 10,
        queueLimit: 0,
        timezone: 'Z',
      });
    }
    return pool;
  }

  return {
    async query<T extends RowDataPacket[]>(sql: string, params: unknown[] = []): Promise<T> {
      const [rows] = await getPool().query<T>(sql, params as never[]);
      return rows;
    },

    async execute(sql: string, params: unknown[] = []): Promise<ResultSetHeader> {
      const [result] = await getPool().execute<ResultSetHeader>(sql, params as never[]);
      return result;
    },

    async withTransaction<T>(fn: (conn: PoolConnection) => Promise<T>): Promise<T> {
      const conn = await getPool().getConnection();
      try {
        await conn.beginTransaction();
        const result = await fn(conn);
        await conn.commit();
        return result;
      } catch (error) {
        await conn.rollback().catch(() => undefined);
        throw error;
      } finally {
        conn.release();
      }
    },

    async ping(): Promise<void> {
      await getPool().query('SELECT 1');
    },

    async ensureMysqlSchema(): Promise<void> {
      if (!/^[A-Za-z0-9_]+$/.test(env.DB_DATABASE)) {
        throw new Error('Invalid DB_DATABASE name');
      }

      const bootstrapConn = await mysql.createConnection({
        host: env.DB_HOST,
        port: env.DB_PORT,
        user: env.DB_USERNAME,
        password: env.DB_PASSWORD,
      });

      try {
        await bootstrapConn.query(
          `CREATE DATABASE IF NOT EXISTS \`${env.DB_DATABASE}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`,
        );
        await bootstrapConn.query(`USE \`${env.DB_DATABASE}\`;`);
        await bootstrapConn.query(CREATE_USERS_TABLE_SQL);
        await bootstrapConn.query(CREATE_PROJECTS_TABLE_SQL);
        await bootstrapConn.query(CREATE_PROJECT_VERSIONS_TABLE_SQL);
      } finally {
        await bootstrapConn.end();
      }
    },

    async close(): Promise<void> {
      if (pool) {
        await pool.end();
        pool = null;
      }
    },
  };
}
