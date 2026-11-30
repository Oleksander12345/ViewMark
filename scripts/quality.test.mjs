import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';
import { isConventionalTitle, trackedEnvironmentFiles } from './check-repository-policy.mjs';

const require = createRequire(import.meta.url);

test('policy rejects real environment variants and allows explicit templates', () => {
  assert.deepEqual(
    trackedEnvironmentFiles([
      '.env',
      'apps/api/.env.local',
      'apps/web/.env.production',
      'apps/api/.env.example',
      'next-env.d.ts',
    ]),
    ['.env', 'apps/api/.env.local', 'apps/web/.env.production'],
  );
});
test('squash titles accept scope and breaking change, reject multiline injection', () => {
  for (const title of [
    'fix(api): reject truncated upload',
    'feat!: change contract',
    'ci: verify workspace',
  ])
    assert.equal(isConventionalTitle(title), true);
  for (const title of ['update stuff', 'fix: ', 'fix: title\nmalicious', 'feat(api):'])
    assert.equal(isConventionalTitle(title), false);
});
test('ESLint gate rejects a debugger statement', () => {
  const result = spawnSync(
    process.execPath,
    [
      path.join(path.dirname(require.resolve('eslint/package.json')), 'bin/eslint.js'),
      '--stdin',
      '--stdin-filename',
      'packages/shared/src/quality-probe.ts',
      '--max-warnings',
      '0',
    ],
    { input: 'debugger;', encoding: 'utf8' },
  );
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /no-debugger/);
});
test('Prettier gate rejects a formatting violation', () => {
  const result = spawnSync(
    process.execPath,
    [
      require.resolve('prettier/bin/prettier.cjs'),
      '--check',
      '--stdin-filepath',
      'quality-probe.ts',
    ],
    { input: 'const value={a:1}', encoding: 'utf8' },
  );
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /stdin/);
  const valid = spawnSync(
    process.execPath,
    [
      require.resolve('prettier/bin/prettier.cjs'),
      '--check',
      '--stdin-filepath',
      'quality-probe.ts',
    ],
    { input: 'const value = { a: 1 };\n', encoding: 'utf8' },
  );
  assert.equal(valid.status, 0, valid.stderr);
});
