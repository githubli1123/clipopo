import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
} from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DESKTOP_PKG_PATH = resolve(SCRIPT_DIR, '..', 'package.json');
const DEFAULT_KEY_PATH = join(homedir(), '.clipopo', 'release-signing.pem');
const TARGETS = ['darwin-arm64', 'darwin-x64', 'win32-x64'];

function parseArgs(argv) {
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

function normalizePrefix(raw) {
  const cleaned = String(raw ?? 'releases/')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
  if (!cleaned) return 'releases/';
  return cleaned.endsWith('/') ? cleaned : `${cleaned}/`;
}

async function hashFileSha256(filePath) {
  const hasher = createHash('sha256');
  const stream = createReadStream(filePath);
  for await (const chunk of stream) {
    hasher.update(chunk);
  }
  return hasher.digest('hex');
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
  const distDir = resolve(
    typeof flags.dir === 'string' ? flags.dir : resolve(SCRIPT_DIR, '..', 'dist'),
  );
  const keyPath = resolve(typeof flags.key === 'string' ? flags.key : DEFAULT_KEY_PATH);
  const prefix = normalizePrefix(typeof flags.prefix === 'string' ? flags.prefix : 'releases/');
  const notes = typeof flags.notes === 'string' ? flags.notes : '';

  const pkgRaw = await readFile(DESKTOP_PKG_PATH, 'utf8');
  const pkg = JSON.parse(pkgRaw);
  const version = typeof flags.version === 'string' ? flags.version.trim() : String(pkg.version);
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`Invalid semver version: ${version}`);
  }

  const privatePem = await readFile(keyPath, 'utf8');
  const privateKey = createPrivateKey(privatePem);
  if (privateKey.asymmetricKeyType !== 'ed25519') {
    throw new Error(`Expected ed25519 private key, got ${String(privateKey.asymmetricKeyType)}`);
  }
  const publicKey = createPublicKey(privateKey);

  const assets = {};
  for (const target of TARGETS) {
    const filename = `Clipopo-${target}.zip`;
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
      '  node apps/desktop/scripts/release-manifest.mjs --generate --dir apps/desktop/dist [--key <pem>] [--version <semver>] [--notes <text>] [--prefix releases/]',
  );
  process.exit(1);
}

main().catch((error) => {
  console.error('[release-manifest]', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
