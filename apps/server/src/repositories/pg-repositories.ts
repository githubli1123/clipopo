import type { ServerDb } from '../db/client.js';
import { PgAuthRepository } from './pg-auth-repository.js';
import { PgBlobRepository } from './pg-blob-repository.js';
import { PgDocumentRepository } from './pg-document-repository.js';
import type { ServerRepositories } from './types.js';

export function createPgRepositories(db: ServerDb): ServerRepositories {
  return {
    auth: new PgAuthRepository(db),
    documents: new PgDocumentRepository(db),
    blobs: new PgBlobRepository(db),
  };
}
