import { protocol } from 'electron';
import {
  CLIPOPO_BLOB_SCHEME,
  handleBlobProtocolRequest,
  type BlobProtocolHandlerOptions,
} from './blob-protocol-handler.js';
import type { CasBlobStore } from './cas-blob-store.js';

export { CLIPOPO_BLOB_SCHEME };

export function registerBlobSchemePrivileges(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: CLIPOPO_BLOB_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
      },
    },
  ]);
}

export function registerBlobProtocolHandler(
  casStore: CasBlobStore,
  options?: BlobProtocolHandlerOptions,
): void {
  protocol.handle(CLIPOPO_BLOB_SCHEME, (request) =>
    handleBlobProtocolRequest(casStore, request, options),
  );
}
