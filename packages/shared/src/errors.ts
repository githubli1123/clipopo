export type AppErrorCode =
  | 'INTERNAL_ERROR'
  | 'INVALID_INPUT'
  | 'UNAUTHORIZED'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'STORAGE_IO_ERROR';

export interface AppError {
  readonly code: AppErrorCode;
  readonly message: string;
  readonly cause?: unknown;
}

export type Result<T, E = AppError> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}

export function createAppError(code: AppErrorCode, message: string, cause?: unknown): AppError {
  return cause === undefined ? { code, message } : { code, message, cause };
}
