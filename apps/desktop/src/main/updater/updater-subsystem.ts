import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import type { ReleaseTarget } from '@clipopo/shared';
import { app, net, shell } from 'electron';
import type { AppUpdateStatusDto } from '../../shared/updater-ipc-schemas.js';
import { UpdateService } from './update-service.js';

function resolveReleaseTarget(platform: NodeJS.Platform, arch: string): ReleaseTarget | null {
  if (platform === 'darwin' && arch === 'arm64') return 'darwin-arm64';
  if (platform === 'darwin' && arch === 'x64') return 'darwin-x64';
  if (platform === 'win32' && arch === 'x64') return 'win32-x64';
  return null;
}

export function createUpdaterSubsystem(deps: {
  readonly userDataDir: string;
  readonly updateServerUrl: string;
  readonly enableDevUpdater: boolean;
  readonly logger: LoggerPort;
  readonly onStatusChange: (status: AppUpdateStatusDto) => void;
}): UpdateService {
  const allowInsecureLocalHttp = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(
    deps.updateServerUrl,
  );
  return new UpdateService({
    enabled: app.isPackaged || deps.enableDevUpdater,
    currentVersion: app.getVersion() || '0.0.0',
    target: resolveReleaseTarget(process.platform, process.arch),
    updateServerUrl: deps.updateServerUrl,
    updatesDir: join(deps.userDataDir, 'updates'),
    execPath: process.execPath,
    platform: process.platform,
    pid: process.pid,
    logger: deps.logger,
    allowInsecureLocalHttp,
    fetchImpl: (input, init) => net.fetch(input instanceof URL ? input.toString() : input, init),
    openFolder: async (folderPath) => {
      await shell.openPath(folderPath);
    },
    quitApp: () => app.quit(),
    onStatusChange: deps.onStatusChange,
  });
}
