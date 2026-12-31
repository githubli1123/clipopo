import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { URL } from 'node:url';
import { parseEnv } from 'node:util';
import { loadCloudRunnerEnv } from '../apps/cloud-runner/src/env.ts';
import { loadDesktopEnv } from '../apps/desktop/src/main/env.ts';
import { loadServerEnv, loadTestDatabaseUrl } from '../apps/server/src/env.ts';

function read(path) {
  return readFileSync(new URL('../' + path, import.meta.url), 'utf8');
}

const dev = read('.env.example');
const privateDev = read('apps/server/.env.example');
const prod = read('deploy/prod.env.example');
const compose = read('docker-compose.prod.yml');

// Include optional, commented settings when checking coverage, but parse actual defaults as-is.
function keys(template) {
  return new Set(Array.from(template.matchAll(/^(?:# *)?([A-Z][A-Z0-9_]*)=/gm), (m) => m[1]));
}

function settingsReadBy(load) {
  const names = new Set();
  load(
    new Proxy(parseEnv(dev), {
      get(values, key) {
        names.add(key);
        return values[key];
      },
    }),
  );
  return names;
}

function checkKeys(expected, documented, label) {
  assert.deepEqual([...expected.difference(documented)], [], label);
}

test('development examples cover desktop, server, tests, PostgreSQL and runner', () => {
  const desktop = settingsReadBy(loadDesktopEnv);
  desktop.delete('ELECTRON_RENDERER_URL');
  desktop.delete('CLIPOPO_DEBUG_INSTANCE');
  checkKeys(desktop, keys(dev), 'desktop');
  checkKeys(settingsReadBy(loadCloudRunnerEnv), keys(dev), 'runner');
  checkKeys(settingsReadBy(loadServerEnv), keys(dev + '\n' + privateDev), 'server');
  checkKeys(settingsReadBy(loadTestDatabaseUrl), keys(dev), 'tests');
  const settings = parseEnv(dev);
  assert.equal(new URL(settings.DATABASE_URL).port, settings.CLIPOPO_PG_PORT);
  assert.equal(new URL(settings.TEST_DATABASE_URL).port, settings.CLIPOPO_PG_PORT);
  assert.equal(loadServerEnv({ ...settings, ...parseEnv(privateDev) }).port, 8788);
  assert.deepEqual([...keys(dev).intersection(keys(privateDev))], []);
});

test('deployment covers server settings and passes only runner settings to the runner', () => {
  const service = (name) => compose.split('\n  ' + name + ':\n')[1].split(/\n {2}\S/)[0];
  const environment = (name) => {
    const block = service(name).split('    environment:\n')[1];
    return new Set(Array.from(block.matchAll(/^ {6}([A-Z][A-Z0-9_]*):/gm), (m) => m[1]));
  };
  const interpolated = new Set(Array.from(compose.matchAll(/\$\{(\w+)/g), (m) => m[1]));
  checkKeys(interpolated, keys(prod), 'Compose variables');
  checkKeys(settingsReadBy(loadServerEnv), keys(prod).union(environment('server')), 'server');
  const allowed = settingsReadBy(loadCloudRunnerEnv);
  allowed.add('NODE_ENV');
  assert.deepEqual(environment('cloud-runner'), allowed);
  assert.doesNotMatch(service('cloud-runner'), /env_file:/);
});
