import { AppException, throwAppError, toAppException } from '@clipopo/shared';
import type { ClockPort, LoggerPort } from './ports.js';
import { cacheRemoteDocAssets } from './sync-assets.js';
import type {
  SyncBlobStorePort,
  SyncCloudClientPort,
  SyncLocalStorePort,
  SyncMirrorPort,
  SyncRunSummary,
  SyncSession,
  SyncStatusSnapshot,
} from './sync-ports.js';

const SITE_SPECS_REFRESH_INTERVAL_MS = 10 * 60 * 1000;
const IDLE: SyncStatusSnapshot = {
  state: 'idle',
  lastSyncedAt: null,
  lastError: null,
  lastErrorCode: null,
};

const defaultClock: ClockPort = {
  nowIso: () => new Date().toISOString(),
  nowMs: () => Date.now(),
};

export interface CoreSyncEngineDeps<TDocument> {
  readonly localStore: SyncLocalStorePort<TDocument>;
  readonly blobStore: SyncBlobStorePort;
  readonly cloudClient: SyncCloudClientPort;
  readonly logger: LoggerPort;
  readonly mirror?: SyncMirrorPort<TDocument>;
  readonly clock?: ClockPort;
}

// The document is already committed. A failed export must not roll back sync progress.
export async function mirrorCommittedDocument<TDocument extends { readonly id: string }>(
  mirror: SyncMirrorPort<TDocument> | undefined,
  doc: TDocument,
  logger: LoggerPort,
): Promise<void> {
  try {
    await mirror?.syncDocument(doc);
  } catch (error) {
    logger.warn('document saved but markdown mirror failed', { docId: doc.id, error });
  }
}

export function isCurrentSyncSession(current: SyncSession | null, session: SyncSession): boolean {
  return (
    current?.user.id === session.user.id &&
    current.serverUrl === session.serverUrl &&
    current.device.id === session.device.id &&
    current.accessToken === session.accessToken
  );
}

export class CoreSyncEngine<TDocument extends { readonly id: string }> {
  private readonly clock: ClockPort;
  private tail: Promise<SyncRunSummary | void> = Promise.resolve();
  private pending: Promise<SyncRunSummary> | null = null;
  private lastSpecsRefresh?: { serverUrl: string; time: number };
  private status: SyncStatusSnapshot = IDLE;
  private statusScope?: SyncLocalStorePort<TDocument>['workspaceSignal'];

  constructor(private readonly deps: CoreSyncEngineDeps<TDocument>) {
    this.clock = deps.clock ?? defaultClock;
  }

  getStatus(): SyncStatusSnapshot {
    return this.statusScope?.aborted ? IDLE : this.status;
  }

  syncNow(reason: string): Promise<SyncRunSummary> {
    // A write acknowledged during an in-flight pull needs a newer read. Share only
    // a pull that hasn't started, and let each caller await its own read.
    if (this.pending) return this.pending;
    const start = () => {
      this.pending = null;
      return this.executeOnce(reason);
    };
    this.pending = this.tail.then(start, start);
    this.tail = this.pending;
    return this.pending;
  }

  private async executeOnce(reason: string): Promise<SyncRunSummary> {
    const { localStore, cloudClient, logger, mirror } = this.deps;
    const session = localStore.getAuthSession();
    if (!session) {
      this.status = IDLE;
      return { status: 'unauthenticated', pulled: 0 };
    }

    const scope = localStore.workspaceSignal;
    const active = () =>
      !scope.aborted && isCurrentSyncSession(localStore.getAuthSession(), session);
    const assertActive = () => {
      if (!active()) throw new Error('Workspace changed during sync');
    };
    this.status = { ...this.getStatus(), state: 'syncing' };
    this.statusScope = scope;
    let pulled = 0;
    try {
      await this.maybeRefreshSiteSpecs(session, assertActive);
      assertActive();
      let cursor = localStore.getSyncCursor();
      for (;;) {
        const page = await cloudClient.pullSync(session, cursor, 100);
        assertActive();
        if (!page.ok) throw toAppException(page.error);

        for (const remote of page.value.docs) {
          if (remote.userId !== session.user.id) {
            throwAppError('FORBIDDEN', '无法同步其他账号的文档');
          }
          const recovered = await cacheRemoteDocAssets(this.deps, session, remote, assertActive);
          assertActive();
          const { doc, applied } = localStore.applyRemoteDocument(remote, session.user.id);
          if (!applied && !recovered) continue;
          if (applied) pulled += 1;
          await mirrorCommittedDocument(mirror, doc, logger);
          assertActive();
        }
        cursor = page.value.nextCursor;
        localStore.setSyncCursor(cursor);
        if (!page.value.hasMore) break;
      }

      this.status = { ...IDLE, lastSyncedAt: this.clock.nowIso() };
      logger.info('sync completed', { reason, pulled });
      return { status: 'ok', pulled };
    } catch (error: unknown) {
      if (!active()) {
        this.status = IDLE;
        return { status: 'unauthenticated', pulled: 0 };
      }
      const message = error instanceof Error ? error.message : String(error);
      const errorCode = error instanceof AppException ? error.code : 'INTERNAL_ERROR';
      if (errorCode === 'UNAUTHORIZED') {
        localStore.setAuthSession(null);
        this.statusScope = localStore.workspaceSignal;
        this.status = IDLE;
      }
      this.status = {
        ...this.status,
        state: 'error',
        lastError: message,
        lastErrorCode: errorCode,
      };
      logger.warn('sync failed', { reason, errorCode, message });
      return {
        status: errorCode === 'UNAUTHORIZED' ? 'unauthenticated' : 'error',
        pulled,
        errorCode,
        error: message,
      };
    }
  }

  private async maybeRefreshSiteSpecs(
    session: SyncSession,
    assertActive: () => void,
  ): Promise<void> {
    const { localStore, cloudClient, logger } = this.deps;
    if (
      this.lastSpecsRefresh?.serverUrl === session.serverUrl &&
      this.clock.nowMs() - this.lastSpecsRefresh.time < SITE_SPECS_REFRESH_INTERVAL_MS &&
      localStore.getCachedSiteSpecs()
    )
      return;

    const res = await cloudClient.getSiteSpecs(session);
    assertActive();
    if (!res.ok) {
      if (res.error.code === 'UNAUTHORIZED') throw toAppException(res.error);
      logger.warn('failed to refresh site specs', { message: res.error.message });
      return;
    }
    localStore.setCachedSiteSpecs({ version: res.value.version, specs: res.value.specs });
    this.lastSpecsRefresh = { serverUrl: session.serverUrl, time: this.clock.nowMs() };
  }
}
