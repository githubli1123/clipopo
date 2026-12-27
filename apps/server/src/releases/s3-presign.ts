import { createHash, createHmac } from 'node:crypto';

export interface PresignS3GetInput {
  readonly endpoint: string;
  readonly bucket: string;
  readonly region: string;
  readonly key: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly expiresInSeconds: number;
  readonly forcePathStyle?: boolean;
  readonly now?: Date;
}

function rfc3986Encode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function encodeObjectKey(key: string): string {
  return key.split('/').map(rfc3986Encode).join('/');
}

function formatAmzDate(date: Date): { readonly amzDate: string; readonly dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return {
    amzDate: iso,
    dateStamp: iso.slice(0, 8),
  };
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function sha256Hex(data: string): string {
  return createHash('sha256').update(data, 'utf8').digest('hex');
}

function deriveSigningKey(
  secretAccessKey: string,
  dateStamp: string,
  region: string,
  service: string,
): Buffer {
  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  return hmacSha256(kService, 'aws4_request');
}

/**
 * Generate an AWS SigV4 query-presigned GET URL compatible with Tencent COS
 * (virtual-hosted style by default, UNSIGNED-PAYLOAD).
 */
export function presignS3GetUrl(input: PresignS3GetInput): string {
  const endpointUrl = new URL(input.endpoint);
  const normalizedKey = input.key.replace(/^\/+/, '');
  const encodedKey = encodeObjectKey(normalizedKey);
  const forcePathStyle = input.forcePathStyle ?? false;

  const host = forcePathStyle ? endpointUrl.host : `${input.bucket}.${endpointUrl.host}`;
  const canonicalUri = forcePathStyle
    ? `/${rfc3986Encode(input.bucket)}/${encodedKey}`
    : `/${encodedKey}`;

  const { amzDate, dateStamp } = formatAmzDate(input.now ?? new Date());
  const expires = Math.max(1, Math.min(604_800, Math.floor(input.expiresInSeconds)));
  const credentialScope = `${dateStamp}/${input.region}/s3/aws4_request`;

  const queryParams: [string, string][] = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${input.accessKeyId}/${credentialScope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(expires)],
    ['X-Amz-SignedHeaders', 'host'],
  ];

  const canonicalQuery = queryParams
    .map(([k, v]) => [rfc3986Encode(k), rfc3986Encode(v)] as const)
    .sort(([ak, av], [bk, bv]) => (ak === bk ? av.localeCompare(bv) : ak.localeCompare(bk)))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');

  const canonicalRequest = [
    'GET',
    canonicalUri,
    canonicalQuery,
    `host:${host}\n`,
    'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const signingKey = deriveSigningKey(input.secretAccessKey, dateStamp, input.region, 's3');
  const signature = createHmac('sha256', signingKey).update(stringToSign, 'utf8').digest('hex');

  return `${endpointUrl.protocol}//${host}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}
