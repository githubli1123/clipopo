import type { TestLocalStore } from './db/test-local-store.js';
import type { DocumentWriter } from './document-mutations.js';

export function testDocumentWriter(store: TestLocalStore): DocumentWriter {
  return {
    create: (input) => Promise.resolve(store.createDocument(input)),
    update: (id, change) => Promise.resolve(store.updateDocumentAtomic(id, change)),
  };
}
