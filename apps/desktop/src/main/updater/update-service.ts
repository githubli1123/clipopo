import type { LoggerPort } from '@clipopo/core';
import type { ReleaseTarget } from '@clipopo/shared';
import type { ApplyUpdateResult, AppUpdateStatusDto } from '../../shared/updater-ipc-schemas.js';
import { isNewerVersion } from './semver.js';
import {
  cleanupStaleUpdateDirs,
  downloadAndStageUpdate,
  readCachedReadyUpdate,
  type ReadyUpdateRecord,
} from './update-downloader.js';
import {
  isInstallTargetWritable,
  preStageUpdateBesideInstallTarget,
  resolveInstallTarget,
  spawnSwapAndRestart,
} from './update-installer.js';
import {
  createClearedProgressPatch,
  createInitialUpdateStatus,
  fetchVerifiedLatestRelease,
  toPercent,
} from './update-service-helpers.js';

const STARTUP_CHECK_DELAY_MS = 8_000;
const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
const DEFAULT_RETRY_BACKOFF_MS: readonly number[] = [5 * 60_000, 15 * 60_000];

export interface UpdateServiceDeps {
  readonly enabled: boolean;
  readonly currentVersion: string;
  readonly target: ReleaseTarget | null;
  readonly updateServerUrl: string;
  readonly updatesDir: string;
  readonly execPath: string;
  readonly platform: NodeJS.Platform;
  readonly pid: number;
  readonly logger: LoggerPort;
  readonly publicKeys?: readonly string[];
  readonly allowInsecureLocalHttp?: boolean;
  readonly fetchImpl?: typeof fetch;
  readonly retryBackoffMs?: readonly number[];
  readonly openFolder: (folderPath: string) => Promise<void>;
  readonly quitApp: () => void;
  readonly onStatusChange?: (status: AppUpdateStatusDto) => void;
  readonly extractArchive?: (
    zipPath: string,
    unpackedDir: string,
    target: ReleaseTarget,
  ) => Promise<void>;
  readonly checkWritable?: (targetPath: string, platform: NodeJS.Platform) => Promise<boolean>;
  readonly preStageUpdate?: typeof preStageUpdateBesideInstallTarget;
  readonly spawnSwap?: typeof spawnSwapAndRestart;
}

export class UpdateService {
  private startupTimer: NodeJS.Timeout | null = null;
  private intervalTimer: NodeJS.Timeout | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private started = false;
  private consecutiveFailures = 0;
  private checkInFlight: Promise<AppUpdateStatusDto> | null = null;
  private readyUpdate: ReadyUpdateRecord | null = null;
  private status: AppUpdateStatusDto;

  constructor(private readonly deps: UpdateServiceDeps) {
    this.status = createInitialUpdateStatus(deps.currentVersion);
  }

  getStatus(): AppUpdateStatusDto {
    return { ...this.status };
  }

  private setStatus(next: Partial<AppUpdateStatusDto>): AppUpdateStatusDto {
    this.status = { ...this.status, ...next, currentVersion: this.deps.currentVersion };
    this.deps.onStatusChange?.(this.getStatus());
    return this.getStatus();
  }

  async restoreCachedReadyUpdate(): Promise<void> {
    if (!this.deps.target) return;
    const cached = await readCachedReadyUpdate(this.deps.updatesDir, this.deps.target);
    if (!cached) return;
    if (!isNewerVersion(cached.version, this.deps.currentVersion)) {
      await cleanupStaleUpdateDirs(this.deps.updatesDir, null);
      return;
    }
    this.readyUpdate = cached;
    const canAutoInstall = await this.computeCanAutoInstall();
    this.setStatus({
      status: 'ready',
      availableVersion: cached.version,
      notes: cached.notes || null,
      canAutoInstall,
      progress: 100,
      transferredBytes: cached.size,
      totalBytes: cached.size,
      installStage: null,
      error: null,
    });
  }

