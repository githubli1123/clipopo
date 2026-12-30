import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { LoggerPort } from '@clipopo/core';
import type { AppErrorCode } from '@clipopo/shared';

const ttl = 15 * 60_000;
export class RunnerFailures {
  constructor(
    private readonly dir: string,
    private readonly logger: LoggerPort,
  ) {}
  async sweep() {
    try {
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      for (const file of await readdir(this.dir)) {
        if (!/^[a-f0-9-]{36}\.json$/.test(file)) continue;
        const path = join(this.dir, file);
        const info = await stat(path);
        if (Date.now() - info.mtimeMs >= ttl) await rm(path, { force: true });
      }
    } catch (error) {
      this.logger.warn('runner marker cleanup failed', { error });
    }
  }
  async record(stage: string, code: AppErrorCode) {
    try {
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      await writeFile(
        join(this.dir, randomUUID() + '.json'),
        JSON.stringify({ stage, code, time: new Date().toISOString() }),
        { mode: 0o600 },
      );
    } catch (error) {
      this.logger.warn('runner marker write failed', { error });
    }
  }
}
