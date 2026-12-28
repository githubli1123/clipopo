import type { LoggerPort } from '@clipopo/core';
import {
  createResultEnvelopeSchema,
  LatestReleaseResponseSchema,
  ReleaseManifestSchema,
  type LatestReleaseResponse,
  type ReleaseManifest,
  type ReleaseTarget,
} from '@clipopo/shared';
import type { AppUpdateStatusDto } from '../../shared/updater-ipc-schemas.js';
import { BUILTIN_RELEASE_PUBLIC_KEYS, verifyManifestSignature } from './ed25519.js';

const LatestReleaseEnvelopeSchema = createResultEnvelopeSchema(LatestReleaseResponseSchema);

export function toPercent(transferredBytes: number, totalBytes: number): number | null {
  if (totalBytes <= 0) return null;
  return Math.max(0, Math.min(100, Math.floor((transferredBytes / totalBytes) * 100)));
}

export function createInitialUpdateStatus(currentVersion: string): AppUpdateStatusDto {
  return {
    status: 'idle',
    currentVersion,
    availableVersion: null,
    notes: null,
    canAutoInstall: false,
    progress: null,
    transferredBytes: null,
    totalBytes: null,
    installStage: null,
    error: null,
  };
}

export function createClearedProgressPatch(): Partial<AppUpdateStatusDto> {
  return {
    progress: null,
    transferredBytes: null,
    totalBytes: null,
    installStage: null,
  };
}

export async function fetchVerifiedLatestRelease(params: {
  readonly target: ReleaseTarget;
  readonly updateServerUrl: string;
  readonly publicKeys?: readonly string[];
  readonly fetchImpl?: typeof fetch;
  readonly logger: LoggerPort;
}): Promise<{
  readonly response: LatestReleaseResponse;
  readonly manifest: ReleaseManifest;
} | null> {
  const fetchFn = params.fetchImpl ?? fetch;
  const base = params.updateServerUrl.replace(/\/+$/, '');
  const resp = await fetchFn(
    `${base}/v1/releases/latest?target=${encodeURIComponent(params.target)}`,
    {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (resp.status === 404) {
    return null;
  }
  if (!resp.ok) {
    throw new Error(`Release check failed with HTTP ${String(resp.status)}`);
  }

  const parsedEnv = LatestReleaseEnvelopeSchema.safeParse(await resp.json());
  if (!parsedEnv.success || !parsedEnv.data.ok) {
    throw new Error('Malformed latest release envelope');
  }
  const payload = parsedEnv.data.value;
  const publicKeys = params.publicKeys ?? BUILTIN_RELEASE_PUBLIC_KEYS;
  if (!verifyManifestSignature(payload.manifestRaw, payload.signature, publicKeys)) {
    params.logger.warn('rejected release manifest with invalid Ed25519 signature');
    return null;
  }
  const parsedManifest = ReleaseManifestSchema.safeParse(JSON.parse(payload.manifestRaw));
  if (!parsedManifest.success) {
    params.logger.warn('rejected malformed release manifest');
    return null;
  }
  return { response: payload, manifest: parsedManifest.data };
}
