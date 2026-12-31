import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { copyFile, cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { packager } from '@electron/packager';
import { readProductionUrls } from '../src/main/env.ts';
import { projectTmp } from '../../../scripts/project-tmp.mjs';
import { archiveName, cache, desktop, host, installerNames, savePackages } from './artifacts.mjs';
import { buildInstaller } from './installers.mjs';
import { download, prepareTools, verifyTools } from './tools.mjs';
import tools from './tools.lock.json' with { type: 'json' };

const require = createRequire(import.meta.url);
const { version: electronVersion } = require('electron/package.json');
const checksums = require('electron/checksums.json');
const { version, main, type } = require('../package.json');
const clipopo = readProductionUrls(join(desktop, '../..'));

async function build(target) {
  const [platform, arch] = target.split('-');
  const mac = platform === 'darwin';
  if (mac && process.platform !== 'darwin') throw new Error('Build macOS packages on macOS.');
  const dir = await prepareTools(target);
  const zip = 'electron-v' + electronVersion + '-' + target + '.zip';
  await download(
    'https://github.com/electron/electron/releases/download/v' + electronVersion + '/' + zip,
    checksums[zip],
  );
  const tmp = await mkdtemp(join(projectTmp('desktop'), 'stage-'));
  try {
    const app = join(tmp, 'app');
    const resources = join(tmp, 'bin', target);
    const icons = join(tmp, 'icons');
    await mkdir(resources, { recursive: true });
    await mkdir(icons, { recursive: true });
    await copyFile(join(desktop, 'resources', 'icons', 'clipopo.png'), join(icons, 'clipopo.png'));
    for (const name of Object.keys(tools[target]))
      await copyFile(join(dir, name), join(resources, name));
    await writeFile(join(resources, 'sources.json'), JSON.stringify(tools[target], null, 2));
    await cp(join(desktop, 'out'), join(app, 'out'), { recursive: true });
    await writeFile(
      join(app, 'package.json'),
      JSON.stringify({ name: 'clipopo', productName: 'Clipopo', main, type, version, clipopo }),
    );
    const [bundle] = await packager({
      dir: app,
      name: 'Clipopo',
      appBundleId: 'com.clipopo.desktop',
      electronVersion,
      electronZipDir: cache,
      platform,
      arch,
      out: join(tmp, 'bundle'),
      tmpdir: tmp,
      asar: true,
      prune: false,
      icon: join(desktop, 'resources', 'icons', 'clipopo'),
      extraResource: [join(tmp, 'bin'), icons],
    });
    const appPath = join(bundle, 'Clipopo.app');
    const contents = mac ? join(appPath, 'Contents', 'Resources') : join(bundle, 'resources');
    const archive = join(tmp, archiveName(target));
    if (mac) {
      for (const name of ['LICENSE', 'LICENSES.chromium.html']) {
        await copyFile(join(bundle, name), join(contents, name));
      }
      execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'inherit' });
      execFileSync('codesign', ['--verify', '--deep', '--strict', appPath], { stdio: 'inherit' });
    }
    await verifyTools(target, join(contents, 'bin', target));
    if (mac) {
      execFileSync('ditto', ['-c', '-k', '--keepParent', appPath, archive]);
    } else {
      execFileSync('tar', ['-a', '-cf', archive, '-C', bundle, '.']);
    }
    await buildInstaller({
      bundle,
      target,
      version,
      tmp,
      output: join(tmp, installerNames[target]),
    });
    await savePackages(tmp, target);
  } finally {
    await rm(tmp, { recursive: true, force: true, maxRetries: 5 });
  }
}

const targets = process.argv.slice(2);
for (const target of targets.length ? targets : [host]) await build(target);
