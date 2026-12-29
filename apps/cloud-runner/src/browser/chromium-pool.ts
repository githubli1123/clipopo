import { existsSync } from 'node:fs';
import type { LoggerPort } from '@clipopo/core';
import { throwAppError } from '@clipopo/shared';
import {
  chromium,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
} from 'playwright-core';

const SYSTEM_CHROMIUM_CANDIDATES: readonly string[] = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/google-chrome',
];

export interface ChromiumPoolOptions {
  readonly executablePath?: string;
  readonly maxJobsPerBrowser: number;
  readonly logger: LoggerPort;
}

export interface ChromiumPool {
  withContext<T>(
    contextOptions: BrowserContextOptions,
    fn: (context: BrowserContext) => Promise<T>,
  ): Promise<T>;
  close(): Promise<void>;
}

export function resolveChromiumExecutablePath(explicitPath?: string): string | undefined {
  if (explicitPath) {
    if (!existsSync(explicitPath)) {
      throwAppError(
        'INTERNAL_ERROR',
        `Configured CLOUD_RUNNER_CHROMIUM_PATH does not exist: ${explicitPath}`,
        { retryable: false },
      );
    }
    return explicitPath;
  }

  try {
    const managed = chromium.executablePath();
    if (managed && existsSync(managed)) {
      return managed;
    }
  } catch {
    // Fall back to system browser paths on local dev machines
  }

  for (const candidate of SYSTEM_CHROMIUM_CANDIDATES) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

export function createChromiumPool(options: ChromiumPoolOptions): ChromiumPool {
  const { maxJobsPerBrowser, logger } = options;
  let activeBrowser: Browser | null = null;
  let launching: Promise<Browser> | null = null;
  let jobsOnBrowser = 0;
  let activeContexts = 0;
  let closing = false;
  let recyclePending = false;

  const launchBrowser = async (): Promise<Browser> => {
    const executablePath = resolveChromiumExecutablePath(options.executablePath);
    if (!executablePath) {
      throwAppError(
        'INTERNAL_ERROR',
        'No Chromium executable found for cloud-runner. Install Playwright Chromium or set CLOUD_RUNNER_CHROMIUM_PATH.',
        { retryable: false },
      );
    }
    logger.info('launching headless chromium browser', { executablePath });
    const browser = await chromium.launch({
      headless: true,
      executablePath,
      args: [
        '--disable-dev-shm-usage',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--disable-extensions',
        '--disable-sync',
        '--mute-audio',
        '--disable-blink-features=AutomationControlled',
      ],
    });
    browser.on('disconnected', () => {
      if (activeBrowser === browser) {
        activeBrowser = null;
        jobsOnBrowser = 0;
      }
    });
    return browser;
  };

  const getBrowser = async (): Promise<Browser> => {
    if (closing) {
      throwAppError('INTERNAL_ERROR', 'Cloud runner browser pool is shutting down', {
        retryable: true,
      });
    }
    if (activeBrowser && activeBrowser.isConnected()) {
      return activeBrowser;
    }
    if (!launching) {
      launching = launchBrowser()
        .then((browser) => {
          activeBrowser = browser;
          jobsOnBrowser = 0;
          recyclePending = false;
          return browser;
        })
        .finally(() => {
          launching = null;
        });
    }
    return launching;
  };

  const maybeRecycleBrowser = async (): Promise<void> => {
    if (!recyclePending || activeContexts > 0 || !activeBrowser) {
      return;
    }
    const stale = activeBrowser;
    activeBrowser = null;
    jobsOnBrowser = 0;
    recyclePending = false;
    logger.info('recycling chromium browser instance after job budget');
    await stale.close().catch(() => undefined);
  };

  return {
    async withContext<T>(
      contextOptions: BrowserContextOptions,
      fn: (context: BrowserContext) => Promise<T>,
    ): Promise<T> {
      const browser = await getBrowser();
      activeContexts += 1;
      jobsOnBrowser += 1;
      if (jobsOnBrowser >= maxJobsPerBrowser) {
        recyclePending = true;
      }
      const context = await browser.newContext(contextOptions);
      try {
        return await fn(context);
      } finally {
        await context.close().catch(() => undefined);
        activeContexts = Math.max(0, activeContexts - 1);
        await maybeRecycleBrowser();
      }
    },

    async close(): Promise<void> {
      closing = true;
      const browser = activeBrowser ?? (launching ? await launching.catch(() => null) : null);
      activeBrowser = null;
      if (browser) {
        await browser.close().catch(() => undefined);
      }
    },
  };
}
