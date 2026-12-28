import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DESKTOP_DIR = resolve(SCRIPT_DIR, '..');
const MANIFEST_SCRIPT = join(SCRIPT_DIR, 'release-manifest.mjs');
const ED25519_KEYS_FILE = join(DESKTOP_DIR, 'src', 'main', 'updater', 'ed25519.ts');
const DEFAULT_DIST_DIR = join(DESKTOP_DIR, 'dist');
const DEFAULT_BUCKET = 'webclip-1381111088';
const DEFAULT_REGION = 'ap-shanghai';
const DEFAULT_PREFIX = 'releases/';
const DEFAULT_COS_CONFIG = join(homedir(), '.cos.yaml');
const MANAGED_COSCLI_BIN = join(
  homedir(),
  '.clipopo',
  'bin',
  process.platform === 'win32' ? 'coscli.exe' : 'coscli',
);
const COSCLI_BASE_URL = 'https://cosbrowser.cloud.tencent.com/software/coscli/';
const TARGETS = ['darwin-arm64', 'darwin-x64', 'win32-x64'];
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SHA256_RE = /^[a-f0-9]{64}$/;

const COSCLI_ARTIFACTS = {
  'darwin-arm64': 'coscli-darwin-arm64',
  'darwin-x64': 'coscli-darwin-amd64',
  'linux-x64': 'coscli-linux',
  'linux-arm64': 'coscli-linux-arm64',
  'win32-x64': 'coscli-windows.exe',
};

function printHelp() {
  console.info(
    'Usage:\n' +
      '  node apps/desktop/scripts/release-upload.mjs [options]\n\n' +
      'Options:\n' +
      '  --install-coscli       Download official coscli to ~/.clipopo/bin/coscli\n' +
      '  --sign                 Run release-manifest.mjs --generate before verifying/uploading\n' +
      '  --dir <path>           Dist directory (default: apps/desktop/dist)\n' +
      '  --bucket <name>        COS bucket (default: $COS_BUCKET or webclip-1381111088)\n' +
      '  --region <name>        COS region (default: $COS_REGION or ap-shanghai)\n' +
      '  --prefix <prefix>      COS key prefix (default: $COS_RELEASE_PREFIX or releases/)\n' +
      '  --config <path>        coscli YAML config path (default: $COSCLI_CONFIG or ~/.cos.yaml)\n' +
      '  --coscli <path>        Explicit coscli binary path\n' +
      '  --key <pem>            Signing private key path (forwarded with --sign)\n' +
      '  --version <semver>     Release version override (forwarded with --sign)\n' +
      '  --notes <text>         Release notes (forwarded with --sign)\n' +
      '  --dry-run              Verify manifest/files and print coscli commands without uploading\n' +
      '  --help                 Show this help message\n\n' +
      'Credentials:\n' +
      '  Uses ~/.cos.yaml (via `coscli config init`) or env vars:\n' +
      '    COS_UPLOAD_SECRET_ID / COS_UPLOAD_SECRET_KEY [/ COS_UPLOAD_SESSION_TOKEN]\n' +
      '    (fallback: COS_SECRET_ID / COS_SECRET_KEY [/ COS_SESSION_TOKEN])',
  );
}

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
  const cleaned = String(raw ?? DEFAULT_PREFIX)
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
  if (!cleaned) return DEFAULT_PREFIX;
  return cleaned.endsWith('/') ? cleaned : `${cleaned}/`;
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

