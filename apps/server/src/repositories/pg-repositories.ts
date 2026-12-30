import type { ServerDb } from '../db/client.js';
import { PgAuthRepository } from './pg-auth-repository.js';
import { PgBlobRepository } from './pg-blob-repository.js';
import { PgClipJobRepository } from './pg-clip-job-repository.js';
import { PgDiagnosticsRepository } from './pg-diagnostics-repository.js';
import { PgDocumentRepository } from './pg-document-repository.js';
import { PgMobilePushRepository } from './pg-mobile-push.js';
import type { ServerRepositories } from './types.js';

export function createPgRepositories(db: ServerDb): ServerRepositories {
  return {
    auth: new PgAuthRepository(db),
    mobilePush: new PgMobilePushRepository(db),
    documents: new PgDocumentRepository(db),
    blobs: new PgBlobRepository(db),
    clipJobs: new PgClipJobRepository(db),
    diagnostics: new PgDiagnosticsRepository(db),
  };
}
