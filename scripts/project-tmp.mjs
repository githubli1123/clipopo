import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

export function projectTmp(...parts) {
  const dir = join(import.meta.dirname, '..', 'tmp', ...parts);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

// Scope temporary files to Vitest workers, including on Windows.
export function testTempEnv(app) {
  const dir = projectTmp('tests', app);
  return { TMPDIR: dir, TMP: dir, TEMP: dir };
}
