import { DEFAULT_GATE_TIMINGS } from '@clipopo/site-specs';

export interface CaptureNetworkRequestStartEvent {
  readonly id: number;
  readonly url: string;
  readonly method: string;
  readonly resourceType: string;
  readonly timestampMs: number;
}

export interface CaptureNetworkResponseHeadersEvent {
  readonly id: number;
  readonly url: string;
  readonly statusCode: number;
  readonly contentType: string;
  readonly contentLength?: number;
  readonly timestampMs: number;
}

export interface CaptureNetworkRequestEndEvent {
  readonly id: number;
  readonly url: string;
  readonly timestampMs: number;
}

export interface CaptureNetworkLifecycleObserver {
  onRequestStart?(event: CaptureNetworkRequestStartEvent): void;
  onResponseHeaders?(event: CaptureNetworkResponseHeadersEvent): void;
  onRequestEnd?(event: CaptureNetworkRequestEndEvent): void;
}

const CRITICAL_RESOURCE_TYPES = new Set([
  'mainFrame',
  'subFrame',
  'document',
  'script',
  'stylesheet',
  'xhr',
  'fetch',
]);

const NOISE_HOST_SUFFIXES = [
  'google-analytics.com',
  'googletagmanager.com',
  'doubleclick.net',
  'sentry.io',
  'clarity.ms',
  'hm.baidu.com',
  'plausible.io',
  'mixpanel.com',
  'segment.io',
  'datadoghq.com',
] as const;

