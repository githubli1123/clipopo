import { constants } from 'node:fs';
import { access, chmod, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { ToolchainResolverPort } from '@clipopo/core';
import {
  createAppError,
  err,
  ok,
  type AppError,
  type ExternalToolName,
  type Result,
  type ToolchainSource,
  type ToolchainStatus,
  type ToolProbeStatus,
} from '@clipopo/shared';
import { getSystemPathEnv } from '../env.js';
import { runProcess } from './process-runner.js';

export interface ToolchainResolverOptions {
  readonly userDataBinDir: string;
  readonly bundledBinDir: string;
  readonly envOverrides?: Partial<Record<ExternalToolName, string>>;
  readonly getUserOverrides?: () => Partial<Record<ExternalToolName, string>>;
  readonly pathEnv?: string;
  readonly platform?: NodeJS.Platform;
  readonly runVersionProbe?: (
    tool: ExternalToolName,
    execPath: string,
  ) => Promise<string | undefined>;
}

interface ResolvedCandidate {
  readonly path: string;
  readonly source: Exclude<ToolchainSource, 'missing'>;
}

function candidateExecutableNames(tool: ExternalToolName, platform: NodeJS.Platform): string[] {
  const isWin = platform === 'win32';
  switch (tool) {
    case 'ffmpeg':
      return isWin ? ['ffmpeg.exe'] : ['ffmpeg'];
    case 'ffprobe':
      return isWin ? ['ffprobe.exe'] : ['ffprobe'];
    case 'yt-dlp':
      if (isWin) return ['yt-dlp.exe'];
      if (platform === 'darwin') return ['yt-dlp_macos', 'yt-dlp'];
      return ['yt-dlp'];
    case 'js-runtime':
      return isWin ? ['deno.exe', 'qjs.exe', 'node.exe'] : ['deno', 'qjs', 'node'];
  }
}

async function isExistingFile(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    return info.isFile();
  } catch {
    return false;
  }
}

async function ensureExecutableIfNeeded(
  filePath: string,
  source: Exclude<ToolchainSource, 'missing'>,
  platform: NodeJS.Platform,
): Promise<void> {
  if (platform === 'win32' || (source !== 'user_data' && source !== 'bundled')) {
    return;
  }
  try {
    await access(filePath, constants.X_OK);
  } catch {
    await chmod(filePath, 0o755).catch(() => undefined);
  }
}

function versionArgsForTool(tool: ExternalToolName): readonly string[] {
  if (tool === 'ffmpeg' || tool === 'ffprobe') {
    return ['-version'];
  }
  return ['--version'];
}

function extractFirstVersionLine(output: string): string | undefined {
  const first = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  return first ? first.slice(0, 120) : undefined;
}

async function defaultVersionProbe(
  tool: ExternalToolName,
  execPath: string,
): Promise<string | undefined> {
  const res = await runProcess({
    command: execPath,
    args: versionArgsForTool(tool),
    timeoutMs: 30000,
    maxOutputBytes: 64 * 1024,
  });
  if (res.exitCode !== 0) {
    return undefined;
  }
  return extractFirstVersionLine(res.stdout || res.stderr);
}

export class ToolchainResolver implements ToolchainResolverPort {
  private readonly platform: NodeJS.Platform;
  private readonly pathEnv: string;
  private readonly runVersionProbe: (
    tool: ExternalToolName,
    execPath: string,
  ) => Promise<string | undefined>;

  constructor(private readonly options: ToolchainResolverOptions) {
    this.platform = options.platform ?? process.platform;
    this.pathEnv = options.pathEnv ?? getSystemPathEnv();
    this.runVersionProbe = options.runVersionProbe ?? defaultVersionProbe;
  }

  private async locate(tool: ExternalToolName): Promise<ResolvedCandidate | null> {
    const userOverride = this.options.getUserOverrides?.()[tool]?.trim();
    const envOverride = this.options.envOverrides?.[tool]?.trim();
    for (const overridePath of [userOverride, envOverride]) {
      if (overridePath && (await isExistingFile(overridePath))) {
        return { path: overridePath, source: 'override' };
      }
    }

    const names = candidateExecutableNames(tool, this.platform);
    const localDirs: ReadonlyArray<{
      readonly dir: string;
      readonly source: 'user_data' | 'bundled';
    }> = [
      { dir: this.options.userDataBinDir, source: 'user_data' },
      { dir: this.options.bundledBinDir, source: 'bundled' },
    ];
    for (const entry of localDirs) {
      if (!entry.dir) continue;
      for (const name of names) {
        const fullPath = join(entry.dir, name);
        if (await isExistingFile(fullPath)) {
          await ensureExecutableIfNeeded(fullPath, entry.source, this.platform);
          return { path: fullPath, source: entry.source };
        }
      }
    }

    const sep = this.platform === 'win32' ? ';' : ':';
    const pathDirs = this.pathEnv
      .split(sep)
      .map((d) => d.trim())
      .filter((d) => d.length > 0);
    for (const dir of pathDirs) {
      for (const name of names) {
        const fullPath = join(dir, name);
        if (await isExistingFile(fullPath)) {
          return { path: fullPath, source: 'path' };
        }
      }
    }

    return null;
  }

  async resolveToolPath(tool: ExternalToolName): Promise<Result<string, AppError>> {
    const found = await this.locate(tool);
    if (!found) {
      return err(
        createAppError('NOT_FOUND', `External tool "${tool}" not found`, { retryable: false }),
      );
    }
    return ok(found.path);
  }

  async isToolReady(tool: ExternalToolName): Promise<boolean> {
    return (await this.probeTool(tool)).ready;
  }

  async probeTool(tool: ExternalToolName): Promise<ToolProbeStatus> {
    const found = await this.locate(tool);
    if (!found) {
      return { tool, ready: false, source: 'missing' };
    }
    const version = await this.runVersionProbe(tool, found.path).catch(() => undefined);
    return {
      tool,
      ready: Boolean(version?.trim()),
      source: found.source,
      path: found.path,
      ...(version ? { version } : {}),
    };
  }

  async probeAll(): Promise<ToolchainStatus> {
    const [ffmpeg, ffprobe, ytdlp, jsRuntime] = await Promise.all([
      this.probeTool('ffmpeg'),
      this.probeTool('ffprobe'),
      this.probeTool('yt-dlp'),
      this.probeTool('js-runtime'),
    ]);
    return { ffmpeg, ffprobe, ytdlp, jsRuntime };
  }
}
