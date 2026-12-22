export type ErrorCode =
  | 'UNAUTHORIZED'
  | 'INVALID_CREDENTIALS'
  | 'EMAIL_EXISTS'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'VALIDATION_ERROR'
  | 'CONFLICT'
  | 'INVALID_STEP_FILE'
  | 'CHECKSUM_MISMATCH'
  | 'BREP_INVALID'
  | 'PAYLOAD_TOO_LARGE'
  | 'RATE_LIMITED'
  | 'SERVER_CAD_UNAVAILABLE'
  | 'DATABASE_ERROR'
  | 'STORAGE_ERROR'
  | 'INTERNAL_ERROR';

export class AppError extends Error {
  public readonly code: ErrorCode;
  public readonly statusCode: number;
  public readonly details?: unknown;

  constructor(
    code: ErrorCode,
    statusCode: number,
    message: string,
    details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export function unauthorizedError(message = 'Authentication required'): AppError {
  return new AppError('UNAUTHORIZED', 401, message);
}

export function forbiddenError(message = 'Access denied'): AppError {
  return new AppError('FORBIDDEN', 403, message);
}

export function notFoundError(message = 'Resource not found'): AppError {
  return new AppError('NOT_FOUND', 404, message);
}

export function validationError(message: string, details?: unknown): AppError {
  return new AppError('VALIDATION_ERROR', 400, message, details);
}
