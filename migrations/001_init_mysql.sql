-- Desqoo CAD Studio Lite - Initial MySQL Schema

CREATE DATABASE IF NOT EXISTS `desqoo_cad_studio_lite`
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE `desqoo_cad_studio_lite`;

CREATE TABLE IF NOT EXISTS `users` (
  `id` CHAR(36) NOT NULL,
  `email` VARCHAR(255) NOT NULL,
  `password_hash` VARCHAR(255) NOT NULL,
  `full_name` VARCHAR(255) NULL,
  `avatar_url` TEXT NULL,
  `preferred_unit` ENUM('mm', 'cm', 'm', 'in') NOT NULL DEFAULT 'mm',
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_users_email` (`email`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `projects` (
  `id` CHAR(36) NOT NULL,
  `owner_id` CHAR(36) NOT NULL,
  `name` VARCHAR(255) NOT NULL,
  `description` TEXT NULL,
  `original_filename` VARCHAR(255) NOT NULL,
  `original_storage_path` VARCHAR(512) NOT NULL,
  `original_size_bytes` BIGINT UNSIGNED NOT NULL,
  `original_bbox_x_mm` DOUBLE NULL,
  `original_bbox_y_mm` DOUBLE NULL,
  `original_bbox_z_mm` DOUBLE NULL,
  `current_version_id` CHAR(36) NULL,
  `version_count` INT UNSIGNED NOT NULL DEFAULT 0,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_projects_original_storage_path` (`original_storage_path`),
  KEY `idx_projects_owner_updated` (`owner_id`, `updated_at`),
  CONSTRAINT `fk_projects_owner` FOREIGN KEY (`owner_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `project_versions` (
  `id` CHAR(36) NOT NULL,
  `project_id` CHAR(36) NOT NULL,
  `owner_id` CHAR(36) NOT NULL,
  `version_number` INT UNSIGNED NOT NULL,
  `label` VARCHAR(255) NULL,
  `storage_path` VARCHAR(512) NOT NULL,
  `size_bytes` BIGINT UNSIGNED NOT NULL,
  `scale_mode` ENUM('uniform', 'non_uniform') NOT NULL,
  `scale_x` DOUBLE NOT NULL,
  `scale_y` DOUBLE NOT NULL,
  `scale_z` DOUBLE NOT NULL,
  `target_x_mm` DOUBLE NOT NULL,
  `target_y_mm` DOUBLE NOT NULL,
  `target_z_mm` DOUBLE NOT NULL,
  `brep_valid` BOOLEAN NOT NULL DEFAULT TRUE,
  `checksum_sha256` CHAR(64) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_project_versions_storage_path` (`storage_path`),
  UNIQUE KEY `uq_project_versions_project_version` (`project_id`, `version_number`),
  KEY `idx_project_versions_project_owner` (`project_id`, `owner_id`, `version_number`),
  CONSTRAINT `fk_project_versions_project` FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_project_versions_owner` FOREIGN KEY (`owner_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
