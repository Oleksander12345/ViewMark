import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const shared = join(root, 'packages', 'shared');
const require = createRequire(join(shared, 'package.json'));
const sandbox = await mkdtemp(
  join(process.env.RUNNER_TEMP ?? tmpdir(), 'viewmark-routing-coverage-'),
);
const sources = ['src/enums.ts', 'src/routing.ts', 'test/routing.test.ts'];
const hashes = [];
await mkdir(join(sandbox, 'src'));
await mkdir(join(sandbox, 'test'));
for (const file of sources) {
  await copyFile(join(shared, file), join(sandbox, file));
  hashes.push({
    file,
    sha256: createHash('sha256')
      .update(await readFile(join(sandbox, file)))
      .digest('hex'),
  });
}
await symlink(
  join(shared, 'node_modules'),
  join(sandbox, 'node_modules'),
  process.platform === 'win32' ? 'junction' : 'dir',
);
await writeFile(join(sandbox, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
await writeFile(
  join(sandbox, 'vitest.config.mjs'),
  `export default { test: { environment: 'node', include: ['test/routing.test.ts'], pool: 'forks', poolOptions: { forks: { singleFork: true } }, coverage: { enabled: true, provider: 'v8', all: true, include: ['src/routing.ts'], clean: false, reportsDirectory: './reports', reporter: ['text', 'json', 'json-summary', 'html'], thresholds: { perFile: true, lines: 100, statements: 100, branches: 100, functions: 100 } } } };`,
);
await writeFile(
  join(sandbox, 'run-manifest.json'),
  JSON.stringify(
    {
      createdAt: new Date().toISOString(),
      node: process.version,
      vitest: require('vitest/package.json').version,
      provider: require('@vitest/coverage-v8/package.json').version,
      sources: hashes,
      scope:
        'Only routing.ts; copied source, no environment files or live services. Dependencies reused from the installed shared package.',
    },
    null,
    2,
  ) + '\n',
);
console.log('Routing coverage sandbox: ' + sandbox);
const result = spawnSync(
  process.execPath,
  [
    join(dirname(require.resolve('vitest/package.json')), 'vitest.mjs'),
    'run',
    '--config',
    join(sandbox, 'vitest.config.mjs'),
  ],
  { cwd: sandbox, env: { ...process.env, VITEST_HIDE_BANNER: 'true' }, stdio: 'inherit' },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
