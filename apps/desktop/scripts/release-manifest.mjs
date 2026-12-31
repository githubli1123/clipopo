import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { archiveName, desktop, hashFileSha256, targets, updates } from './artifacts.mjs';

const DESKTOP_PKG_PATH = join(desktop, 'package.json');
const ED25519_KEYS_FILE = join(desktop, 'src', 'main', 'updater', 'ed25519.ts');
const DEFAULT_KEY_PATH = join(homedir(), '.clipopo', 'release-signing.pem');
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SHA256_RE = /^[a-f0-9]{64}$/;

export function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg || !arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return flags;
}

export function normalizePrefix(raw) {
  const cleaned = String(raw ?? 'releases/')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
  if (!cleaned) return 'releases/';
  return cleaned.endsWith('/') ? cleaned : `${cleaned}/`;
}

export function releaseDir(flags) {
  return resolve(typeof flags.dir === 'string' ? flags.dir : updates);
}

async function runKeygen(flags) {
  const outPath = resolve(typeof flags.out === 'string' ? flags.out : DEFAULT_KEY_PATH);
  if (existsSync(outPath) && flags.force !== true) {
    throw new Error(`Key file already exists at ${outPath}. Pass --force to overwrite.`);
  }
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const privatePem = privateKey.export({ format: 'pem', type: 'pkcs8' });
  const publicDerBase64 = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');

  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, privatePem, { encoding: 'utf8', mode: 0o600 });
  await chmod(outPath, 0o600);

  console.info(`Private key saved to: ${outPath} (keep outside repository!)`);
  console.info(`SPKI_BASE64_PUBLIC_KEY=${publicDerBase64}`);
}

async function runGenerate(flags) {
  const distDir = releaseDir(flags);
  const keyPath = resolve(typeof flags.key === 'string' ? flags.key : DEFAULT_KEY_PATH);
  const prefix = normalizePrefix(typeof flags.prefix === 'string' ? flags.prefix : 'releases/');
  const notes = typeof flags.notes === 'string' ? flags.notes : '';

  const pkgRaw = await readFile(DESKTOP_PKG_PATH, 'utf8');
  const pkg = JSON.parse(pkgRaw);
  const version = typeof flags.version === 'string' ? flags.version.trim() : String(pkg.version);
  if (!SEMVER_RE.test(version)) {
    throw new Error(`Invalid semver version: ${version}`);
  }

  const privatePem = await readFile(keyPath, 'utf8');
  const privateKey = createPrivateKey(privatePem);
  if (privateKey.asymmetricKeyType !== 'ed25519') {
    throw new Error(`Expected ed25519 private key, got ${String(privateKey.asymmetricKeyType)}`);
  }
  const publicKey = createPublicKey(privateKey);

  const assets = {};
  for (const target of targets) {
    const filename = archiveName(target);
    const filePath = join(distDir, filename);
    if (!existsSync(filePath)) continue;
    const info = await stat(filePath);
    const sha256 = await hashFileSha256(filePath);
    assets[target] = {
      key: `${prefix}${version}/${filename}`,
      sha256,
      size: info.size,
    };
  }

  if (Object.keys(assets).length === 0) {
    throw new Error(`No Clipopo-*.zip archives found in ${distDir}`);
  }

  const manifest = {
    version,
    releasedAt: new Date().toISOString(),
    notes,
    assets,
  };
  const manifestRaw = `${JSON.stringify(manifest, null, 2)}\n`;
  const manifestBytes = Buffer.from(manifestRaw, 'utf8');
  const signatureBytes = sign(null, manifestBytes, privateKey);
  const signatureBase64 = signatureBytes.toString('base64');

  if (!verify(null, manifestBytes, publicKey, signatureBytes)) {
    throw new Error('Self-verification of generated Ed25519 signature failed.');
  }

  const manifestPath = join(distDir, 'latest.json');
  const sigPath = join(distDir, 'latest.json.sig');
  await writeFile(manifestPath, manifestRaw, 'utf8');
  await writeFile(sigPath, `${signatureBase64}\n`, 'utf8');

  console.info(`Generated ${manifestPath} and ${sigPath}`);
  console.info(`Version: ${version}`);
  console.info(`Targets: ${Object.keys(assets).join(', ')}`);
}

function isSafeReleaseKey(key, prefix) {
  if (typeof key !== 'string' || !key || key.startsWith('/') || key.includes('\\')) {
    return false;
  }
  if (key.includes('\0') || key.split('/').some((seg) => seg === '..' || seg === '.')) {
    return false;
  }
  return key.startsWith(prefix);
}

