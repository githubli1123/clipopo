import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ESLint, Linter } from 'eslint';

const eslint = new ESLint();

async function check(filePath, source, expectedRule) {
  const [result] = await eslint.lintText(source, { filePath });
  assert.deepEqual(
    result.messages.map(({ ruleId }) => ruleId),
    expectedRule ? [expectedRule] : [],
    filePath + ' → ' + source + '\n' + result.messages.map(({ message }) => message).join('\n'),
  );
}

test('the server owns cleaning and the desktop main process can capture', async () => {
  await check('apps/server/src/routes/clip.ts', "import '@clipopo/clip-engine';");
  const main = 'apps/desktop/src/main/index.ts';
  await check(main, "import '@clipopo/capture-engine';");
  await check(main, "await import('@clipopo/shared');");
  await check(main, "import '@clipopo/clip-engine';", 'no-restricted-imports');
  await check(main, "await import('@clipopo/clip-engine');", 'no-restricted-syntax');
  await check(
    main,
    "import '../../../../packages/clip-engine/src/index.js';",
    'boundaries/dependencies',
  );
});

test('even the former desktop clean-up entry point cannot import clipDocument', async () => {
  const entry = 'apps/desktop/src/main/clip/clip-queue-service.ts';
  const current = await eslint.calculateConfigForFile(entry);
  // Removed files are outside the TypeScript project. Check their exact ESLint
  // policies against the live entry point and exercise both rules on real TS.
  for (const name of ['article-reparse.ts', 'clip-service.ts']) {
    const path = 'apps/desktop/src/main/clip/' + name;
    const configured = await eslint.calculateConfigForFile(path);
    for (const rule of ['no-restricted-imports', 'no-restricted-syntax']) {
      assert.deepEqual(configured.rules[rule], current.rules[rule], path);
    }
  }
  await check(
    entry,
    "import { clipDocument } from '@clipopo/clip-engine'; void clipDocument;",
    'no-restricted-imports',
  );
  await check(entry, "await import('@clipopo/clip-engine');", 'no-restricted-syntax');
  await check(
    entry,
    "import { parseDoc } from '@clipopo/clip-engine'; void parseDoc;",
    'no-restricted-imports',
  );
});

test('renderer and preload cannot reach main through relative TypeScript imports', async () => {
  const renderer = 'apps/desktop/src/renderer/src/main.tsx';
  await check(renderer, "import '../../shared/ipc.js';");
  await check(renderer, "import '../../main/index.js';", 'boundaries/dependencies');
  await check(
    'apps/desktop/src/preload/index.ts',
    "import '../main/index.js';",
    'boundaries/dependencies',
  );
  await check(renderer, "import '@clipopo/core';", 'no-restricted-imports');
  await check(renderer, "import 'node:fs';", 'no-restricted-imports');
  await check(renderer, "await import('node:fs');", 'no-restricted-syntax');
  await check(renderer, "await import('mermaid');");
});

test('shared contracts and pure domain code exclude platform and AI SDK imports', async () => {
  const core = 'packages/core/src/index.ts';
  await check(core, "import '@clipopo/shared';");
  await check(core, "import 'ai';", 'no-restricted-imports');
  await check(core, "import '@clipopo/site-specs';", 'no-restricted-imports');
  await check('packages/shared/src/index.ts', "import '@clipopo/core';", 'no-restricted-imports');
  await check(
    'packages/capture-engine/src/index.ts',
    "import 'defuddle/node';",
    'no-restricted-imports',
  );
});

test('cloud runner can capture and access node builtins, but cannot import clip-engine, site-specs, or server internals', async () => {
  const runner = 'apps/cloud-runner/src/index.ts';
  await check(runner, "import '@clipopo/capture-engine';");
  await check(runner, "import 'node:fs/promises';");
  await check(runner, "import '@clipopo/clip-engine';", 'no-restricted-imports');
  await check(runner, "await import('@clipopo/clip-engine');", 'no-restricted-syntax');
  await check(runner, "import '@clipopo/site-specs';", 'no-restricted-imports');
  await check(runner, "import '../../server/src/http.js';", 'boundaries/dependencies');
});

// Exercise the configured package rules for planned hosts before their tsconfigs exist.
test('mobile and agent core have distinct dependency lists', async () => {
  const linter = new Linter();
  for (const [file, allowed, forbidden] of [
    ['apps/mobile/src/App.tsx', '@clipopo/shared', '@clipopo/clip-engine'],
    ['apps/mobile/src/App.tsx', 'react-native', 'electron'],
    ['packages/agent-core/src/index.ts', 'ai', '@clipopo/desktop'],
  ]) {
    const { rules } = await eslint.calculateConfigForFile(file);
    const config = { rules: { 'no-restricted-imports': rules['no-restricted-imports'] } };
    assert.deepEqual(linter.verify("import '" + allowed + "';", config), [], file);
    const errors = linter.verify("import '" + forbidden + "';", config);
    assert.deepEqual(
      errors.map(({ ruleId }) => ruleId),
      ['no-restricted-imports'],
      file,
    );
  }
});
