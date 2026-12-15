import type { MediaAsset } from '@clipopo/shared';
import {
  bigint,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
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
