import { defineConfig } from 'vitest/config';
import { testTempEnv } from '../../scripts/project-tmp.mjs';

export default defineConfig({
  test: {
    env: testTempEnv('server'),
    globalSetup: ['./src/test/global-setup.ts'],
    fileParallelism: false,
  },
});
