import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createScratchManager } from './scratch-manager.js';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe('ScratchManager', () => {
  it('deletes active scratch immediately on completion and sweeps expired failure markers after TTL', async () => {
    const root = await mkdtemp(join(tmpdir(), 'clipopo-scratch-test-'));
    tempDirs.push(root);
    let now = 1_000_000;
    const manager = createScratchManager({
      rootDir: root,
      failedTtlMs: 60_000,
      nowMs: () => now,
    });

    const okHandle = await manager.acquire('job-ok', 'lease-1');
    await writeFile(join(okHandle.dir, 'temp.bin'), 'temp-data', 'utf8');
    expect(existsSync(okHandle.dir)).toBe(true);
    await manager.complete(okHandle);
    expect(existsSync(okHandle.dir)).toBe(false);

    const failHandle = await manager.acquire('job-fail', 'lease-2');
    await writeFile(join(failHandle.dir, 'temp.bin'), 'heavy-temp', 'utf8');
    await manager.fail(failHandle, { stage: 'loading', reason: 'timeout' });
    expect(existsSync(failHandle.dir)).toBe(false);
    expect((await readdir(join(root, 'failed'))).length).toBe(1);

    // Not yet expired at +30s
    now += 30_000;
    expect(await manager.sweepExpiredFailed()).toBe(0);
    expect((await readdir(join(root, 'failed'))).length).toBe(1);

    // Expired at +65s
    now += 35_000;
    expect(await manager.sweepExpiredFailed()).toBe(1);
    expect((await readdir(join(root, 'failed'))).length).toBe(0);

    // Orphaned active dir swept on startup
    const orphan = await manager.acquire('job-crash', 'lease-3');
    expect(existsSync(orphan.dir)).toBe(true);
    expect(await manager.sweepOrphanedActive()).toBe(1);
    expect(existsSync(orphan.dir)).toBe(false);
  });
});
