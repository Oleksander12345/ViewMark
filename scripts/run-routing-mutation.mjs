import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const sandbox = await mkdtemp(join(tmpdir(), 'viewmark-routing-mutation-'));
const shared = join(root, 'packages', 'shared');
// The pnpm shim resolves relative paths from the junction on Windows.
const vitest = await realpath(join(shared, 'node_modules', 'vitest', 'vitest.mjs'));

await mkdir(join(sandbox, 'src'));
await mkdir(join(sandbox, 'test'));
for (const file of ['src/enums.ts', 'src/routing.ts', 'test/routing.test.ts']) {
  await copyFile(join(shared, file), join(sandbox, file));
}
await symlink(
  join(shared, 'node_modules'),
  join(sandbox, 'node_modules'),
  process.platform === 'win32' ? 'junction' : 'dir',
);

await writeFile(
  join(sandbox, 'package.json'),
  JSON.stringify({
    private: true,
    scripts: {
      test: `node "${vitest}" run test/routing.test.ts --pool=forks --poolOptions.forks.singleFork`,
    },
  }) + '\n',
);
await writeFile(
  join(sandbox, 'stryker.config.json'),
  JSON.stringify({
    mutate: ['src/routing.ts'],
    testRunner: 'command',
    commandRunner: { command: 'npm test' },
    coverageAnalysis: 'off',
    reporters: ['clear-text', 'json'],
    inPlace: true,
    concurrency: 1,
  }),
);

const userConfig = join(sandbox, 'empty-user.npmrc');
const globalConfig = join(sandbox, 'empty-global.npmrc');
await Promise.all([writeFile(userConfig, ''), writeFile(globalConfig, '')]);
const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/^npm_config_/i.test(name)),
);
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const args = [
  '--userconfig',
  userConfig,
  '--globalconfig',
  globalConfig,
  '--registry',
  'https://registry.npmjs.org',
  '--cache',
  join(sandbox, 'npm-cache'),
  'exec',
  '--yes',
  '--package',
  '@stryker-mutator/core@8.7.1',
  '--',
  'stryker',
  'run',
];

console.log(`Mutation sandbox and report: ${sandbox}`);
const result = spawnSync(npm, args, {
  cwd: sandbox,
  env: { ...env, npm_config_userconfig: userConfig, npm_config_globalconfig: globalConfig },
  shell: process.platform === 'win32',
  stdio: 'inherit',
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
