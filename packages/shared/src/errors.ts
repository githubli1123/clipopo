import { z } from 'zod';

export const AppErrorCodeSchema = z.enum([
  'INTERNAL_ERROR',
  'INVALID_INPUT',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'RATE_LIMITED',
  'STORAGE_IO_ERROR',
]);

export type AppErrorCode = z.infer<typeof AppErrorCodeSchema>;

export const PublicAppErrorSchema = z.object({
  code: AppErrorCodeSchema,
  message: z.string().min(1),
  retryable: z.boolean(),
});

export type PublicAppError = z.infer<typeof PublicAppErrorSchema>;

export interface AppError extends PublicAppError {
  readonly cause?: unknown;
}

export class AppException extends Error implements AppError {
  readonly code: AppErrorCode;
  readonly retryable: boolean;
  override readonly cause?: unknown;

  constructor(error: AppError) {
    super(error.message, error.cause !== undefined ? { cause: error.cause } : undefined);
    this.name = 'AppException';
    this.code = error.code;
    this.retryable = error.retryable;
    if (error.cause !== undefined) {
      this.cause = error.cause;
    }
  }
}

export function toAppException(error: AppError): AppException {
  return error instanceof AppException ? error : new AppException(error);
}

export function throwAppError(
  code: AppErrorCode,
  message: string,
  options?: CreateAppErrorOptions,
): never {
  throw new AppException(createAppError(code, message, options));
}

export type Result<T, E = AppError> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

export type ResultEnvelope<T> =
  | { readonly ok: true; readonly traceId: string; readonly value: T }
  | { readonly ok: false; readonly traceId: string; readonly error: PublicAppError };

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}

export interface CreateAppErrorOptions {
  readonly retryable?: boolean;
  readonly cause?: unknown;
}

export function createAppError(
  code: AppErrorCode,
  message: string,
  options?: CreateAppErrorOptions,
): AppError {
  const retryable = options?.retryable ?? false;
  return options?.cause === undefined
    ? { code, message, retryable }
    : { code, message, retryable, cause: options.cause };
}

export function isAppError(value: unknown): value is AppError {
  return PublicAppErrorSchema.safeParse(value).success;
}

export function toPublicAppError(error: unknown): PublicAppError {
  const parsed = PublicAppErrorSchema.safeParse(error);
  if (parsed.success) {
    return parsed.data;
  }

  return {
    code: 'INTERNAL_ERROR',
    message: 'Internal error',
    retryable: false,
  };
}

export function httpStatusForErrorCode(code: AppErrorCode): number {
  switch (code) {
    case 'INVALID_INPUT':
      return 400;
    case 'UNAUTHORIZED':
      return 401;
    case 'FORBIDDEN':
      return 403;
    case 'NOT_FOUND':
      return 404;
    case 'CONFLICT':
      return 409;
    case 'RATE_LIMITED':
      return 429;
    case 'INTERNAL_ERROR':
    case 'STORAGE_IO_ERROR':
      return 500;
  }
}

export function createResultEnvelopeSchema<T extends z.ZodType>(valueSchema: T) {
  return z.discriminatedUnion('ok', [
    z.object({
      ok: z.literal(true),
      traceId: z.string().min(1),
      value: valueSchema,
    }),
    z.object({
      ok: z.literal(false),
      traceId: z.string().min(1),
      error: PublicAppErrorSchema,
    }),
  ]);
}
