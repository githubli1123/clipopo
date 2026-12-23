import type { ClipTraceRecord, MediaAsset } from '@clipopo/shared';
import {
  bigint,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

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
    tags: jsonb('tags').$type<string[]>().notNull().default([]),
    sourceUrl: text('source_url'),
    author: text('author'),
    publishedAt: text('published_at'),
    clipRule: text('clip_rule'),
    wordCount: integer('word_count').notNull().default(0),
    assetHashes: jsonb('asset_hashes').$type<string[]>().notNull().default([]),
    mediaManifest: jsonb('media_manifest').$type<MediaAsset[]>().notNull().default([]),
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
