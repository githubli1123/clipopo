import type { AsrPort } from '@clipopo/core';
import type { Result, AppError } from '@clipopo/shared';
import type { AsrProtocol } from '../../shared/video-ipc-schemas.js';
import { DashScopeAsrAdapter } from './dashscope-asr.js';
import {
  OpenAiCompatibleAsrAdapter,
  type ConnectionTestSuccess,
  type OpenAiAsrConfig,
} from './openai-providers.js';

export type AsrAdapter = AsrPort & {
  readonly maxSingleFileBytes: number;
  testConnection(): Promise<Result<ConnectionTestSuccess, AppError>>;
};

export function resolveAsrProtocol(input: {
  readonly protocol?: AsrProtocol;
  readonly baseUrl: string;
  readonly model: string;
}): AsrProtocol {
  if (input.protocol) {
    return input.protocol;
  }
  if (
    /aliyuncs\.com\/api\/v1\b/i.test(input.baseUrl) ||
    /^(paraformer|sensevoice-v1|fun-asr)/i.test(input.model.trim())
  ) {
    return 'dashscope';
  }
  return 'openai_compatible';
}

export function createAsrAdapter(config: OpenAiAsrConfig, fetchImpl?: typeof fetch): AsrAdapter {
  const protocol = resolveAsrProtocol({
    protocol: config.protocol,
    baseUrl: config.baseUrl,
    model: config.model,
  });
  return protocol === 'dashscope'
    ? new DashScopeAsrAdapter(config, fetchImpl)
    : new OpenAiCompatibleAsrAdapter(config, fetchImpl);
}
