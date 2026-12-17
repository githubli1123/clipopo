import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import eslintConfigPrettier from 'eslint-config-prettier';
import { createTypeScriptImportResolver } from 'eslint-import-resolver-typescript';
import boundaries from 'eslint-plugin-boundaries';
import { importX } from 'eslint-plugin-import-x';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

const NODE_BUILTIN_PATHS = [
  { name: 'fs', message: 'Direct fs access is forbidden in this layer.' },
  { name: 'path', message: 'Direct path access is forbidden in this layer.' },
  { name: 'crypto', message: 'Direct crypto access is forbidden in this layer.' },
  { name: 'child_process', message: 'Direct child_process access is forbidden in this layer.' },
  { name: 'http', message: 'Direct http access is forbidden in this layer.' },
  { name: 'https', message: 'Direct https access is forbidden in this layer.' },
  { name: 'os', message: 'Direct os access is forbidden in this layer.' },
];

const NODE_BUILTIN_PATTERNS = [
  { group: ['node:*'], message: 'Node built-ins are forbidden in this layer.' },
];

export default defineConfig(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/out/**',
      '**/build/**',
      '**/.turbo/**',
      '**/coverage/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked.map((config) => ({
    ...config,
    files: ['**/*.ts', '**/*.tsx'],
  })),
  {
    files: ['**/*.ts', '**/*.tsx'],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      'import-x': importX,
      boundaries,
    },
    settings: {
      'import-x/resolver-next': [
        createTypeScriptImportResolver({
          alwaysTryTypes: true,
          noWarnOnMultipleProjects: true,
          project: [
            'tsconfig.base.json',
            'packages/*/tsconfig.json',
            'apps/*/tsconfig.json',
            'apps/desktop/tsconfig.shared.json',
          ],
        }),
      ],
      'boundaries/root-path': import.meta.dirname,
      'boundaries/elements': [
        { type: 'shared', pattern: 'packages/shared/src/**' },
        { type: 'site-specs', pattern: 'packages/site-specs/src/**' },
        { type: 'core', pattern: 'packages/core/src/**' },
        { type: 'capture-engine', pattern: 'packages/capture-engine/src/**' },
        { type: 'clip-engine', pattern: 'packages/clip-engine/src/**' },
        { type: 'desktop-shared', pattern: 'apps/desktop/src/shared/**', stopMatching: true },
        { type: 'desktop-main', pattern: 'apps/desktop/src/main/**', stopMatching: true },
        { type: 'desktop-preload', pattern: 'apps/desktop/src/preload/**', stopMatching: true },
        { type: 'desktop-renderer', pattern: 'apps/desktop/src/renderer/**', stopMatching: true },
        {
          type: 'app',
          partialMatch: false,
          pattern: 'apps/(*)/src/**',
          capture: ['appName'],
        },
      ],
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/ban-ts-comment': [
        'error',
        {
          'ts-ignore': true,
          'ts-nocheck': true,
          'ts-expect-error': 'allow-with-description',
        },
      ],
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      eqeqeq: ['error', 'always'],
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'no-console': ['error', { allow: ['warn', 'error', 'info'] }],
      'max-depth': ['error', 4],
      'max-lines': ['error', { max: 350, skipBlankLines: true, skipComments: true }],
      'no-restricted-properties': [
        'error',
        {
          object: 'process',
          property: 'env',
          message: 'Read process.env only inside dedicated env.ts config modules.',
        },
      ],
      'import-x/no-cycle': ['error', { maxDepth: 4 }],
      'boundaries/dependencies': [
        'error',
        {
          default: 'disallow',
          policies: [
            {
              from: { element: { type: 'shared' } },
              allow: { to: { element: { type: 'shared' } } },
            },
            {
              from: { element: { type: 'site-specs' } },
              allow: { to: { element: { types: ['site-specs', 'shared'] } } },
            },
            {
              from: { element: { type: 'core' } },
              allow: { to: { element: { types: ['core', 'shared'] } } },
            },
            {
              from: { element: { type: 'capture-engine' } },
              allow: { to: { element: { types: ['capture-engine', 'site-specs', 'shared'] } } },
            },
            {
              from: { element: { type: 'clip-engine' } },
              allow: { to: { element: { types: ['clip-engine', 'site-specs', 'shared'] } } },
            },
            {
              from: { element: { type: 'desktop-shared' } },
              allow: { to: { element: { types: ['desktop-shared', 'shared'] } } },
            },
            {
              from: { element: { type: 'desktop-main' } },
              allow: {
                to: {
                  element: {
                    types: [
                      'desktop-main',
                      'desktop-shared',
                      'core',
                      'capture-engine',
                      'clip-engine',
                      'site-specs',
                      'shared',
                    ],
                  },
                },
              },
            },
            {
              from: { element: { type: 'desktop-preload' } },
              allow: {
                to: { element: { types: ['desktop-preload', 'desktop-shared', 'shared'] } },
              },
            },
            {
              from: { element: { type: 'desktop-renderer' } },
              allow: {
                to: { element: { types: ['desktop-renderer', 'desktop-shared', 'shared'] } },
              },
            },
            {
              from: { element: { type: 'app' } },
              allow: {
                to: {
                  element: [
                    { type: 'app', captured: { appName: '{{ from.element.captured.appName }}' } },
                    { types: ['core', 'capture-engine', 'clip-engine', 'site-specs', 'shared'] },
                  ],
                },
              },
            },
          ],
        },
      ],
    },
  },
  {
    files: ['packages/shared/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'react', message: 'packages/shared must remain UI-agnostic.' },
            { name: 'react-dom', message: 'packages/shared must remain UI-agnostic.' },
            { name: 'electron', message: 'packages/shared cannot import electron.' },
            ...NODE_BUILTIN_PATHS,
          ],
          patterns: [
            ...NODE_BUILTIN_PATTERNS,
            {
              group: ['@clipopo/*'],
              message: 'packages/shared must have zero internal dependencies.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['packages/site-specs/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'react', message: 'packages/site-specs must remain UI-agnostic.' },
            { name: 'react-dom', message: 'packages/site-specs must remain UI-agnostic.' },
            { name: 'electron', message: 'packages/site-specs cannot import electron.' },
            { name: 'linkedom', message: 'packages/site-specs cannot import linkedom.' },
            { name: 'defuddle', message: 'packages/site-specs cannot import defuddle.' },
            ...NODE_BUILTIN_PATHS,
          ],
          patterns: [
            ...NODE_BUILTIN_PATTERNS,
            {
              group: [
                '@clipopo/core',
                '@clipopo/capture-engine',
                '@clipopo/clip-engine',
                '@clipopo/desktop',
                '@clipopo/server',
              ],
              message: 'packages/site-specs can depend only on @clipopo/shared.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['packages/core/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'react', message: 'packages/core must remain UI-agnostic.' },
            { name: 'react-dom', message: 'packages/core must remain UI-agnostic.' },
            { name: 'electron', message: 'packages/core cannot import electron.' },
            ...NODE_BUILTIN_PATHS,
          ],
          patterns: [
            ...NODE_BUILTIN_PATTERNS,
            {
              group: ['@clipopo/site-specs', '@clipopo/desktop', '@clipopo/server'],
              message: 'packages/core cannot depend on site specs or app layers.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['packages/capture-engine/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'react', message: 'packages/capture-engine must remain UI-agnostic.' },
            { name: 'react-dom', message: 'packages/capture-engine must remain UI-agnostic.' },
            { name: 'electron', message: 'packages/capture-engine cannot import electron.' },
            {
              name: 'linkedom',
              message: 'packages/capture-engine runtime must remain free of linkedom.',
            },
            {
              name: 'defuddle',
              message: 'packages/capture-engine runtime must remain free of defuddle.',
            },
            ...NODE_BUILTIN_PATHS,
          ],
          patterns: [
            ...NODE_BUILTIN_PATTERNS,
            {
              group: [
                '@clipopo/core',
                '@clipopo/clip-engine',
                '@clipopo/desktop',
                '@clipopo/server',
              ],
              message: 'packages/capture-engine can depend only on @clipopo/shared.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['packages/capture-engine/src/**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'react', message: 'packages/capture-engine tests cannot import React.' },
            {
              name: 'react-dom',
              message: 'packages/capture-engine tests cannot import React DOM.',
            },
            { name: 'electron', message: 'packages/capture-engine tests cannot import electron.' },
          ],
          patterns: [
            {
              group: [
                '@clipopo/core',
                '@clipopo/clip-engine',
                '@clipopo/desktop',
                '@clipopo/server',
              ],
              message: 'packages/capture-engine tests can depend only on @clipopo/shared.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['packages/clip-engine/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'react', message: 'packages/clip-engine must remain UI-agnostic.' },
            { name: 'react-dom', message: 'packages/clip-engine must remain UI-agnostic.' },
            { name: 'electron', message: 'packages/clip-engine cannot import electron.' },
            ...NODE_BUILTIN_PATHS,
          ],
          patterns: [
            ...NODE_BUILTIN_PATTERNS,
            {
              group: ['@clipopo/core', '@clipopo/desktop', '@clipopo/server'],
              message: 'packages/clip-engine can depend only on @clipopo/shared.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['apps/desktop/src/shared/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'react', message: 'apps/desktop/src/shared must remain UI-agnostic.' },
            { name: 'react-dom', message: 'apps/desktop/src/shared must remain UI-agnostic.' },
            { name: 'electron', message: 'apps/desktop/src/shared cannot import electron.' },
            {
              name: '@clipopo/core',
              message: 'apps/desktop/src/shared cannot depend on @clipopo/core.',
            },
            {
              name: '@clipopo/site-specs',
              message: 'apps/desktop/src/shared cannot depend on @clipopo/site-specs.',
            },
            ...NODE_BUILTIN_PATHS,
          ],
          patterns: NODE_BUILTIN_PATTERNS,
        },
      ],
    },
  },
  {
    files: ['apps/desktop/src/preload/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'react', message: 'Preload cannot import React.' },
            { name: 'react-dom', message: 'Preload cannot import React DOM.' },
            {
              name: '@clipopo/site-specs',
              message: 'Preload cannot import @clipopo/site-specs.',
            },
            ...NODE_BUILTIN_PATHS,
          ],
          patterns: NODE_BUILTIN_PATTERNS,
        },
      ],
    },
  },
  {
    files: ['apps/desktop/src/renderer/**/*.{ts,tsx}'],
    plugins: {
      'react-hooks': reactHooks,
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'electron', message: 'Renderer cannot import electron directly.' },
            {
              name: '@clipopo/core',
              message:
                'Renderer cannot import @clipopo/core directly; use preload IPC and @clipopo/shared.',
            },
            {
              name: '@clipopo/site-specs',
              message: 'Renderer cannot import @clipopo/site-specs.',
            },
            {
              name: 'react',
              importNames: ['useEffect'],
              message:
                'Avoid useEffect in UI components; isolate unavoidable external subscriptions in renderer/src/hooks/.',
            },
            ...NODE_BUILTIN_PATHS,
          ],
          patterns: NODE_BUILTIN_PATTERNS,
        },
      ],
    },
  },
  {
    files: ['apps/desktop/src/renderer/src/hooks/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'electron', message: 'Renderer cannot import electron directly.' },
            {
              name: '@clipopo/core',
              message:
                'Renderer cannot import @clipopo/core directly; use preload IPC and @clipopo/shared.',
            },
            {
              name: '@clipopo/site-specs',
              message: 'Renderer cannot import @clipopo/site-specs.',
            },
            ...NODE_BUILTIN_PATHS,
          ],
          patterns: NODE_BUILTIN_PATTERNS,
        },
      ],
    },
  },
  {
    files: ['**/env.ts', '**/*.config.{ts,js,mjs}', 'scripts/**/*.{js,mjs}'],
    rules: {
      'no-restricted-properties': 'off',
    },
  },
  {
    files: ['**/*.{js,mjs,cjs}'],
    languageOptions: {
      globals: {
        process: 'readonly',
        console: 'readonly',
        Buffer: 'readonly',
      },
    },
  },
  {
    files: ['**/*.test.{ts,tsx}', '**/*.spec.{ts,tsx}'],
    rules: {
      'max-lines': 'off',
    },
  },
  eslintConfigPrettier,
);
