import type {
  AppError,
  BlobDescriptor,
  BlobHash,
  BlobIngestSource,
  CleanRequest,
  CleanResult,
  ExternalToolName,
  Result,
  SiteSpec,
  SyncPullResponse,
  SyncPushRequest,
  SyncPushResponse,
  ToolProbeStatus,
  VideoTranscriptSegment,
} from '@clipopo/shared';

export type { ExternalToolName, ToolProbeStatus };

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'fatal';

export type LogContext = Readonly<Record<string, unknown>>;

export interface LoggerPort {
  debug(message: string, context?: LogContext): void;
  info(message: string, context?: LogContext): void;
  warn(message: string, context?: LogContext): void;
  error(message: string, context?: LogContext): void;
  fatal(message: string, context?: LogContext): void;
  child(bindings: LogContext): LoggerPort;
}

export interface ClockPort {
  nowIso(): string;
  nowMs(): number;
}

export interface IdGeneratorPort {
  nextId(): string;
}

export interface BlobReadRange {
  readonly start: number;
  readonly endInclusive?: number;
}

export interface BlobPort {
  ingest(source: BlobIngestSource): Promise<Result<BlobDescriptor, AppError>>;
  has(hash: BlobHash): Promise<Result<boolean, AppError>>;
  openStream(
    hash: BlobHash,
    range?: BlobReadRange,
  ): Promise<Result<AsyncIterable<Uint8Array>, AppError>>;
  remove(hash: BlobHash): Promise<Result<void, AppError>>;
}

export interface CleanPort {
  clean(
    request: CleanRequest,
    siteSpecs?: readonly SiteSpec[],
  ): Promise<Result<CleanResult, AppError>>;
}

export interface CloudBlobObject {
  readonly data: Uint8Array;
  readonly mimeType: string;
}

export interface CloudBlobStoragePort {
  put(storageKey: string, data: Uint8Array, mimeType: string): Promise<Result<void, AppError>>;
  get(storageKey: string): Promise<Result<CloudBlobObject, AppError>>;
  exists(storageKey: string): Promise<Result<boolean, AppError>>;
  remove(storageKey: string): Promise<Result<void, AppError>>;
}

export interface AbortSignalLike {
  readonly aborted: boolean;
  addEventListener(type: 'abort', listener: () => void): void;
  removeEventListener(type: 'abort', listener: () => void): void;
}

export interface LlmStreamProgress {
  readonly phase: 'thinking' | 'writing';
  readonly contentChars: number;
  readonly reasoningChars: number;
}

export interface LlmImageInput {
  readonly mimeType: string;
  readonly base64: string;
  readonly caption?: string;
}

export interface VisualContextProvider {
  extractVisualContext(input: {
    readonly videoFilePath: string;
    readonly durationSec?: number;
    readonly signal?: AbortSignalLike;
  }): Promise<Result<readonly LlmImageInput[], AppError>>;
}

export interface LlmCompletionRequest {
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly model?: string;
  readonly maxTokens?: number;
  readonly timeoutMs?: number;
  readonly idleTimeoutMs?: number;
  readonly stream?: boolean;
  readonly signal?: AbortSignalLike;
  readonly images?: readonly LlmImageInput[];
  readonly onStreamProgress?: (progress: LlmStreamProgress) => void;
}

export interface LlmCompletionResponse {
  readonly content: string;
  readonly model: string;
}

export interface LlmPort {
  complete(request: LlmCompletionRequest): Promise<Result<LlmCompletionResponse, AppError>>;
}

export interface AsrTranscriptionRequest {
  readonly audioFilePath: string;
  readonly mimeType?: string;
  readonly language?: string;
  readonly model?: string;
  readonly durationSec?: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignalLike;
}

export interface AsrTranscriptionResponse {
  readonly segments: readonly VideoTranscriptSegment[];
  readonly language?: string;
  readonly model: string;
}

export interface AsrPort {
  transcribe(request: AsrTranscriptionRequest): Promise<Result<AsrTranscriptionResponse, AppError>>;
}

export interface ToolchainResolverPort {
  resolveToolPath(tool: ExternalToolName): Promise<Result<string, AppError>>;
  isToolReady(tool: ExternalToolName): Promise<boolean>;
  probeTool(tool: ExternalToolName): Promise<ToolProbeStatus>;
}

export interface SyncPort {
  push(request: SyncPushRequest): Promise<Result<SyncPushResponse, AppError>>;
  pull(cursor: number, limit?: number): Promise<Result<SyncPullResponse, AppError>>;
}
