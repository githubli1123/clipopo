import { existsSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadEnvFile } from 'node:process';
import { z } from 'zod';

const ProxyUrlSchema = z
  .string()
  .trim()
  .url()
  .refine((raw) => {
    try {
      const p = new URL(raw).protocol;
      return p === 'http:' || p === 'https:' || p === 'socks5:' || p === 'socks5h:';
    } catch {
      return false;
    }
  }, 'Proxy URL must use http, https, or socks5 protocol');

const ServerUrlSchema = z
  .string()
  .trim()
  .url()
  .refine((raw) => {
    try {
      const p = new URL(raw).protocol;
      return p === 'http:' || p === 'https:';
    } catch {
      return false;
    }
  }, 'CLIP_SERVER_URL must use http or https protocol');

const ProxyGroupsSchema = z.record(z.string().min(1), ProxyUrlSchema);

const CloudRunnerEnvSchema = z.object({
  CLIP_SERVER_URL: ServerUrlSchema,
  CLIP_RUNNER_TOKEN: z.string().min(16, 'CLIP_RUNNER_TOKEN must be at least 16 characters'),
  CLOUD_RUNNER_OWNER_ID: z.string().trim().min(1).max(120).optional(),
  CLOUD_RUNNER_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),
  CLOUD_RUNNER_POLL_INTERVAL_MS: z.coerce.number().int().min(100).max(60_000).default(1500),
  CLOUD_RUNNER_LEASE_RENEW_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .max(60_000)
    .default(20_000),
  CLOUD_RUNNER_CAPTURE_TIMEOUT_MS: z.coerce.number().int().min(3000).max(180_000).default(45_000),
  CLOUD_RUNNER_MEDIA_TIMEOUT_MS: z.coerce.number().int().min(3000).max(180_000).default(60_000),
  CLOUD_RUNNER_SCRATCH_DIR: z.string().trim().min(1).optional(),
  CLOUD_RUNNER_FAILED_SCRATCH_TTL_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .max(86_400_000)
    .default(15 * 60_000),
  CLOUD_RUNNER_MAX_JOBS_PER_BROWSER: z.coerce.number().int().min(1).max(500).default(50),
  CLOUD_RUNNER_CHROMIUM_PATH: z.string().trim().min(1).optional(),
  CLOUD_RUNNER_PROXY_URL: ProxyUrlSchema.optional(),
  CLOUD_RUNNER_PROXY_GROUPS_JSON: z.string().trim().min(2).optional(),
  CLOUD_RUNNER_HEARTBEAT_FILE: z.string().trim().min(1).optional(),
});

export interface CloudRunnerEnv {
  readonly serverUrl: string;
  readonly runnerToken: string;
  readonly ownerId: string;
  readonly concurrency: number;
  readonly pollIntervalMs: number;
  readonly leaseRenewIntervalMs: number;
  readonly captureTimeoutMs: number;
  readonly mediaTimeoutMs: number;
  readonly scratchDir: string;
  readonly failedScratchTtlMs: number;
  readonly maxJobsPerBrowser: number;
  readonly chromiumExecutablePath: string | undefined;
  readonly defaultProxyUrl: string | undefined;
  readonly proxyGroups: Readonly<Record<string, string>>;
  readonly heartbeatFile: string;
}

