import { spawn } from 'node:child_process';

const [instanceName, serverUrl] = process.argv.slice(2);

if (!instanceName || !/^[a-zA-Z0-9_-]{1,32}$/.test(instanceName)) {
  console.error(
    'Usage: node scripts/dev-desktop-instance.mjs <instanceName> [serverUrl]\n' +
      'Example: node scripts/dev-desktop-instance.mjs reader-a https://dev.example.org',
  );
  process.exit(1);
}

const child = spawn('pnpm', ['--filter', '@clipopo/desktop', 'dev'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: {
    ...process.env,
    CLIPOPO_DEBUG_INSTANCE: instanceName,
    ...(serverUrl ? { CLIPOPO_SERVER_URL: serverUrl } : {}),
  },
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
