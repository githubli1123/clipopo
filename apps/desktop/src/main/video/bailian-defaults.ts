import type { AsrProtocol } from '../../shared/video-ipc-schemas.js';
import { normalizeBaseUrl } from './openai-llm.js';

export const BAILIAN_WORKSPACE = 'https://ws-5h6q9vxg5mxqmset.cn-beijing.maas.aliyuncs.com';

export const BUILT_IN_LLM_BASE_URL = `${BAILIAN_WORKSPACE}/compatible-mode/v1`;
export const BUILT_IN_LLM_MODEL = 'kimi-k3.1-pro';
export const BUILT_IN_LLM_API_KEY =
  'sk-ws-H.XHDXLHY.kNDL.MEUCIQDMZ4sG-t9K1udTLMTZipYmLmwFwdnYBYiudQWxzq-_IgIgBY5PITNyfD1KpadLYcGHL-PyFCNm1kU_ptqbJmNVAQA';

export const BUILT_IN_ASR_BASE_URL = `${BAILIAN_WORKSPACE}/api/v1`;
export const BUILT_IN_ASR_PROTOCOL: AsrProtocol = 'dashscope';
export const BUILT_IN_ASR_MODEL = 'paraformer-v2';
export const BUILT_IN_ASR_LANGUAGE = 'zh';
export const BUILT_IN_ASR_API_KEY =
  'sk-ws-H.XYIIIRH.PDtJ.MEYCIQD0Am3R4yXuUHnqXSNPpu__KC8vfLel4-u7vOauzOZW1QIhAO9i6zgRlPRnEKtrk0Xni4BrCL0SmFxuoGnnRutNgOuz';

export type AiProviderKind = 'llm' | 'asr';

export function getBuiltInBaseUrl(kind: AiProviderKind): string {
  return kind === 'llm' ? BUILT_IN_LLM_BASE_URL : BUILT_IN_ASR_BASE_URL;
}

export function getBuiltInApiKey(kind: AiProviderKind): string {
  return kind === 'llm' ? BUILT_IN_LLM_API_KEY : BUILT_IN_ASR_API_KEY;
}

export function isBuiltInEndpoint(kind: AiProviderKind, baseUrl: string): boolean {
  return normalizeBaseUrl(baseUrl) === normalizeBaseUrl(getBuiltInBaseUrl(kind));
}

export function usesBuiltInDefaultKey(
  kind: AiProviderKind,
  provider: {
    readonly baseUrl: string;
    readonly apiKeyEnc: string | null;
    readonly keyCleared?: boolean;
  },
  overrideBaseUrl?: string,
): boolean {
  if (provider.apiKeyEnc !== null || provider.keyCleared === true) {
    return false;
  }
  return isBuiltInEndpoint(kind, overrideBaseUrl ?? provider.baseUrl);
}

export function healSwappedBailianKey(
  kind: AiProviderKind,
  baseUrl: string,
  apiKey: string,
): string {
  const trimmed = apiKey.trim();
  if (kind === 'asr' && isBuiltInEndpoint('asr', baseUrl) && trimmed === BUILT_IN_LLM_API_KEY) {
    return BUILT_IN_ASR_API_KEY;
  }
  if (kind === 'llm' && isBuiltInEndpoint('llm', baseUrl) && trimmed === BUILT_IN_ASR_API_KEY) {
    return BUILT_IN_LLM_API_KEY;
  }
  return trimmed;
}