function emptyToUndefined(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function normalizeOwnerId(raw: string | undefined): string {
  const base = raw?.trim() || `cloud:${hostname()}`;
  const cleaned = base.replace(/[^A-Za-z0-9:._-]/g, '-').slice(0, 120);
  return cleaned.startsWith('cloud:') ? cleaned : `cloud:${cleaned}`;
}

export function loadDotEnvFiles(baseDir: string = import.meta.dirname): void {
  const candidates = [resolve(baseDir, '..', '.env'), resolve(baseDir, '..', '..', '..', '.env')];
  for (const filePath of candidates) {
    if (existsSync(filePath)) {
      loadEnvFile(filePath);
    }
  }
}

export function loadCloudRunnerEnv(
  rawEnv: Readonly<Record<string, string | undefined>> = process.env,
): CloudRunnerEnv {
  const parsed = CloudRunnerEnvSchema.parse({
    CLIP_SERVER_URL: emptyToUndefined(rawEnv['CLIP_SERVER_URL']),
    CLIP_RUNNER_TOKEN: emptyToUndefined(rawEnv['CLIP_RUNNER_TOKEN']),
    CLOUD_RUNNER_OWNER_ID: emptyToUndefined(rawEnv['CLOUD_RUNNER_OWNER_ID']),
    CLOUD_RUNNER_CONCURRENCY: emptyToUndefined(rawEnv['CLOUD_RUNNER_CONCURRENCY']),
    CLOUD_RUNNER_POLL_INTERVAL_MS: emptyToUndefined(rawEnv['CLOUD_RUNNER_POLL_INTERVAL_MS']),
    CLOUD_RUNNER_LEASE_RENEW_INTERVAL_MS: emptyToUndefined(
      rawEnv['CLOUD_RUNNER_LEASE_RENEW_INTERVAL_MS'],
    ),
    CLOUD_RUNNER_CAPTURE_TIMEOUT_MS: emptyToUndefined(rawEnv['CLOUD_RUNNER_CAPTURE_TIMEOUT_MS']),
    CLOUD_RUNNER_MEDIA_TIMEOUT_MS: emptyToUndefined(rawEnv['CLOUD_RUNNER_MEDIA_TIMEOUT_MS']),
    CLOUD_RUNNER_SCRATCH_DIR: emptyToUndefined(rawEnv['CLOUD_RUNNER_SCRATCH_DIR']),
    CLOUD_RUNNER_FAILED_SCRATCH_TTL_MS: emptyToUndefined(
      rawEnv['CLOUD_RUNNER_FAILED_SCRATCH_TTL_MS'],
    ),
    CLOUD_RUNNER_MAX_JOBS_PER_BROWSER: emptyToUndefined(
      rawEnv['CLOUD_RUNNER_MAX_JOBS_PER_BROWSER'],
    ),
    CLOUD_RUNNER_CHROMIUM_PATH: emptyToUndefined(rawEnv['CLOUD_RUNNER_CHROMIUM_PATH']),
    CLOUD_RUNNER_PROXY_URL: emptyToUndefined(rawEnv['CLOUD_RUNNER_PROXY_URL']),
    CLOUD_RUNNER_PROXY_GROUPS_JSON: emptyToUndefined(rawEnv['CLOUD_RUNNER_PROXY_GROUPS_JSON']),
    CLOUD_RUNNER_HEARTBEAT_FILE: emptyToUndefined(rawEnv['CLOUD_RUNNER_HEARTBEAT_FILE']),
  });

  const proxyGroups: Record<string, string> = parsed.CLOUD_RUNNER_PROXY_GROUPS_JSON
    ? ProxyGroupsSchema.parse(JSON.parse(parsed.CLOUD_RUNNER_PROXY_GROUPS_JSON))
    : {};
  const scratchDir = parsed.CLOUD_RUNNER_SCRATCH_DIR ?? join(tmpdir(), 'clipopo-cloud-runner');

  return {
    serverUrl: parsed.CLIP_SERVER_URL.replace(/\/+$/, ''),
    runnerToken: parsed.CLIP_RUNNER_TOKEN,
    ownerId: normalizeOwnerId(parsed.CLOUD_RUNNER_OWNER_ID),
    concurrency: parsed.CLOUD_RUNNER_CONCURRENCY,
    pollIntervalMs: parsed.CLOUD_RUNNER_POLL_INTERVAL_MS,
    leaseRenewIntervalMs: parsed.CLOUD_RUNNER_LEASE_RENEW_INTERVAL_MS,
    captureTimeoutMs: parsed.CLOUD_RUNNER_CAPTURE_TIMEOUT_MS,
    mediaTimeoutMs: parsed.CLOUD_RUNNER_MEDIA_TIMEOUT_MS,
    scratchDir,
    failedScratchTtlMs: parsed.CLOUD_RUNNER_FAILED_SCRATCH_TTL_MS,
    maxJobsPerBrowser: parsed.CLOUD_RUNNER_MAX_JOBS_PER_BROWSER,
    chromiumExecutablePath: parsed.CLOUD_RUNNER_CHROMIUM_PATH,
    defaultProxyUrl: parsed.CLOUD_RUNNER_PROXY_URL,
    proxyGroups,
    heartbeatFile: parsed.CLOUD_RUNNER_HEARTBEAT_FILE ?? join(scratchDir, 'runner-heartbeat.json'),
  };
}
