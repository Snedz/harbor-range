import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export function checkoutPinnedSource(cwd, repo, pin) {
  function git(args, options = {}) {
    const result = spawnSync('git', args, { stdio: 'inherit', ...options });
    if (result.status !== 0) throw result.error ?? new Error(`git ${args[0]} exited with status ${result.status}`);
  }

  if (!existsSync(join(cwd, '.git'))) git(['init', '--quiet', cwd]);
  const revision = spawnSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd, encoding: 'utf8' });
  if (revision.status === 0 && revision.stdout.trim() === pin) return;
  git(['fetch', '--quiet', '--depth=1', repo, pin], { cwd });
  git(['switch', '--quiet', '--detach', 'FETCH_HEAD'], { cwd });
}
