import { builtinModules } from 'node:module';
import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import eslintConfigPrettier from 'eslint-config-prettier';
import { createTypeScriptImportResolver } from 'eslint-import-resolver-typescript';
import boundaries from 'eslint-plugin-boundaries';
import { importX } from 'eslint-plugin-import-x';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

// ADR-0012. Apply one dependency list to source paths and to package imports
// (pnpm resolves the latter to dist/, outside the source element patterns).
const layers = {
  shared: { dir: 'packages/shared/src', uses: [] },
  core: { dir: 'packages/core/src', uses: ['shared'] },
  'site-specs': { dir: 'packages/site-specs/src', uses: ['shared'] },
  'capture-engine': { dir: 'packages/capture-engine/src', uses: ['shared', 'site-specs'] },
  'clip-engine': { dir: 'packages/clip-engine/src', uses: ['shared', 'site-specs'] },
  'agent-core': { dir: 'packages/agent-core/src', uses: ['shared'] },
  server: {
    dir: 'apps/server/src',
    uses: ['shared', 'core', 'site-specs', 'clip-engine', 'agent-core'],
  },
  'cloud-runner': {
    dir: 'apps/cloud-runner/src',
    uses: ['shared', 'core', 'capture-engine', 'agent-core'],
  },
  mobile: { dir: 'apps/mobile/src', uses: ['shared'] },
  'desktop-shared': { dir: 'apps/desktop/src/shared', uses: ['shared'] },
  'desktop-main': {
    dir: 'apps/desktop/src/main',
    uses: ['desktop-shared', 'shared', 'core', 'capture-engine', 'site-specs', 'agent-core'],
  },
  'desktop-renderer': { dir: 'apps/desktop/src/renderer', uses: ['desktop-shared', 'shared'] },
  'desktop-preload': { dir: 'apps/desktop/src/preload', uses: ['desktop-shared', 'shared'] },
};

const layerEntries = Object.entries(layers);
const sourceElements = layerEntries.map(([type, { dir }]) => ({
  type,
  pattern: dir + '/**',
  stopMatching: true,
}));
const policies = layerEntries.map(([type, { uses }]) => ({
  from: { element: { type } },
  allow: { to: { element: { types: [type, ...uses] } } },
}));

const nodeHosts = new Set(['server', 'cloud-runner', 'desktop-main']);
const browserUi = new Set(['desktop-renderer', 'mobile']);
const legacyCleaner = 'apps/desktop/src/main/clip/article-reparse.ts';

function importRules(type, { testDom = false, hook = false, legacy = false } = {}) {
  const packages = layers[type].uses.filter((name) => layers[name].dir.startsWith('packages/'));
  const blocked = [];
  if (!nodeHosts.has(type)) blocked.push('node:.*', ...builtinModules);
  if (!browserUi.has(type)) blocked.push('react', 'react-dom', 'react-native');
  if (!['desktop-main', 'desktop-preload'].includes(type)) blocked.push('electron');
  if (type !== 'agent-core') blocked.push('ai', '@ai-sdk');
  if (type !== 'clip-engine') {
    blocked.push('defuddle');
    if (!testDom) blocked.push('linkedom');
  }

  // The legacy exception is a named static import only. Dynamic imports expose the whole module.
  const packagePattern = (allowed) =>
    allowed.length ? '^@clipopo/(?!(?:' + allowed.join('|') + ')$)' : '^@clipopo/';
  const platformPattern = '^(?:' + blocked.join('|') + ')(?:/|$)';
  const dynamicPattern = packagePattern(packages) + '|' + platformPattern;
  const paths = [];
  if (legacy) {
    packages.push('clip-engine');
    paths.push({
      name: '@clipopo/clip-engine',
      allowImportNames: ['clipDocument'],
      message: 'Only the existing desktop cleanArticleWithPolicy path may use clipDocument.',
    });
  }
  if (type === 'desktop-renderer' && !hook) {
    paths.push({
      name: 'react',
      importNames: ['useEffect'],
      message: 'Keep external subscriptions in renderer/src/hooks/.',
    });
  }

  const message = 'Forbidden dependency for ' + type + '. See AGENTS.md and ADR-0012.';
  return {
    'no-restricted-imports': [
      'error',
      {
        paths,
        patterns: [
          { regex: packagePattern(packages), message },
          { regex: platformPattern, message },
        ],
      },
    ],
    'no-restricted-syntax': [
      'error',
      {
        selector:
          'ImportExpression[source.value=/' + dynamicPattern.replaceAll('/', '\\x2f') + '/]',
        message,
      },
    ],
  };
}

const resolverOptions = {
  alwaysTryTypes: true,
  noWarnOnMultipleProjects: true,
  project: [
    'tsconfig.base.json',
    'packages/*/tsconfig.json',
    'apps/*/tsconfig.json',
    'apps/desktop/tsconfig.shared.json',
  ],
};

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
      // boundaries uses eslint-module-utils. Both resolvers must map .js to TS sources.
      'import/resolver': { typescript: resolverOptions },
      'import-x/resolver-next': [createTypeScriptImportResolver(resolverOptions)],
      'boundaries/root-path': import.meta.dirname,
      'boundaries/elements': sourceElements,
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
      'boundaries/dependencies': ['error', { default: 'disallow', policies }],
    },
  },
  ...layerEntries.map(([type, { dir }]) => ({
    files: [dir + '/**/*.{ts,tsx}'],
    rules: importRules(type),
  })),
  {
    files: [legacyCleaner],
    rules: importRules('desktop-main', { legacy: true }),
  },
  {
    files: ['packages/capture-engine/src/**/*.test.ts'],
    rules: importRules('capture-engine', { testDom: true }),
  },
  {
    files: ['apps/desktop/src/main/clip/spa-readiness.test.ts'],
    rules: importRules('desktop-main', { testDom: true }),
  },
  {
    files: ['apps/desktop/src/renderer/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
    },
  },
  {
    files: ['apps/desktop/src/renderer/src/hooks/**/*.{ts,tsx}'],
    rules: importRules('desktop-renderer', { hook: true }),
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
