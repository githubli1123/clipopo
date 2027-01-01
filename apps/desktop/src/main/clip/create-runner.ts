import { join } from 'node:path';
import type { VideoCollector } from './execute-video.js';
import type { LoggerPort } from '@clipopo/core';
import type { SiteSpec, VideoClipSettings } from '@clipopo/shared';
import { powerSaveBlocker } from 'electron';
import { getBrowserTabService } from '../browser/browser-window-host.js';
import type { LocalStore } from '../db/local-store.js';
import type { CasBlobStore } from '../storage/cas-blob-store.js';
import { RunnerClient } from '../sync/runner-client.js';
import type { SyncEngine } from '../sync/sync-engine.js';
import { DesktopRunner } from './desktop-runner.js';
import { createElectronCapturer } from './electron-capturer.js';
import { createAssetFetcher } from './media-archiver.js';
import { RunnerFailures } from './runner-failures.js';
import { readVerificationPage } from './verification-page.js';

export function createRunner(deps: {
  logger: LoggerPort;
  userDataDir: string;
  collectVideo: VideoCollector;
  localStore: LocalStore;
  cas: CasBlobStore;
  syncEngine: SyncEngine;
  getSiteSpecs: () => readonly SiteSpec[];
  settings: () => VideoClipSettings;
  onChange: () => void;
}) {
  const { logger, cas, userDataDir } = deps;
  const { capturer, imageFetcher } = createElectronCapturer(logger, deps);
  const client = new RunnerClient();
  const runner = new DesktopRunner({
    ...deps,
    client,
    capturer,
    fetchAsset: createAssetFetcher(logger, cas),
    failures: new RunnerFailures(join(userDataDir, 'runner-failures'), logger),
    openVerification: (url, onClose) => {
      const tab = getBrowserTabService(logger).openOrFocusTab(url, onClose);
      return () => readVerificationPage(tab, url, deps.getSiteSpecs(), logger);
    },
    preventSleep: () => {
      const id = powerSaveBlocker.start('prevent-app-suspension');
      return () => powerSaveBlocker.stop(id);
    },
  });
  return { client, runner, imageFetcher };
}