  start(): void {
    if (!this.deps.enabled || !this.deps.target) return;
    this.started = true;
    void this.restoreCachedReadyUpdate().catch((error: unknown) => {
      this.deps.logger.warn('failed to restore cached update', { error });
    });
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null;
      void this.checkAndDownload();
    }, STARTUP_CHECK_DELAY_MS);
    this.startupTimer.unref();

    this.intervalTimer = setInterval(() => {
      void this.checkAndDownload();
    }, CHECK_INTERVAL_MS);
    this.intervalTimer.unref();
  }

  private clearRetryTimer(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private scheduleRetryIfNeeded(): void {
    if (!this.started || this.readyUpdate !== null || this.retryTimer !== null) return;
    const schedule = this.deps.retryBackoffMs ?? DEFAULT_RETRY_BACKOFF_MS;
    const delayMs = schedule[this.consecutiveFailures];
    if (delayMs === undefined) return;
    this.consecutiveFailures += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.checkAndDownload();
    }, delayMs);
    this.retryTimer.unref();
  }

  dispose(): void {
    this.started = false;
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.intervalTimer) {
      clearInterval(this.intervalTimer);
      this.intervalTimer = null;
    }
    this.clearRetryTimer();
  }

  private async computeCanAutoInstall(): Promise<boolean> {
    const installTarget = resolveInstallTarget(this.deps.execPath, this.deps.platform);
    if (!installTarget) return false;
    const checker = this.deps.checkWritable ?? isInstallTargetWritable;
    return checker(installTarget, this.deps.platform);
  }

  checkAndDownload(): Promise<AppUpdateStatusDto> {
    if (this.checkInFlight) return this.checkInFlight;
    this.checkInFlight = this.runCheckAndDownload().finally(() => {
      this.checkInFlight = null;
    });
    return this.checkInFlight;
  }

  private async runCheckAndDownload(): Promise<AppUpdateStatusDto> {
    const target = this.deps.target;
    if (!this.deps.enabled || !target || this.status.status === 'installing') {
      return this.getStatus();
    }

    const hadReady = this.readyUpdate !== null;
    if (!hadReady) {
      this.setStatus({ status: 'checking', ...createClearedProgressPatch(), error: null });
    }

    const fetchLatest = () =>
      fetchVerifiedLatestRelease({
        target,
        updateServerUrl: this.deps.updateServerUrl,
        publicKeys: this.deps.publicKeys,
        fetchImpl: this.deps.fetchImpl,
        logger: this.deps.logger,
      });

    try {
      const latest = await fetchLatest();
      this.consecutiveFailures = 0;
      this.clearRetryTimer();
      if (!latest || !isNewerVersion(latest.manifest.version, this.deps.currentVersion)) {
        return hadReady ? this.getStatus() : this.setStatus({ status: 'idle', error: null });
      }
      if (this.readyUpdate?.version === latest.manifest.version) return this.getStatus();
      const asset = latest.manifest.assets[target];
      const downloadUrl = latest.response.downloadUrls[target];
      if (!asset || !downloadUrl) {
        return hadReady ? this.getStatus() : this.setStatus({ status: 'idle', error: null });
      }

      if (!hadReady) {
        this.setStatus({
          status: 'downloading',
          availableVersion: latest.manifest.version,
          notes: latest.manifest.notes || null,
          progress: 0,
          transferredBytes: 0,
          totalBytes: asset.size,
          installStage: null,
          error: null,
        });
      }

      let lastDlPercent = -1;
      const staged = await downloadAndStageUpdate({
        updatesDir: this.deps.updatesDir,
        version: latest.manifest.version,
        notes: latest.manifest.notes,
        target,
        asset,
        initialUrl: downloadUrl,
        updateServerUrl: this.deps.updateServerUrl,
        allowInsecureLocalHttp: this.deps.allowInsecureLocalHttp ?? false,
        refreshUrl: async () => {
          const refreshed = await fetchLatest();
          if (!refreshed || refreshed.manifest.version !== latest.manifest.version) return null;
          return refreshed.response.downloadUrls[target] ?? null;
        },
        logger: this.deps.logger,
        fetchImpl: this.deps.fetchImpl,
        extractArchive: this.deps.extractArchive,
        onDownloadProgress: hadReady
          ? undefined
          : (transferredBytes, totalBytes) => {
              const percent = toPercent(transferredBytes, totalBytes);
              if (percent === lastDlPercent) return;
              lastDlPercent = percent ?? -1;
              this.setStatus({
                status: 'downloading',
                progress: percent,
                transferredBytes,
                totalBytes,
                installStage: null,
                error: null,
              });
            },
        onPhaseChange: hadReady
          ? undefined
          : (phase) =>
              this.setStatus({ status: phase, progress: null, installStage: null, error: null }),
      });

      this.readyUpdate = staged;
      const canAutoInstall = await this.computeCanAutoInstall();
      return this.setStatus({
        status: 'ready',
        availableVersion: staged.version,
        notes: staged.notes || null,
        canAutoInstall,
        progress: 100,
        transferredBytes: staged.size,
        totalBytes: staged.size,
        installStage: null,
        error: null,
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.deps.logger.warn('silent update check/download failed', { message });
      if (hadReady) return this.getStatus();
      this.scheduleRetryIfNeeded();
      return this.setStatus({ status: 'error', ...createClearedProgressPatch(), error: message });
    }
  }

  async applyUpdate(): Promise<ApplyUpdateResult> {
    const ready = this.readyUpdate;
    if (!ready) throw new Error('No verified update is ready to install');

    const installTarget = resolveInstallTarget(this.deps.execPath, this.deps.platform);
    const canInstall =
      installTarget !== null &&
      (await (this.deps.checkWritable ?? isInstallTargetWritable)(
        installTarget,
        this.deps.platform,
      ));

    if (!canInstall || !installTarget) {
      await this.deps.openFolder(ready.unpackedDir);
      return {
        action: 'opened_folder',
        message: '当前安装目录只读，已打开新版文件夹，请手动替换覆盖。',
      };
    }

    this.setStatus({
      status: 'installing',
      installStage: 'preparing',
      progress: this.deps.platform === 'win32' ? 0 : null,
      transferredBytes: 0,
      totalBytes: ready.size,
      error: null,
    });

    const preStager = this.deps.preStageUpdate ?? preStageUpdateBesideInstallTarget;
    let lastPrepPercent = -1;
    let preStagedDir: string;
    try {
      preStagedDir = await preStager({
        pid: this.deps.pid,
        platform: this.deps.platform,
        installTarget,
        unpackedDir: ready.unpackedDir,
        onProgress: (copiedBytes, totalBytes) => {
          const percent = toPercent(copiedBytes, totalBytes);
          if (percent === lastPrepPercent) return;
          lastPrepPercent = percent ?? -1;
          this.setStatus({
            status: 'installing',
            installStage: 'preparing',
            progress: percent,
            transferredBytes: copiedBytes,
            totalBytes,
            error: null,
          });
        },
      });
    } catch (error: unknown) {
      this.setStatus({
        status: 'ready',
        availableVersion: ready.version,
        notes: ready.notes || null,
        progress: 100,
        transferredBytes: ready.size,
        totalBytes: ready.size,
        installStage: null,
        error: null,
      });
      throw error;
    }

    this.setStatus({
      status: 'installing',
      installStage: 'restarting',
      progress: 100,
      transferredBytes: ready.size,
      totalBytes: ready.size,
      error: null,
    });

    const spawner = this.deps.spawnSwap ?? spawnSwapAndRestart;
    await spawner({
      pid: this.deps.pid,
      platform: this.deps.platform,
      installTarget,
      unpackedDir: ready.unpackedDir,
      stageDir: ready.stageDir,
      updatesDir: this.deps.updatesDir,
      preStagedDir,
    });
    setTimeout(() => {
      this.deps.quitApp();
    }, 150);
    return { action: 'restarting' };
  }
}
