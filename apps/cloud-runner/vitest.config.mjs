import { defineConfig } from 'vitest/config';
import { testTempEnv } from '../../scripts/project-tmp.mjs';

export default defineConfig({ test: { env: testTempEnv('cloud-runner') } });
