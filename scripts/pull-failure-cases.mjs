import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { loadEnvFile } from 'node:process';
import { URLSearchParams } from 'node:url';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';

function loadRootEnv() {
  const rootEnv = resolve(import.meta.dirname, '..', '.env');
  if (existsSync(rootEnv)) {
    loadEnvFile(rootEnv);
  }
}

function safeSegment(raw, maxLen = 40) {
  const cleaned = String(raw || 'unknown')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLen);
  return cleaned || 'unknown';
}

function formatDatePrefix(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '00000000';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
}

async function fetchJson(url, init) {
  const resp = await globalThis.fetch(url, init);
  const text = await resp.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`HTTP ${resp.status} non-JSON response from ${url}: ${text.slice(0, 200)}`);
  }
  if (!resp.ok || !parsed?.ok) {
    const msg = parsed?.error?.message ?? `HTTP ${resp.status}`;
    throw new Error(`Request failed (${resp.status}) ${url}: ${msg}`);
  }
  return parsed.value;
}

async function resolveAccessToken(baseUrl, opts) {
  const token = opts.token || process.env['CLIPOPO_ADMIN_TOKEN'] || '';
  if (token.trim()) {
    return token.trim();
  }
  const email = opts.email || process.env['CLIPOPO_ADMIN_EMAIL'] || '';
  const password = opts.password || process.env['CLIPOPO_ADMIN_PASSWORD'] || '';
  if (!email || !password) {
    throw new Error(
      'Missing credentials. Provide --token / CLIPOPO_ADMIN_TOKEN, or --email + --password (or CLIPOPO_ADMIN_EMAIL + CLIPOPO_ADMIN_PASSWORD).',
    );
  }
  const loginRes = await fetchJson(`${baseUrl}/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email,
      password,
      deviceName: opts.deviceName || 'diagnostics-cli',
      platform: process.platform === 'darwin' ? 'desktop_mac' : 'desktop_win',
    }),
  });
  return loginRes.accessToken;
}

async function main() {
  loadRootEnv();
  const { values } = parseArgs({
    options: {
      server: { type: 'string' },
      token: { type: 'string' },
      email: { type: 'string' },
      password: { type: 'string' },
      domain: { type: 'string' },
      outcome: { type: 'string' },
      limit: { type: 'string', default: '20' },
      out: { type: 'string', default: '.failure-cases' },
      'device-name': { type: 'string', default: 'diagnostics-cli' },
    },
    allowPositionals: false,
  });

  const serverUrl = (
    values.server ||
    process.env['CLIPOPO_SERVER_URL'] ||
    'http://127.0.0.1:8788'
  ).replace(/\/+$/, '');
  const accessToken = await resolveAccessToken(serverUrl, {
    token: values.token,
    email: values.email,
    password: values.password,
    deviceName: values['device-name'],
  });
  const authHeaders = { authorization: `Bearer ${accessToken}` };

  const params = new URLSearchParams();
  if (values.domain) params.set('domain', values.domain);
  if (values.outcome) params.set('outcome', values.outcome);
  if (values.limit) params.set('limit', values.limit);

  const list = await fetchJson(`${serverUrl}/v1/diagnostics/reports?${params.toString()}`, {
    headers: authHeaders,
  });
  const reports = Array.isArray(list.reports) ? list.reports : [];
  if (reports.length === 0) {
    console.info('[diagnostics:pull] No matching failure reports found.');
    return;
  }

  const outRoot = resolve(process.cwd(), values.out || '.failure-cases');
  await mkdir(outRoot, { recursive: true });
  console.info(`[diagnostics:pull] Downloading ${reports.length} report(s) into ${outRoot}...`);

  for (const summary of reports) {
    const detail = await fetchJson(
      `${serverUrl}/v1/diagnostics/reports/${encodeURIComponent(summary.id)}`,
      { headers: authHeaders },
    );
    const folderName = [
      formatDatePrefix(detail.lastSeenAt),
      safeSegment(detail.domain, 36),
      safeSegment(detail.errorCode, 28),
      safeSegment(detail.id, 8),
    ].join('-');
    const targetDir = join(outRoot, folderName);
    await mkdir(targetDir, { recursive: true });

    const { traceSummary, ...meta } = detail;
    await writeFile(join(targetDir, 'report.json'), `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
    await writeFile(
      join(targetDir, 'trace.json'),
      `${JSON.stringify(traceSummary, null, 2)}\n`,
      'utf8',
    );

    if (detail.hasBundle) {
      const resp = await globalThis.fetch(
        `${serverUrl}/v1/diagnostics/reports/${encodeURIComponent(summary.id)}/bundle`,
        { headers: authHeaders },
      );
      if (resp.ok) {
        const gzBytes = new Uint8Array(await resp.arrayBuffer());
        const jsonText = gunzipSync(gzBytes).toString('utf8');
        const bundle = JSON.parse(jsonText);
        if (typeof bundle.html === 'string' && bundle.html.length > 0) {
          await writeFile(join(targetDir, 'captured.html'), bundle.html, 'utf8');
        }
        if (
          typeof bundle.screenshotJpegBase64 === 'string' &&
          bundle.screenshotJpegBase64.length > 0
        ) {
          await writeFile(
            join(targetDir, 'page.jpg'),
            Buffer.from(bundle.screenshotJpegBase64, 'base64'),
          );
        }
      } else {
        console.warn(
          `[diagnostics:pull] Bundle download failed for ${summary.id}: HTTP ${resp.status}`,
        );
      }
    }

    console.info(
      `  ✓ ${folderName} (outcome=${detail.outcome}, count=${detail.occurrenceCount}, bundle=${detail.hasBundle})`,
    );
  }

  console.info(`[diagnostics:pull] Done. Inspect cases in: ${outRoot}`);
}

main().catch((error) => {
  console.error(
    '[diagnostics:pull] Failed:',
    error instanceof Error ? error.message : String(error),
  );
  process.exit(1);
});
