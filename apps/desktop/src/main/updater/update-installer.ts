import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, chmod, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export function resolveInstallTarget(execPath: string, platform: NodeJS.Platform): string | null {
  if (platform === 'darwin') {
    const marker = '.app/Contents/MacOS/';
    const idx = execPath.indexOf(marker);
    if (idx === -1) return null;
    return execPath.slice(0, idx + '.app'.length);
  }
  if (platform === 'win32') {
    return dirname(execPath);
  }
  return null;
}

export async function isInstallTargetWritable(
  targetPath: string,
  platform: NodeJS.Platform,
): Promise<boolean> {
  const checkDir = platform === 'darwin' ? dirname(targetPath) : targetPath;
  try {
    await access(checkDir, constants.W_OK);
    return true;
  } catch {
    return false;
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

function buildDarwinScript(): string {
  return [
    '#!/bin/sh',
    'set -u',
    'OLD_PID="$1"',
    'INSTALL_APP="$2"',
    'NEW_APP="$3"',
    'STAGE_DIR="$4"',
    'BACKUP_APP="${INSTALL_APP}.bak.$$"',
    'i=0',
    'while kill -0 "$OLD_PID" 2>/dev/null && [ "$i" -lt 120 ]; do',
    '  sleep 0.25',
    '  i=$((i + 1))',
    'done',
    'if [ ! -d "$NEW_APP" ]; then exit 1; fi',
    'rm -rf "$BACKUP_APP"',
    'if ! mv "$INSTALL_APP" "$BACKUP_APP"; then exit 1; fi',
    'if ! mv "$NEW_APP" "$INSTALL_APP"; then',
    '  mv "$BACKUP_APP" "$INSTALL_APP" || true',
    '  exit 1',
    'fi',
    'rm -rf "$BACKUP_APP"',
    'open -n "$INSTALL_APP" >/dev/null 2>&1 || true',
    'rm -rf "$STAGE_DIR"',
    '',
  ].join('\n');
}

function buildWin32Script(): string {
  return [
    '@echo off',
    'setlocal',
    'set "OLD_PID=%~1"',
    'set "INSTALL_DIR=%~2"',
    'set "NEW_DIR=%~3"',
    'set "STAGE_DIR=%~4"',
    'set "BACKUP_DIR=%INSTALL_DIR%.bak"',
    'set /a COUNT=0',
    ':waitloop',
    'tasklist /FI "PID eq %OLD_PID%" 2>NUL | find "%OLD_PID%" >NUL',
    'if errorlevel 1 goto swap',
    'set /a COUNT+=1',
    'if %COUNT% GEQ 120 goto swap',
    'ping -n 1 -w 250 127.0.0.1 >NUL',
    'goto waitloop',
    ':swap',
    'if not exist "%NEW_DIR%\\Clipopo.exe" exit /b 1',
    'if exist "%BACKUP_DIR%" rmdir /s /q "%BACKUP_DIR%"',
    'move "%INSTALL_DIR%" "%BACKUP_DIR%" >NUL || exit /b 1',
    'move "%NEW_DIR%" "%INSTALL_DIR%" >NUL',
    'if errorlevel 1 (',
    '  move "%BACKUP_DIR%" "%INSTALL_DIR%" >NUL',
    '  exit /b 1',
    ')',
    'rmdir /s /q "%BACKUP_DIR%" >NUL 2>&1',
    'start "" "%INSTALL_DIR%\\Clipopo.exe"',
    'rmdir /s /q "%STAGE_DIR%" >NUL 2>&1',
    '',
  ].join('\r\n');
}

export async function spawnSwapAndRestart(input: SpawnSwapInput): Promise<void> {
  await mkdir(input.updatesDir, { recursive: true });
  if (input.platform === 'darwin') {
    const scriptPath = join(input.updatesDir, 'apply-update.sh');
    await writeFile(scriptPath, buildDarwinScript(), { encoding: 'utf8', mode: 0o755 });
    await chmod(scriptPath, 0o755);
    const newApp = join(input.unpackedDir, 'Clipopo.app');
    const child = spawn(
      '/bin/sh',
      [scriptPath, String(input.pid), input.installTarget, newApp, input.stageDir],
      {
        detached: true,
        stdio: 'ignore',
      },
    );
    child.unref();
    return;
  }

  if (input.platform === 'win32') {
    const scriptPath = join(input.updatesDir, 'apply-update.cmd');
    await writeFile(scriptPath, buildWin32Script(), 'utf8');
    const child = spawn(
      'cmd.exe',
      ['/c', scriptPath, String(input.pid), input.installTarget, input.unpackedDir, input.stageDir],
      {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      },
    );
    child.unref();
    return;
  }

  throw new Error(`Auto-install not supported on platform: ${input.platform}`);
}
