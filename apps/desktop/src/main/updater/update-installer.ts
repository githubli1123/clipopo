import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, win32 } from 'node:path';
import {
  buildDarwinSwapScript,
  buildWin32SwapScript,
  buildWin32VbsLauncher,
} from './update-installer-scripts.js';

export { buildDarwinSwapScript, buildWin32SwapScript, buildWin32VbsLauncher };

export function resolveInstallTarget(execPath: string, platform: NodeJS.Platform): string | null {
  if (platform === 'darwin') {
    if (execPath.includes('/AppTranslocation/')) {
      return null;
    }
    const marker = '.app/Contents/MacOS/';
    const idx = execPath.indexOf(marker);
    if (idx === -1) return null;
    return execPath.slice(0, idx + '.app'.length);
  }
  if (platform === 'win32') {
    return win32.dirname(execPath);
  }
  return null;
}

export async function isInstallTargetWritable(
  targetPath: string,
  platform: NodeJS.Platform,
): Promise<boolean> {
  const checkDir = platform === 'darwin' ? dirname(targetPath) : targetPath;
  const probeName = `.clipopo-write-probe-${String(process.pid)}-${randomBytes(6).toString('hex')}`;
  const probePath = join(checkDir, probeName);
  let created = false;
  try {
    await writeFile(probePath, '', { flag: 'wx' });
    created = true;
    return true;
  } catch {
    return false;
  } finally {
    if (created) {
      await unlink(probePath).catch(() => undefined);
    }
  }
}

export interface SpawnSwapInput {
  readonly pid: number;
  readonly platform: NodeJS.Platform;
  readonly installTarget: string;
  readonly unpackedDir: string;
  readonly stageDir: string;
  readonly updatesDir: string;
}

export async function spawnSwapAndRestart(input: SpawnSwapInput): Promise<void> {
  await mkdir(input.updatesDir, { recursive: true });
  const logPath = join(input.updatesDir, 'apply-update.log');

  if (input.platform === 'darwin') {
    const scriptPath = join(input.updatesDir, 'apply-update.sh');
    await writeFile(scriptPath, buildDarwinSwapScript(), { encoding: 'utf8', mode: 0o755 });
    await chmod(scriptPath, 0o755);
    const newApp = join(input.unpackedDir, 'Clipopo.app');
    const child = spawn(
      '/bin/sh',
      [scriptPath, String(input.pid), input.installTarget, newApp, input.stageDir, logPath],
      {
        detached: true,
        stdio: 'ignore',
      },
    );
    child.unref();
    return;
  }

  if (input.platform === 'win32') {
    const configPath = join(input.updatesDir, 'apply-update.json');
    const ps1Path = join(input.updatesDir, 'apply-update.ps1');
    const vbsPath = join(input.updatesDir, 'apply-update.vbs');
    const configJson = JSON.stringify(
      {
        oldPid: input.pid,
        installDir: input.installTarget,
        newDir: input.unpackedDir,
        stageDir: input.stageDir,
        logPath,
      },
      null,
      2,
    );
    await writeFile(configPath, `${configJson}\n`, 'utf8');
    await writeFile(ps1Path, `\uFEFF${buildWin32SwapScript()}`, 'utf8');
    await writeFile(vbsPath, buildWin32VbsLauncher(), 'utf8');
    const child = spawn('wscript.exe', ['//B', '//NoLogo', vbsPath, ps1Path, configPath], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    return;
  }

  throw new Error(`Auto-install not supported on platform: ${input.platform}`);
}
