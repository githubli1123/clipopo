import { execFileSync } from 'node:child_process';

const MAX_STAGED_BYTES = 2 * 1024 * 1024; // 2 MB

const FORBIDDEN_PATH_PATTERNS = [
  /(^|\/)\.env(\.|$)/i,
  /\.(pem|key|p12|pfx|db|sqlite|sqlite3)$/i,
  /(^|\/)(userData|blobs)\//i,
];

const ALLOWED_ENV_PATTERN = /(^|\/)\.env\.example$/i;

const SECRET_PATTERNS = [
  {
    name: 'Private key block',
    regex: new RegExp(['-----BEGIN ', '[A-Z ]*PRIVATE KEY-----'].join('')),
  },
  { name: 'AWS Access Key ID', regex: new RegExp(['AKIA', '[0-9A-Z]{16}'].join('')) },
  { name: 'GitHub Token', regex: new RegExp(['(ghp|gho|ghu|ghs)_', '[A-Za-z0-9]{36}'].join('')) },
  {
    name: 'GitHub Fine-grained PAT',
    regex: new RegExp(['github_pat_', '[A-Za-z0-9_]{20,}'].join('')),
  },
  {
    name: 'OpenAI-style Secret Key',
    regex: new RegExp(['\\bsk-', '[A-Za-z0-9_-]{24,}\\b'].join('')),
  },
];

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
}

const stagedRaw = git(['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR']);
const stagedFiles = stagedRaw.split('\0').filter(Boolean);

if (stagedFiles.length === 0) {
  process.exit(0);
}

const failures = [];

for (const file of stagedFiles) {
  if (!ALLOWED_ENV_PATTERN.test(file) && FORBIDDEN_PATH_PATTERNS.some((re) => re.test(file))) {
    failures.push(`Forbidden sensitive/local data path staged: ${file}`);
  }

  try {
    const sizeText = git(['cat-file', '-s', `:${file}`]).trim();
    const bytes = Number.parseInt(sizeText, 10);
    if (Number.isFinite(bytes) && bytes > MAX_STAGED_BYTES) {
      const mb = (bytes / (1024 * 1024)).toFixed(2);
      failures.push(`Staged file exceeds 2 MB limit (${mb} MB): ${file}`);
    }
  } catch {
    // Ignore edge cases like submodules
  }
}

const diffText = git(['diff', '--cached', '-U0', '--diff-filter=ACMR']);
let currentFile = '(unknown)';

for (const line of diffText.split('\n')) {
  if (line.startsWith('+++ b/')) {
    currentFile = line.slice(6);
    continue;
  }
  if (!line.startsWith('+') || line.startsWith('+++')) {
    continue;
  }
  const addedContent = line.slice(1);
  for (const { name, regex } of SECRET_PATTERNS) {
    if (regex.test(addedContent)) {
      failures.push(`Potential secret (${name}) detected in staged diff: ${currentFile}`);
    }
  }
}

if (failures.length > 0) {
  console.error('\n[pre-commit-guard] Commit blocked:\n');
  for (const msg of failures) {
    console.error(`  - ${msg}`);
  }
  console.error('');
  process.exit(1);
}
