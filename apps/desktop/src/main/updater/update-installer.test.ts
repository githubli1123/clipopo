import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildDarwinSwapScript,
  buildWin32SwapScript,
  buildWin32VbsLauncher,
  isInstallTargetWritable,
  preStageUpdateBesideInstallTarget,
  resolveInstallTarget,
} from './update-installer.js';

const tempDirs: string[] = [];
const restoreModes: { readonly path: string; readonly mode: number }[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'clipopo-installer-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const item of restoreModes.splice(0)) {
    await chmod(item.path, item.mode).catch(() => undefined);
  }
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe('update-installer', () => {
  it('resolves install targets and rejects macOS AppTranslocation paths', () => {
    expect(resolveInstallTarget('/Applications/Clipopo.app/Contents/MacOS/Clipopo', 'darwin')).toBe(
      '/Applications/Clipopo.app',
    );
    expect(
      resolveInstallTarget(
        '/private/var/folders/xx/T/AppTranslocation/1234/d/Clipopo.app/Contents/MacOS/Clipopo',
        'darwin',
      ),
    ).toBeNull();
    expect(resolveInstallTarget('D:\\sth\\Clipopo-win32-x64\\Clipopo.exe', 'win32')).toBe(
      'D:\\sth\\Clipopo-win32-x64',
    );
    expect(resolveInstallTarget('/usr/bin/clipopo', 'linux')).toBeNull();
  });

  it('probes directory writability with a real temp file and cleans it up', async () => {
    const writableDir = await makeTempDir();
    expect(await isInstallTargetWritable(writableDir, 'win32')).toBe(true);
    expect(await readdir(writableDir)).toEqual([]);

    if (
      process.platform !== 'win32' &&
      typeof process.getuid === 'function' &&
      process.getuid() !== 0
    ) {
      const readonlyDir = await makeTempDir();
      await chmod(readonlyDir, 0o555);
      restoreModes.push({ path: readonlyDir, mode: 0o755 });
      expect(await isInstallTargetWritable(readonlyDir, 'win32')).toBe(false);
    }
  });

  it('generates hardened cross-drive Windows PowerShell and hidden VBS launcher scripts', () => {
    const ps1 = buildWin32SwapScript();
    expect(ps1).toContain('ConvertFrom-Json');
    expect(ps1).toContain('Get-Process -Id $oldPid');
    expect(ps1).toContain('using pre-staged directory');
    expect(ps1).toContain('robocopy $newDir $stagedNew /E');
    expect(ps1).toContain('robocopy $sourceForMir $trimmedInstall /MIR');
    expect(ps1).toContain('Start-Process -FilePath $exePath');

    const vbs = buildWin32VbsLauncher();
    expect(/^[\x20-\x7E\r\n]+$/.test(vbs)).toBe(true);
    expect(vbs).toContain('-WindowStyle Hidden');
    expect(vbs).toContain('shell.Run cmd, 0, False');
  });

  it('generates same-volume macOS swap script using ditto, pre-staging, and logging', () => {
    const sh = buildDarwinSwapScript();
    expect(sh).toContain('exec >>"$LOG_FILE" 2>&1');
    expect(sh).toContain('PRE_STAGED_APP="${6:-}"');
    expect(sh).toContain('ditto "$NEW_APP" "$STAGED_APP"');
    expect(sh).toContain('mv "$INSTALL_APP" "$BACKUP_APP"');
    expect(sh).toContain('mv "$STAGED_APP" "$INSTALL_APP"');
  });

  it('pre-stages Windows update files beside install target and reports copy progress', async () => {
    const root = await makeTempDir();
    const unpackedDir = join(root, 'unpacked');
    const installDir = join(root, 'Clipopo-win32-x64');
    await mkdir(join(unpackedDir, 'resources'), { recursive: true });
    await writeFile(join(unpackedDir, 'Clipopo.exe'), Buffer.alloc(128, 'x'));
    await writeFile(join(unpackedDir, 'resources', 'app.asar'), Buffer.alloc(256, 'y'));

    const progress: number[] = [];
    const stagedDir = await preStageUpdateBesideInstallTarget({
      pid: 4321,
      platform: 'win32',
      installTarget: installDir,
      unpackedDir,
      onProgress: (copied) => progress.push(copied),
    });

    expect(stagedDir).toBe(`${installDir}.new.4321`);
    expect((await readFile(join(stagedDir, 'Clipopo.exe'))).byteLength).toBe(128);
    expect((await readFile(join(stagedDir, 'resources', 'app.asar'))).byteLength).toBe(256);
    expect(progress[0]).toBe(0);
    expect(progress.at(-1)).toBe(384);
  });
});