const NOISE_URL_PATTERNS: readonly RegExp[] = [
  /\/cdn-cgi\/rum(?:[/?#]|$)/i,
  /\/cdn-cgi\/challenge-platform\/h\//i,
  /\/client_event\.json(?:[?#]|$)/i,
  /\/live_pipeline\//i,
  /\/(?:telemetry|analytics|beacon|heartbeat)(?:[/?#]|$)/i,
  /\/collect(?:[/?#]|$)/i,
  /[?&]transport=polling(?:&|$)/i,
];

const POST_BEACON_PATH_RE =
  /\/(?:event|events|track|stat|stats|report|reports|impression|impressions|log|logs|metrics)(?:[/?#]|$)/i;

const EXEMPT_CONTENT_TYPE_PREFIXES = [
  'text/event-stream',
  'audio/',
  'video/',
  'image/',
  'font/',
  'multipart/x-mixed-replace',
] as const;

export interface NetworkActivitySnapshot {
  readonly activeCriticalCount: number;
  readonly networkQuietForMs: number;
  readonly noNewCriticalRequestForMs: number;
  readonly totalCriticalRequests: number;
  readonly exemptedCount: number;
  readonly exemptedStaleCount: number;
}

export interface NetworkActivityTracker extends CaptureNetworkLifecycleObserver {
  getSnapshot(): NetworkActivitySnapshot;
  resetEpoch(): void;
}

interface TrackedRequest {
  readonly id: number;
  readonly method: string;
  readonly resourceType: string;
  readonly startedAtMs: number;
  readonly prevLastStartMs: number;
  readonly prevLastActivityMs: number;
}

function isXhrLike(resourceType: string): boolean {
  return resourceType === 'xhr' || resourceType === 'fetch';
}

function isNoiseRequestUrl(rawUrl: string, method: string, resourceType: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (NOISE_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))) {
    return true;
  }
  const pathWithQuery = `${parsed.pathname}${parsed.search}`;
  if (NOISE_URL_PATTERNS.some((re) => re.test(pathWithQuery))) {
    return true;
  }
  if (isXhrLike(resourceType) && method.toUpperCase() === 'POST') {
    return POST_BEACON_PATH_RE.test(parsed.pathname);
  }
  return false;
}

export function isCriticalCaptureRequest(
  url: string,
  method: string,
  resourceType: string,
): boolean {
  if (!CRITICAL_RESOURCE_TYPES.has(resourceType)) {
    return false;
  }
  return !isNoiseRequestUrl(url, method, resourceType);
}

function isExemptResponse(
  entry: TrackedRequest,
  contentType: string,
  statusCode: number,
  contentLength?: number,
): boolean {
  const mime = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (EXEMPT_CONTENT_TYPE_PREFIXES.some((prefix) => mime.startsWith(prefix))) {
    return true;
  }
  if (!isXhrLike(entry.resourceType)) {
    return false;
  }
  if (statusCode === 204) {
    return true;
  }
  if (
    entry.method.toUpperCase() === 'POST' &&
    contentLength !== undefined &&
    contentLength <= 64 &&
    !mime.includes('json')
  ) {
    return true;
  }
  return false;
}

export function createNetworkActivityTracker(options?: {
  readonly nowMs?: () => number;
  readonly staleExemptMs?: number;
}): NetworkActivityTracker {
  const nowMs = options?.nowMs ?? (() => Date.now());
  const staleExemptMs = options?.staleExemptMs ?? DEFAULT_GATE_TIMINGS.staleRequestExemptMs;

  const inflight = new Map<number, TrackedRequest>();
  const exemptedIds = new Set<number>();
  let epochMs = nowMs();
  let lastCriticalStartMs = epochMs;
  let lastCriticalActivityMs = epochMs;
  let latestStartId: number | null = null;
  let totalCriticalRequests = 0;
  let exemptedCount = 0;
  let exemptedStaleCount = 0;

  const pruneStale = (now: number): void => {
    for (const [id, entry] of inflight) {
      if (now - entry.startedAtMs < staleExemptMs) continue;
      inflight.delete(id);
      exemptedIds.add(id);
      exemptedStaleCount += 1;
      if (latestStartId === id) {
        lastCriticalStartMs = entry.prevLastStartMs;
        lastCriticalActivityMs = entry.prevLastActivityMs;
        latestStartId = null;
      }
    }
  };

  return {
    onRequestStart(event: CaptureNetworkRequestStartEvent): void {
      if (!isCriticalCaptureRequest(event.url, event.method, event.resourceType)) {
        exemptedCount += 1;
        return;
      }
      const ts = event.timestampMs || nowMs();
      const entry: TrackedRequest = {
        id: event.id,
        method: event.method,
        resourceType: event.resourceType,
        startedAtMs: ts,
        prevLastStartMs: lastCriticalStartMs,
        prevLastActivityMs: lastCriticalActivityMs,
      };
      inflight.set(event.id, entry);
      lastCriticalStartMs = Math.max(lastCriticalStartMs, ts);
      lastCriticalActivityMs = Math.max(lastCriticalActivityMs, ts);
      latestStartId = event.id;
      totalCriticalRequests += 1;
    },

    onResponseHeaders(event: CaptureNetworkResponseHeadersEvent): void {
      const entry = inflight.get(event.id);
      if (!entry) return;
      if (!isExemptResponse(entry, event.contentType, event.statusCode, event.contentLength)) {
        return;
      }
      inflight.delete(event.id);
      exemptedIds.add(event.id);
      exemptedCount += 1;
      if (latestStartId === event.id) {
        lastCriticalStartMs = entry.prevLastStartMs;
        lastCriticalActivityMs = entry.prevLastActivityMs;
        latestStartId = null;
      }
    },

    onRequestEnd(event: CaptureNetworkRequestEndEvent): void {
      if (exemptedIds.delete(event.id)) {
        return;
      }
      const entry = inflight.get(event.id);
      if (!entry) return;
      inflight.delete(event.id);
      const ts = event.timestampMs || nowMs();
      if (ts - entry.startedAtMs >= staleExemptMs) {
        exemptedStaleCount += 1;
        return;
      }
      lastCriticalActivityMs = Math.max(lastCriticalActivityMs, ts);
    },

    getSnapshot(): NetworkActivitySnapshot {
      const now = nowMs();
      pruneStale(now);
      const activeCriticalCount = inflight.size;
      const baselineStart = Math.max(epochMs, lastCriticalStartMs);
      const baselineActivity = Math.max(epochMs, lastCriticalStartMs, lastCriticalActivityMs);
      return {
        activeCriticalCount,
        networkQuietForMs: activeCriticalCount > 0 ? 0 : Math.max(0, now - baselineActivity),
        noNewCriticalRequestForMs: Math.max(0, now - baselineStart),
        totalCriticalRequests,
        exemptedCount,
        exemptedStaleCount,
      };
    },

    resetEpoch(): void {
      inflight.clear();
      exemptedIds.clear();
      epochMs = nowMs();
      lastCriticalStartMs = epochMs;
      lastCriticalActivityMs = epochMs;
      latestStartId = null;
    },
  };
}
