import path from 'node:path';

export const MAX_CAD_FILE_BYTES = 50 * 1024 * 1024; // 50 MiB
export const STEP_MAGIC_HEADER = 'ISO-10303-21;';

const STEP_EXTENSION_REGEX = /\.(step|stp)$/i;
const UUID_REGEX = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const SAFE_BASENAME_REGEX = /^[A-Za-z0-9._-]+$/;

/**
 * Validates that the leading bytes of a STEP file begin with the ISO-10303-21;
 * magic header (allowing an optional UTF-8 BOM and leading whitespace).
 */
export function hasValidStepHeader(input: Uint8Array | Buffer | string): boolean {
  const text =
    typeof input === 'string'
      ? input
      : new TextDecoder('utf-8', { fatal: false }).decode(input.subarray(0, 512));

  const normalized = text.replace(/^\uFEFF/, '').trimStart();
  return normalized.startsWith(STEP_MAGIC_HEADER);
}

/**
 * Sanitizes a user-supplied filename to a safe basename with a .step or .stp extension.
 * Strips directory components and replaces disallowed characters with underscores.
 */
export function sanitizeStepFilename(rawFilename: string): string {
  const trimmed = rawFilename.trim();
  const base = path.posix.basename(trimmed.replace(/\\/g, '/'));
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '');

  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return 'model.step';
  }

  if (!STEP_EXTENSION_REGEX.test(cleaned)) {
    return `${cleaned}.step`;
  }

  return cleaned;
}

/**
 * Checks whether a filename has a valid .step or .stp extension and safe characters.
 */
export function isValidStepFilename(filename: string): boolean {
  return (
    filename.length > 0 &&
    filename.length <= 255 &&
    SAFE_BASENAME_REGEX.test(filename) &&
    STEP_EXTENSION_REGEX.test(filename) &&
    !filename.includes('..')
  );
}

/**
 * Builds a canonical storage path inside the private cad-files bucket.
 */
export function buildCadStoragePath(
  userId: string,
  projectId: string,
  kind: 'original' | 'versions',
  filename: string,
): string {
  const safeName = sanitizeStepFilename(filename);
  return `${userId}/${projectId}/${kind}/${safeName}`;
}

/**
 * Validates that a storage path strictly matches {userId}/{projectId}/{kind}/{safeName}.(step|stp).
 */
export function isValidCadStoragePath(
  storagePath: string,
  userId: string,
  projectId: string,
  kind: 'original' | 'versions',
): boolean {
  if (!UUID_REGEX.test(userId) || !UUID_REGEX.test(projectId)) {
    return false;
  }

  const parts = storagePath.split('/');
  if (parts.length !== 4) {
    return false;
  }

  const [pathUid, pathProjectId, pathKind, pathFilename] = parts;
  if (
    pathUid !== userId ||
    pathProjectId !== projectId ||
    pathKind !== kind ||
    !pathFilename
  ) {
    return false;
  }

  return isValidStepFilename(pathFilename);
}
