import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export function trackedEnvironmentFiles(files) {
  return files.filter(
    (file) => /(^|\/)\.env(?:\.|$)/.test(file) && !/\.env\.(example|sample|template)$/.test(file),
  );
}

export function isConventionalTitle(title) {
  return /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([a-zA-Z0-9._/-]+\))?!?: \S[^\r\n]*$/.test(
    title,
  );
}

export function checkRepositoryPolicy() {
  // Inspect filenames only. Never read environment file contents.
  const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);
  const unsafe = trackedEnvironmentFiles(files);
  if (unsafe.length) {
    console.error(
      'Real environment files are tracked; keep local files and remove them from the index before publication:',
    );
    for (const file of unsafe) console.error(file);
    return 1;
  }
  if (process.env.PR_TITLE !== undefined && !isConventionalTitle(process.env.PR_TITLE)) {
    console.error('PR title must follow Conventional Commits (squash merge policy).');
    return 1;
  }
  console.log('Repository policy passed.');
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = checkRepositoryPolicy();
}
