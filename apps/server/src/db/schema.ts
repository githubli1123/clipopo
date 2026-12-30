import type {
  AiService,
  CleanResult,
  ClipJobCheckpoint,
  ClipTraceRecord,
  DocumentBodySnapshot,
  MediaAsset,
} from '@clipopo/shared';
import { sql } from 'drizzle-orm';
import {
  check,
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export type OkCleanResult = Extract<CleanResult, { status: 'ok' }> & {
  readonly finalUrl?: string;
};

export const users = pgTable('users', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  syncSeq: bigint('sync_seq', { mode: 'number' }).notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const devices = pgTable(
  'devices',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    platform: text('platform').notNull(),
    runnerEnabled: boolean('runner_enabled').notNull().default(true),
    runnerOrder: integer('runner_order'),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('devices_user_id_idx').on(table.userId)],
);

export const documents = pgTable(
  'documents',
  {
    id: text('id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    title: text('title').notNull(),
    contentMd: text('content_md').notNull(),
    folderPath: text('folder_path'),
    tags: jsonb('tags').$type<string[]>().notNull().default([]),
    sourceUrl: text('source_url'),
    author: text('author'),
    publishedAt: text('published_at'),
    clipRule: text('clip_rule'),
    wordCount: integer('word_count').notNull().default(0),
    assetHashes: jsonb('asset_hashes').$type<string[]>().notNull().default([]),
    mediaManifest: jsonb('media_manifest').$type<MediaAsset[]>().notNull().default([]),
    previousSnapshot: jsonb('previous_snapshot').$type<DocumentBodySnapshot | null>(),
    version: integer('version').notNull().default(1),
    syncSeq: bigint('sync_seq', { mode: 'number' }).notNull(),
    lastMutationId: text('last_mutation_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.id] }),
    index('documents_user_sync_seq_idx').on(table.userId, table.syncSeq),
    index('documents_user_source_url_idx').on(table.userId, table.sourceUrl),
  ],
);

export const blobs = pgTable(
  'blobs',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    hash: text('hash').notNull(),
    byteSize: integer('byte_size').notNull(),
    mimeType: text('mime_type').notNull(),
    storageKey: text('storage_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.hash] })],
);

export const clipJobs = pgTable(
  'clip_jobs',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    url: text('url').notNull(),
    canonicalUrl: text('canonical_url').notNull(),
    pool: text('pool').notNull(),
    targetRunner: text('target_runner').notNull().default('auto'),
    targetDeviceId: text('target_device_id'),
    overwriteDocId: text('overwrite_doc_id'),
    folderPath: text('folder_path'),
    customInstruction: text('custom_instruction'),
    status: text('status').notNull().default('queued'),
    leaseId: text('lease_id'),
    leaseOwnerId: text('lease_owner_id'),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
    humanTakeover: boolean('human_takeover').notNull().default(false),
    failedDeviceIds: jsonb('failed_device_ids').$type<string[]>().notNull().default([]),
    cleanedResult: jsonb('cleaned_result').$type<OkCleanResult | null>(),
    degradedReasons: jsonb('degraded_reasons').$type<string[]>().notNull().default([]),
    docId: text('doc_id'),
    gateReason: text('gate_reason'),
    failedStage: text('failed_stage'),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('clip_jobs_user_canonical_idx').on(table.userId, table.canonicalUrl),
    index('clip_jobs_status_pool_created_idx').on(table.status, table.pool, table.createdAt),
    index('clip_jobs_user_status_idx').on(table.userId, table.status),
  ],
);

export const clipJobCheckpoints = pgTable(
  'clip_job_checkpoints',
  {
    jobId: text('job_id')
      .notNull()
      .references(() => clipJobs.id, { onDelete: 'cascade' }),
    stepKey: text('step_key').notNull(),
    stepName: text('step_name').notNull(),
    mediaId: text('media_id'),
    checkpoint: jsonb('checkpoint').$type<ClipJobCheckpoint>().notNull(),
    storageKey: text('storage_key'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.jobId, table.stepKey] })],
);

export const siteEgressPolicies = pgTable(
  'site_egress_policies',
  {
    id: text('id').primaryKey(),
    hostPattern: text('host_pattern').notNull(),
    pool: text('pool').notNull().default('article'),
    mode: text('mode').notNull().default('direct'),
    proxyGroup: text('proxy_group'),
    enabled: boolean('enabled').notNull().default(true),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex('site_egress_policies_host_pool_idx').on(table.hostPattern, table.pool)],
);

export const clipFailureReports = pgTable(
  'clip_failure_reports',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    deviceId: text('device_id'),
    clientReportId: text('client_report_id').notNull(),
    fingerprint: text('fingerprint').notNull(),
    taskKind: text('task_kind').notNull(),
    outcome: text('outcome').notNull(),
    domain: text('domain').notNull(),
    sanitizedUrl: text('sanitized_url').notNull(),
    failedStage: text('failed_stage').notNull(),
    errorCode: text('error_code').notNull(),
    errorMessage: text('error_message').notNull(),
    degradedReasons: jsonb('degraded_reasons').$type<string[]>().notNull().default([]),
    clipRule: text('clip_rule'),
    platform: text('platform').notNull(),
    appVersion: text('app_version').notNull(),
    traceSummary: jsonb('trace_summary').$type<ClipTraceRecord>().notNull(),
    payloadHash: text('payload_hash'),
    payloadBytes: integer('payload_bytes').notNull().default(0),
    payloadStorageKey: text('payload_storage_key'),
    occurrenceCount: integer('occurrence_count').notNull().default(1),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).defaultNow().notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('clip_failure_reports_user_client_idx').on(table.userId, table.clientReportId),
    index('clip_failure_reports_user_fp_seen_idx').on(
      table.userId,
      table.fingerprint,
      table.lastSeenAt,
    ),
    index('clip_failure_reports_domain_seen_idx').on(table.domain, table.lastSeenAt),
    index('clip_failure_reports_last_seen_idx').on(table.lastSeenAt),
  ],
);

