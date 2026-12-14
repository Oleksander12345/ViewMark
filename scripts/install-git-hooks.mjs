import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const hooksPath = '.githooks';

if (!existsSync(new URL('../.git', import.meta.url))) process.exit(0);

const configured = spawnSync('git', ['config', '--get', 'core.hooksPath'], {
  cwd: root,
  encoding: 'utf8',
});
if (configured.error) throw configured.error;
if (configured.status !== 0 && (configured.status !== 1 || configured.stderr)) {
  throw new Error(configured.stderr || 'Could not read the Git hooks path.');
}

const currentPath = configured.stdout.trim();
if (currentPath && currentPath !== hooksPath) {
  console.warn('An existing Git hooks path is configured. Review it before enabling .githooks.');
  process.exit(0);
}

const installation = spawnSync('git', ['config', '--local', 'core.hooksPath', hooksPath], {
  cwd: root,
  stdio: 'inherit',
});
if (installation.error) throw installation.error;
process.exitCode = installation.status ?? 1;