async function loadBuiltinPublicKeys() {
  const source = await readFile(ED25519_KEYS_FILE, 'utf8');
  const match = source.match(/BUILTIN_RELEASE_PUBLIC_KEYS[^=]*=\s*\[([\s\S]*?)\]/);
  if (!match) {
    throw new Error(`Could not locate BUILTIN_RELEASE_PUBLIC_KEYS in ${ED25519_KEYS_FILE}`);
  }
  const keys = [...match[1].matchAll(/['"]([A-Za-z0-9+/=]+)['"]/g)].map((item) => item[1]);
  if (keys.length === 0) {
    throw new Error(`No Ed25519 public keys found in ${ED25519_KEYS_FILE}`);
  }
  return keys;
}

function verifyManifestSignature(manifestRaw, signatureBase64, publicKeys) {
  const sigBytes = Buffer.from(signatureBase64.trim(), 'base64');
  if (sigBytes.byteLength !== 64) return false;
  const dataBytes = Buffer.from(manifestRaw, 'utf8');
  for (const keyBase64 of publicKeys) {
    const publicKey = createPublicKey({
      key: Buffer.from(keyBase64, 'base64'),
      format: 'der',
      type: 'spki',
    });
    if (publicKey.asymmetricKeyType === 'ed25519' && verify(null, dataBytes, publicKey, sigBytes)) {
      return true;
    }
  }
  return false;
}

export async function verifyReleaseBundle(distDir, prefix) {
  const manifestPath = join(distDir, 'latest.json');
  const sigPath = join(distDir, 'latest.json.sig');
  if (!existsSync(manifestPath) || !existsSync(sigPath)) {
    throw new Error(
      `Missing latest.json or latest.json.sig in ${distDir}. Run with --sign or release-manifest.mjs --generate first.`,
    );
  }
  const manifestRaw = await readFile(manifestPath, 'utf8');
  const signature = (await readFile(sigPath, 'utf8')).trim();
  const publicKeys = await loadBuiltinPublicKeys();
  if (!verifyManifestSignature(manifestRaw, signature, publicKeys)) {
    throw new Error('Ed25519 signature verification failed against BUILTIN_RELEASE_PUBLIC_KEYS.');
  }

  const manifest = JSON.parse(manifestRaw);
  if (typeof manifest.version !== 'string' || !SEMVER_RE.test(manifest.version)) {
    throw new Error(`Invalid manifest version: ${String(manifest.version)}`);
  }
  const assets = manifest.assets;
  if (!assets || typeof assets !== 'object') {
    throw new Error('Manifest missing assets object.');
  }

  const verifiedAssets = [];
  for (const [target, asset] of Object.entries(assets)) {
    if (!targets.includes(target)) {
      throw new Error(`Unsupported target in manifest: ${target}`);
    }
    if (!asset || !isSafeReleaseKey(asset.key, prefix)) {
      throw new Error(`Unsafe or mismatched asset key for ${target}: ${String(asset?.key)}`);
    }
    if (typeof asset.sha256 !== 'string' || !SHA256_RE.test(asset.sha256)) {
      throw new Error(`Invalid sha256 for ${target}: ${String(asset.sha256)}`);
    }
    if (typeof asset.size !== 'number' || !Number.isInteger(asset.size) || asset.size <= 0) {
      throw new Error(`Invalid size for ${target}: ${String(asset.size)}`);
    }
    const localPath = join(distDir, archiveName(target));
    if (!existsSync(localPath)) {
      throw new Error(`Missing archive for ${target}: ${localPath}`);
    }
    const info = await stat(localPath);
    if (info.size !== asset.size) {
      throw new Error(`Size mismatch for ${target}: expected ${asset.size}, got ${info.size}`);
    }
    const actualSha256 = await hashFileSha256(localPath);
    if (actualSha256 !== asset.sha256) {
      throw new Error(
        `SHA-256 mismatch for ${target}: expected ${asset.sha256}, got ${actualSha256}`,
      );
    }
    verifiedAssets.push({ target, localPath, key: asset.key, size: asset.size });
  }

  if (verifiedAssets.length === 0) {
    throw new Error('Manifest contains no uploadable assets.');
  }
  return { version: manifest.version, manifestPath, sigPath, verifiedAssets };
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.keygen === true) {
    await runKeygen(flags);
    return;
  }
  if (flags.generate === true) {
    await runGenerate(flags);
    return;
  }
  console.error(
    'Usage:\n' +
      '  node apps/desktop/scripts/release-manifest.mjs --keygen [--out ~/.clipopo/release-signing.pem] [--force]\n' +
      '  node apps/desktop/scripts/release-manifest.mjs --generate [--dir apps/desktop/dist/updates] [--key <pem>] [--version <semver>] [--notes <text>] [--prefix releases/]',
  );
  process.exit(1);
}

if (import.meta.main) {
  main().catch((error) => {
    console.error('[release-manifest]', error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
