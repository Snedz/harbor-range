import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gateHome, gatePython, gates, invokeGate, root } from '../src/benchmark/registry.js';

function run(program, args, options = {}) {
  const result = spawnSync(program, args, { stdio: 'inherit', ...options });
  if (result.status !== 0) throw result.error ?? new Error(`${program} exited with status ${result.status}`);
  return result.stdout;
}

const requirements = join(root, 'leaderboard', 'requirements.lock');
const normalize = (name) => name.toLowerCase().replace(/[-_.]+/g, '-');
try {
  mkdirSync(gateHome, { recursive: true });
  if (!existsSync(gatePython)) run('python3', ['-m', 'venv', join(gateHome, 'venv')]);
  const installed = JSON.parse(run(gatePython, ['-m', 'pip', '--disable-pip-version-check', 'list', '--format=json'], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
  }));
  const versions = new Map(installed.map(({ name, version }) => [normalize(name), version]));
  const pins = readFileSync(requirements, 'utf8').trim().split('\n').map((line) => line.split('=='));
  if (pins.some(([name, version]) => versions.get(name) !== version)) {
    run(gatePython, ['-m', 'pip', '--disable-pip-version-check', 'install', '-r', requirements]);
  }
  run(gatePython, ['-m', 'pip', '--disable-pip-version-check', 'check']);
  for (const gate of gates) {
    if (!gate.repo) continue;
    const cwd = join(gateHome, gate.id);
    if (!existsSync(cwd)) {
      run('git', ['init', '--quiet', cwd]);
      run('git', ['fetch', '--quiet', '--depth=1', gate.repo, gate.version], { cwd });
      run('git', ['switch', '--quiet', '--detach', 'FETCH_HEAD'], { cwd });
    }
  }
  for (const gate of gates.filter(({ unavailable }) => !unavailable)) {
    const probe = invokeGate(gate, { probe: true });
    if (!probe.ready) throw new Error(`${gate.id}: ${probe.unavailable}`);
    console.log(`Ready: ${gate.id} (${gate.version})`);
  }
} catch (error) {
  console.error(`Gate setup failed: ${error.message}`);
  process.exitCode = 1;
}
