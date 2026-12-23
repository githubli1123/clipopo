import type {
  CloudDiagnosticOutcome,
  CloudDiagnosticTaskKind,
  DevicePlatform,
} from '@clipopo/shared';
import { and, asc, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import type { ServerDb } from '../db/client.js';
import { clipFailureReports } from '../db/schema.js';
import type {
  DiagnosticsPrunePolicy,
  DiagnosticsPruneResult,
  DiagnosticsRepository,
  InsertDiagnosticReportInput,
  StoredDiagnosticReport,
} from './types.js';

type ReportRow = typeof clipFailureReports.$inferSelect;

function mapReportRow(row: ReportRow): StoredDiagnosticReport {
  return {
    id: row.id,
    userId: row.userId ?? null,
    deviceId: row.deviceId ?? null,
    clientReportId: row.clientReportId,
    fingerprint: row.fingerprint,
    taskKind: row.taskKind as CloudDiagnosticTaskKind,
    outcome: row.outcome as CloudDiagnosticOutcome,
    domain: row.domain,
    sanitizedUrl: row.sanitizedUrl,
    failedStage: row.failedStage,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    degradedReasons: row.degradedReasons,
    clipRule: row.clipRule ?? null,
    platform: row.platform as DevicePlatform,
    appVersion: row.appVersion,
    traceSummary: row.traceSummary,
    payloadHash: row.payloadHash ?? null,
    payloadBytes: row.payloadBytes,
    payloadStorageKey: row.payloadStorageKey ?? null,
    occurrenceCount: row.occurrenceCount,
    firstSeenAt: row.firstSeenAt.toISOString(),
    lastSeenAt: row.lastSeenAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

export class PgDiagnosticsRepository implements DiagnosticsRepository {
  constructor(private readonly db: ServerDb) {}

  async findByClientReportId(
    userId: string,
    clientReportId: string,
  ): Promise<StoredDiagnosticReport | null> {
    const rows = await this.db
      .select()
      .from(clipFailureReports)
      .where(
        and(
          eq(clipFailureReports.userId, userId),
          eq(clipFailureReports.clientReportId, clientReportId),
        ),
      )
      .limit(1);
    const row = rows[0];
    return row ? mapReportRow(row) : null;
  }

  async findRecentByFingerprint(
    userId: string,
    fingerprint: string,
    since: Date,
  ): Promise<StoredDiagnosticReport | null> {
    const rows = await this.db
      .select()
      .from(clipFailureReports)
      .where(
        and(
          eq(clipFailureReports.userId, userId),
          eq(clipFailureReports.fingerprint, fingerprint),
          gte(clipFailureReports.lastSeenAt, since),
        ),
      )
      .orderBy(desc(clipFailureReports.lastSeenAt))
      .limit(1);
    const row = rows[0];
    return row ? mapReportRow(row) : null;
  }

  async bumpOccurrence(
    id: string,
    patch: {
      readonly lastSeenAt: Date;
      readonly errorMessage: string;
      readonly traceSummary: StoredDiagnosticReport['traceSummary'];
      readonly payloadHash?: string | null;
      readonly payloadBytes?: number;
      readonly payloadStorageKey?: string | null;
    },
  ): Promise<StoredDiagnosticReport | null> {
    const updateValues: {
      occurrenceCount: ReturnType<typeof sql<number>>;
      lastSeenAt: Date;
      errorMessage: string;
      traceSummary: StoredDiagnosticReport['traceSummary'];
      payloadHash?: string | null;
      payloadBytes?: number;
      payloadStorageKey?: string | null;
    } = {
      occurrenceCount: sql<number>`${clipFailureReports.occurrenceCount} + 1`,
      lastSeenAt: patch.lastSeenAt,
      errorMessage: patch.errorMessage,
      traceSummary: patch.traceSummary,
    };
    if (patch.payloadHash !== undefined) {
      updateValues.payloadHash = patch.payloadHash;
    }
    if (patch.payloadBytes !== undefined) {
      updateValues.payloadBytes = patch.payloadBytes;
    }
    if (patch.payloadStorageKey !== undefined) {
      updateValues.payloadStorageKey = patch.payloadStorageKey;
    }

    const rows = await this.db
      .update(clipFailureReports)
      .set(updateValues)
      .where(eq(clipFailureReports.id, id))
      .returning();
    const row = rows[0];
    return row ? mapReportRow(row) : null;
  }

  async insertReport(input: InsertDiagnosticReportInput): Promise<StoredDiagnosticReport> {
    const rows = await this.db
      .insert(clipFailureReports)
      .values({
        id: input.id,
        userId: input.userId,
        deviceId: input.deviceId,
        clientReportId: input.clientReportId,
        fingerprint: input.fingerprint,
        taskKind: input.taskKind,
        outcome: input.outcome,
        domain: input.domain,
        sanitizedUrl: input.sanitizedUrl,
        failedStage: input.failedStage,
        errorCode: input.errorCode,
        errorMessage: input.errorMessage,
        degradedReasons: [...input.degradedReasons],
        clipRule: input.clipRule,
        platform: input.platform,
        appVersion: input.appVersion,
        traceSummary: input.traceSummary,
        payloadHash: input.payloadHash,
        payloadBytes: input.payloadBytes,
        payloadStorageKey: input.payloadStorageKey,
        occurrenceCount: 1,
        firstSeenAt: input.occurredAt,
        lastSeenAt: input.occurredAt,
      })
      .returning();
    const row = rows[0];
    if (!row) {
      throw new Error('Failed to insert clip failure report');
    }
    return mapReportRow(row);
  }

  async listReports(filter: {
    readonly outcome?: CloudDiagnosticOutcome;
    readonly domain?: string;
    readonly limit: number;
  }): Promise<StoredDiagnosticReport[]> {
    const conditions = [];
    if (filter.outcome) {
      conditions.push(eq(clipFailureReports.outcome, filter.outcome));
    }
    if (filter.domain) {
      conditions.push(eq(clipFailureReports.domain, filter.domain.toLowerCase()));
    }
    const query = this.db
      .select()
      .from(clipFailureReports)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(clipFailureReports.lastSeenAt))
      .limit(filter.limit);
    const rows = await query;
    return rows.map(mapReportRow);
  }

  async getReportById(id: string): Promise<StoredDiagnosticReport | null> {
    const rows = await this.db
      .select()
      .from(clipFailureReports)
      .where(eq(clipFailureReports.id, id))
      .limit(1);
    const row = rows[0];
    return row ? mapReportRow(row) : null;
  }

  async pruneReports(policy: DiagnosticsPrunePolicy): Promise<DiagnosticsPruneResult> {
    const candidateOrphanKeys = new Set<string>();
    let deletedCount = 0;

    const expired = await this.db
      .delete(clipFailureReports)
      .where(lt(clipFailureReports.lastSeenAt, policy.cutoffDate))
      .returning({
        id: clipFailureReports.id,
        payloadStorageKey: clipFailureReports.payloadStorageKey,
      });
    deletedCount += expired.length;
    for (const row of expired) {
      if (row.payloadStorageKey) candidateOrphanKeys.add(row.payloadStorageKey);
    }

    const remaining = await this.db
      .select({
        id: clipFailureReports.id,
        payloadHash: clipFailureReports.payloadHash,
        payloadBytes: clipFailureReports.payloadBytes,
        payloadStorageKey: clipFailureReports.payloadStorageKey,
      })
      .from(clipFailureReports)
      .orderBy(asc(clipFailureReports.lastSeenAt));

    const hashRefCounts = new Map<string, number>();
    const hashBytes = new Map<string, number>();
    let totalUniqueBytes = 0;
    for (const row of remaining) {
      if (row.payloadHash && row.payloadBytes > 0) {
        const prev = hashRefCounts.get(row.payloadHash) ?? 0;
        hashRefCounts.set(row.payloadHash, prev + 1);
        if (prev === 0) {
          hashBytes.set(row.payloadHash, row.payloadBytes);
          totalUniqueBytes += row.payloadBytes;
        }
      }
    }

    const idsToDelete: string[] = [];
    let remainingCount = remaining.length;
    for (const row of remaining) {
      if (remainingCount <= policy.maxReports && totalUniqueBytes <= policy.maxTotalBytes) {
        break;
      }
      idsToDelete.push(row.id);
      remainingCount -= 1;
      if (row.payloadStorageKey) {
        candidateOrphanKeys.add(row.payloadStorageKey);
      }
      if (row.payloadHash) {
        const nextCount = (hashRefCounts.get(row.payloadHash) ?? 1) - 1;
        if (nextCount <= 0) {
          hashRefCounts.delete(row.payloadHash);
          totalUniqueBytes -= hashBytes.get(row.payloadHash) ?? 0;
        } else {
          hashRefCounts.set(row.payloadHash, nextCount);
        }
      }
    }

    if (idsToDelete.length > 0) {
      const removed = await this.db
        .delete(clipFailureReports)
        .where(inArray(clipFailureReports.id, idsToDelete))
        .returning({ id: clipFailureReports.id });
      deletedCount += removed.length;
    }

    if (candidateOrphanKeys.size === 0) {
      return { deletedReportCount: deletedCount, orphanedStorageKeys: [] };
    }

    const keysList = [...candidateOrphanKeys];
    const stillReferenced = await this.db
      .select({ payloadStorageKey: clipFailureReports.payloadStorageKey })
      .from(clipFailureReports)
      .where(inArray(clipFailureReports.payloadStorageKey, keysList));
    const stillRefSet = new Set(
      stillReferenced
        .map((r) => r.payloadStorageKey)
        .filter((k): k is string => typeof k === 'string' && k.length > 0),
    );
    const orphanedStorageKeys = keysList.filter((k) => !stillRefSet.has(k));

    return { deletedReportCount: deletedCount, orphanedStorageKeys };
  }
}