export const mobilePushSubscriptions = pgTable('mobile_push_subscriptions', {
  deviceId: text('device_id')
    .primaryKey()
    .references(() => devices.id, { onDelete: 'cascade' }),
  token: text('token').notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
});

export const mobilePushQueue = pgTable(
  'mobile_push_queue',
  {
    deviceId: text('device_id')
      .notNull()
      .references(() => mobilePushSubscriptions.deviceId, { onDelete: 'cascade' }),
    jobId: text('job_id')
      .notNull()
      .references(() => clipJobs.id, { onDelete: 'cascade' }),
    status: text('status').notNull(),
    ticketId: text('ticket_id'),
    dueAt: timestamp('due_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.deviceId, table.jobId] }),
    index('mobile_push_due_idx').on(table.dueAt),
    index('mobile_push_job_idx').on(table.jobId),
  ],
);

export const creditAccounts = pgTable(
  'credit_accounts',
  {
    userId: text('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    granted: integer('granted').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [check('grant_nonnegative', sql`${t.granted} >= 0`)],
);

export const creditLedger = pgTable(
  'credit_ledger',
  {
    jobId: text('job_id')
      .notNull()
      .references(() => clipJobs.id, { onDelete: 'cascade' }),
    stepKey: text('step_key').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => creditAccounts.userId, { onDelete: 'cascade' }),
    attemptId: text('attempt_id').notNull(),
    inputHash: text('input_hash').notNull(),
    service: text('service').$type<AiService>().notNull(),
    state: text('state').$type<'reserved' | 'settled' | 'released'>().notNull(),
    estimated: integer('estimated').notNull(),
    consumed: integer('consumed').notNull().default(0),
    usage: integer('usage'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    deadline: timestamp('deadline', { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.jobId, t.stepKey] }),
    index('credit_ledger_user_idx').on(t.userId),
    index('credit_ledger_due_idx')
      .on(t.deadline)
      .where(sql`${t.state} = 'reserved'`),
    check(
      'credit_ledger_values',
      sql`${t.estimated} > 0 AND ${t.consumed} BETWEEN 0 AND ${t.estimated} AND
    ((${t.state} IN ('reserved','released') AND ${t.consumed} = 0 AND ${t.usage} IS NULL)
    OR (${t.state} = 'settled' AND ${t.usage} IS NOT NULL AND ((${t.usage} > 0 AND ${t.consumed} > 0) OR (${t.usage} = 0 AND ${t.consumed} = 0))))`,
    ),
  ],
);