async function hashFileSha256(filePath) {
  const hasher = createHash('sha256');
  const stream = createReadStream(filePath);
  for await (const chunk of stream) {
    hasher.update(chunk);
  }
  return hasher.digest('hex');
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

function resolveCoscliFromPath() {
  const finder = process.platform === 'win32' ? 'where' : 'which';
  try {
    const found = execFileSync(finder, ['coscli'], { encoding: 'utf8', stdio: 'pipe' })
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    return found || null;
  } catch {
    return null;
  }
}

function resolveCoscliBinary(explicitFlag) {
  if (typeof explicitFlag === 'string' && explicitFlag) return resolve(explicitFlag);
  if (process.env.COSCLI_BIN) return resolve(process.env.COSCLI_BIN);
  const fromPath = resolveCoscliFromPath();
  if (fromPath) return fromPath;
  if (existsSync(MANAGED_COSCLI_BIN)) return MANAGED_COSCLI_BIN;
  return null;
}

async function installCoscli() {
  const platformKey = `${process.platform}-${process.arch}`;
  const artifact = COSCLI_ARTIFACTS[platformKey];
  if (!artifact) {
    throw new Error(`Unsupported platform for automatic coscli install: ${platformKey}`);
  }
  const url = `${COSCLI_BASE_URL}${artifact}`;
  const binDir = dirname(MANAGED_COSCLI_BIN);
  await mkdir(binDir, { recursive: true });
  const tmpDir = await mkdtemp(join(binDir, '.coscli-'));
  try {
    const partPath = join(tmpDir, 'coscli-download');
    console.info(`Downloading official coscli from ${url}`);
    execFileSync(
      'curl',
      [
        '--fail',
        '--location',
        '--proto',
        '=https',
        '--retry',
        '2',
        '--connect-timeout',
        '12',
        '--max-time',
        '180',
        '--output',
        partPath,
        url,
      ],
      { stdio: 'inherit' },
    );
    if (process.platform !== 'win32') await chmod(partPath, 0o755);
    await rename(partPath, MANAGED_COSCLI_BIN);
    const versionOut = execFileSync(MANAGED_COSCLI_BIN, ['--version'], {
      encoding: 'utf8',
    }).trim();
    console.info(`Installed ${versionOut} at ${MANAGED_COSCLI_BIN}`);
    return MANAGED_COSCLI_BIN;
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

function runSignStep(flags, distDir, prefix) {
  const args = [MANIFEST_SCRIPT, '--generate', '--dir', distDir, '--prefix', prefix];
  if (typeof flags.key === 'string') args.push('--key', flags.key);
  if (typeof flags.version === 'string') args.push('--version', flags.version);
  if (typeof flags.notes === 'string') args.push('--notes', flags.notes);
  execFileSync(process.execPath, args, { stdio: 'inherit' });
}

async function verifyReleaseBundle(distDir, prefix) {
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
    if (!TARGETS.includes(target)) {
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
    const localPath = join(distDir, `Clipopo-${target}.zip`);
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

function yamlQuote(value) {
  return JSON.stringify(String(value));
}

async function prepareCosConfig({ configPath, bucket, region, endpoint, dryRun }) {
  const secretId = process.env.COS_UPLOAD_SECRET_ID || process.env.COS_SECRET_ID;
  const secretKey = process.env.COS_UPLOAD_SECRET_KEY || process.env.COS_SECRET_KEY;
  const sessionToken = process.env.COS_UPLOAD_SESSION_TOKEN || process.env.COS_SESSION_TOKEN;

  if (secretId && secretKey) {
    if (dryRun) {
      return { path: '<temp-.cos.yaml>', cleanup: async () => {}, source: 'env' };
    }
    const tmpDir = await mkdtemp(join(tmpdir(), 'clipopo-coscli-'));
    const tmpConfig = join(tmpDir, '.cos.yaml');
    const tokenLine = sessionToken ? `    sessiontoken: ${yamlQuote(sessionToken)}\n` : '';
    const yaml =
      'cos:\n' +
      '  base:\n' +
      `    secretid: ${yamlQuote(secretId)}\n` +
      `    secretkey: ${yamlQuote(secretKey)}\n` +
      tokenLine +
      '    protocol: "https"\n' +
      '    disableencryption: "true"\n' +
      '    disableautofetchbuckettype: "true"\n' +
      '  buckets:\n' +
      `    - name: ${yamlQuote(bucket)}\n` +
      `      alias: ${yamlQuote(bucket)}\n` +
      `      region: ${yamlQuote(region)}\n` +
      `      endpoint: ${yamlQuote(endpoint)}\n`;
    await writeFile(tmpConfig, yaml, { encoding: 'utf8', mode: 0o600 });
    await chmod(tmpConfig, 0o600);
    return {
      path: tmpConfig,
      source: 'env',
      cleanup: () => rm(tmpDir, { recursive: true, force: true }),
    };
  }

  if (existsSync(configPath)) {
    return { path: configPath, source: 'file', cleanup: async () => {} };
  }

  if (dryRun) {
    return { path: configPath, source: 'missing-dry-run', cleanup: async () => {} };
  }

  throw new Error(
    `COS credentials not found. Configure ${configPath} (run \`coscli config init\`) ` +
      'or set COS_UPLOAD_SECRET_ID / COS_UPLOAD_SECRET_KEY (or COS_SECRET_ID / COS_SECRET_KEY).',
  );
}

async function printFailureLogs(rootDir) {
  let entries;
  try {
    entries = await readdir(rootDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const fullPath = join(rootDir, entry.name);
    if (entry.isDirectory()) {
      await printFailureLogs(fullPath);
    } else if (entry.isFile()) {
      try {
        const content = (await readFile(fullPath, 'utf8')).trim();
        if (content) console.error(content);
      } catch {
        // Ignore unreadable log files.
      }
    }
  }
}

function buildUploadPlan({ verified, bucket, prefix, configPath, endpoint, failOutputDir }) {
  const outputFlags = failOutputDir
    ? ['--fail-output-path', failOutputDir]
    : ['--fail-output=false'];
  const baseFlags = [
    '-c',
    configPath,
    '-e',
    endpoint,
    '--bucket-type',
    'COS',
    '--disable-log',
    ...outputFlags,
    '--process-log=false',
  ];
  const steps = [];
  for (const asset of verified.verifiedAssets) {
    steps.push({
      label: `archive:${asset.target}`,
      args: ['cp', asset.localPath, `cos://${bucket}/${asset.key}`, ...baseFlags],
    });
  }
  steps.push({
    label: 'signature',
    args: [
      'cp',
      verified.sigPath,
      `cos://${bucket}/${prefix}latest.json.sig`,
      '--meta',
      'Cache-Control:no-cache',
      ...baseFlags,
    ],
  });
  steps.push({
    label: 'manifest',
    args: [
      'cp',
      verified.manifestPath,
      `cos://${bucket}/${prefix}latest.json`,
      '--meta',
      'Cache-Control:no-cache',
      ...baseFlags,
    ],
  });
  return steps;
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.help === true) {
    printHelp();
    return;
  }

  const installOnly =
    flags['install-coscli'] === true &&
    flags.sign !== true &&
    flags['dry-run'] !== true &&
    typeof flags.dir !== 'string' &&
    typeof flags.bucket !== 'string';

  let coscliBin = resolveCoscliBinary(flags.coscli);
  if (flags['install-coscli'] === true) {
    coscliBin = await installCoscli();
    if (installOnly) return;
  }

  const dryRun = flags['dry-run'] === true;
  if (!coscliBin && !dryRun) {
    throw new Error(
      'coscli binary not found. Run `pnpm release:upload --install-coscli` or pass --coscli <path>.',
    );
  }

  const distDir = resolve(typeof flags.dir === 'string' ? flags.dir : DEFAULT_DIST_DIR);
  const bucket =
    typeof flags.bucket === 'string' ? flags.bucket : process.env.COS_BUCKET || DEFAULT_BUCKET;
  const region =
    typeof flags.region === 'string' ? flags.region : process.env.COS_REGION || DEFAULT_REGION;
  const prefix = normalizePrefix(
    typeof flags.prefix === 'string'
      ? flags.prefix
      : process.env.COS_RELEASE_PREFIX || DEFAULT_PREFIX,
  );
  const configPath = resolve(
    typeof flags.config === 'string'
      ? flags.config
      : process.env.COSCLI_CONFIG || DEFAULT_COS_CONFIG,
  );
  const endpoint = `cos.${region}.myqcloud.com`;

  if (flags.sign === true) {
    runSignStep(flags, distDir, prefix);
  }

  const verified = await verifyReleaseBundle(distDir, prefix);
  console.info(
    `Verified v${verified.version} (${verified.verifiedAssets.map((a) => a.target).join(', ')}) against Ed25519 public key and SHA-256.`,
  );

  const cosConfig = await prepareCosConfig({ configPath, bucket, region, endpoint, dryRun });
  const failOutputDir = dryRun ? null : await mkdtemp(join(tmpdir(), 'clipopo-coscli-fail-'));
  try {
    const plan = buildUploadPlan({
      verified,
      bucket,
      prefix,
      configPath: cosConfig.path,
      endpoint,
      failOutputDir,
    });
    const binLabel = coscliBin || 'coscli';
    if (dryRun) {
      console.info(`[dry-run] credential source: ${cosConfig.source}`);
      for (const step of plan) {
        console.info(`[dry-run] ${step.label}: ${binLabel} ${step.args.join(' ')}`);
      }
      return;
    }

    for (const step of plan) {
      console.info(`Uploading ${step.label}...`);
      try {
        execFileSync(coscliBin, step.args, { stdio: 'inherit' });
      } catch (error) {
        if (failOutputDir) await printFailureLogs(failOutputDir);
        throw error;
      }
    }
    console.info(`Upload complete: v${verified.version} -> cos://${bucket}/${prefix}`);
  } finally {
    if (failOutputDir) await rm(failOutputDir, { recursive: true, force: true });
    await cosConfig.cleanup();
  }
}

main().catch((error) => {
  console.error('[release-upload]', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
