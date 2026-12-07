export type BlobHash = string & { readonly __brand: 'BlobHash' };

export interface BlobDescriptor {
  readonly hash: BlobHash;
  readonly byteSize: number;
  readonly mimeType: string;
  readonly thumbnailHash?: BlobHash;
}

export interface BlobPathSource {
  readonly kind: 'file_path';
  readonly path: string;
  readonly mimeType?: string;
}

export interface BlobStreamSource {
  readonly kind: 'byte_stream';
  readonly stream: AsyncIterable<Uint8Array>;
  readonly mimeType: string;
}

export type BlobIngestSource = BlobPathSource | BlobStreamSource;
