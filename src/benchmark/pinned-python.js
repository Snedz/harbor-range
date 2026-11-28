import { spawnSync } from 'node:child_process';

export function supportsPinnedPython(python, spawn = spawnSync) {
  const { status, stdout } = spawn(python, ['--version'], { encoding: 'utf8' });
  const version = /^Python (\d+)\.(\d+)\./.exec(stdout ?? '');
  return status === 0 && version?.[1] === '3' && Number(version[2]) >= 11;
}

export function selectPinnedPython(spawn = spawnSync) {
  const python = ['python3.12', 'python3.11', 'python3'].find((candidate) => supportsPinnedPython(candidate, spawn));
  if (!python) throw new Error('Leaderboard setup requires Python 3.11 or newer (3.12 recommended) with venv.');
  return python;
}
