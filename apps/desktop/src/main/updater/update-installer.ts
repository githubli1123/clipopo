import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { chmod, mkdir, readdir, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative, win32 } from 'node:path';
import { promisify } from 'node:util';
import {
  buildDarwinSwapScript,
  buildWin32SwapScript,
  buildWin32VbsLauncher,
} from './update-installer-scripts.js';

const execFileAsync = promisify(execFile);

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

export interface PreStageUpdateInput {
  readonly pid: number;
  readonly platform: NodeJS.Platform;
  readonly installTarget: string;
  readonly unpackedDir: string;
  readonly onProgress?: (copiedBytes: number, totalBytes: number) => void;
}

interface CopyEntry {
  readonly srcPath: string;
  readonly relPath: string;
  readonly size: number;
}

async function collectFiles(rootDir: string, currentDir = rootDir): Promise<CopyEntry[]> {
  const entries = await readdir(currentDir, { withFileTypes: true });
  const results: CopyEntry[] = [];
  for (const entry of entries) {
    const fullPath = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await collectFiles(rootDir, fullPath)));
    } else if (entry.isFile()) {
      const info = await stat(fullPath);
      results.push({ srcPath: fullPath, relPath: relative(rootDir, fullPath), size: info.size });
    }
  }
  return results;
}

async function copyFileWithProgress(
  srcPath: string,
  destPath: string,
  onChunk: (bytes: number) => void,
): Promise<void> {
  await mkdir(dirname(destPath), { recursive: true });
  const reader = createReadStream(srcPath);
  const writer = createWriteStream(destPath);
  await new Promise<void>((resolveCopy, rejectCopy) => {
    reader.on('data', (chunk) => {
      onChunk(typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.byteLength);
    });
    reader.once('error', rejectCopy);
    writer.once('error', rejectCopy);
    writer.once('finish', () => resolveCopy());
    reader.pipe(writer);
  });
}

export async function preStageUpdateBesideInstallTarget(
  input: PreStageUpdateInput,
): Promise<string> {
  if (input.platform === 'win32') {
    const trimmed = input.installTarget.replace(/\\+$/, '');
    const preStagedDir = `${trimmed}.new.${String(input.pid)}`;
    await rm(preStagedDir, { recursive: true, force: true });
    try {
      const files = await collectFiles(input.unpackedDir);
      const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
      let copiedBytes = 0;
      let lastPercent = -1;
      let lastEmitMs = 0;
      const emit = (force = false): void => {
        if (!input.onProgress || totalBytes <= 0) return;
        const now = Date.now();
        const clamped = Math.min(copiedBytes, totalBytes);
        const percent = Math.floor((clamped / totalBytes) * 100);
        if (!force && percent === lastPercent && now - lastEmitMs < 100) return;
        lastEmitMs = now;
        lastPercent = percent;
        input.onProgress(clamped, totalBytes);
      };
      emit(true);
      await mkdir(preStagedDir, { recursive: true });
      for (const file of files) {
        const destPath = join(preStagedDir, file.relPath);
        await copyFileWithProgress(file.srcPath, destPath, (bytes) => {
          copiedBytes += bytes;
          emit(false);
        });
      }
      emit(true);
      if (!existsSync(join(preStagedDir, 'Clipopo.exe'))) {
        throw new Error('Pre-staged Windows update missing Clipopo.exe');
      }
      return preStagedDir;
    } catch (error: unknown) {
      await rm(preStagedDir, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  }

  if (input.platform === 'darwin') {
    const preStagedDir = `${input.installTarget}.new.${String(input.pid)}`;
    await rm(preStagedDir, { recursive: true, force: true });
    try {
      await execFileAsync('ditto', [join(input.unpackedDir, 'Clipopo.app'), preStagedDir]);
      if (!existsSync(join(preStagedDir, 'Contents', 'MacOS', 'Clipopo'))) {
        throw new Error('Pre-staged macOS update missing Clipopo binary');
      }
      return preStagedDir;
    } catch (error: unknown) {
      await rm(preStagedDir, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  }

  throw new Error(`Auto-install not supported on platform: ${input.platform}`);
}

export interface SpawnSwapInput {
  readonly pid: number;
  readonly platform: NodeJS.Platform;
  readonly installTarget: string;
  readonly unpackedDir: string;
  readonly stageDir: string;
  readonly updatesDir: string;
  readonly preStagedDir?: string;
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
      [
        scriptPath,
        String(input.pid),
        input.installTarget,
        newApp,
        input.stageDir,
        logPath,
        input.preStagedDir ?? '',
      ],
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
        preStagedDir: input.preStagedDir ?? '',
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
