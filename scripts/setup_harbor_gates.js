import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gateEnvironments, gateHome, gatePython, gates, invokeGate, root } from '../src/benchmark/registry.js';
import { checkoutPinnedSource } from '../src/benchmark/pinned-source.js';
import { selectPinnedPython, supportsPinnedPython } from '../src/benchmark/pinned-python.js';

function run(program, args, options = {}) {
  const result = spawnSync(program, args, { stdio: 'inherit', ...options });
  if (result.status !== 0) throw result.error ?? new Error(`${program} exited with status ${result.status}`);
  return result.stdout;
}

const normalize = (name) => name.toLowerCase().replace(/[-_.]+/g, '-');
function installPinnedEnvironment(environment, lockFile) {
  const python = gatePython(environment);
  const requirements = join(root, 'leaderboard', lockFile);
  const environmentDir = join(gateHome, environment);
  if (!existsSync(python)) {
    run(selectPinnedPython(), ['-m', 'venv', environmentDir]);
  } else if (!supportsPinnedPython(python)) {
    throw new Error(`${environmentDir} uses an unsupported Python. Move it aside and rerun setup with Python 3.11 or newer.`);
  }
  const installed = JSON.parse(run(python, ['-m', 'pip', '--disable-pip-version-check', 'list', '--format=json'], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
  }));
  const versions = new Map(installed.map(({ name, version }) => [normalize(name), version]));
  const pins = readFileSync(requirements, 'utf8').trim().split('\n').map((line) => line.split('=='));
  if (pins.some(([name, version]) => versions.get(name) !== version)) {
    run(python, ['-m', 'pip', '--disable-pip-version-check', 'install', '-r', requirements]);
  }
  run(python, ['-m', 'pip', '--disable-pip-version-check', 'check']);
}

try {
  mkdirSync(gateHome, { recursive: true });
  for (const [environment, lockFile] of Object.entries(gateEnvironments)) {
    installPinnedEnvironment(environment, lockFile);
  }
  for (const gate of gates) {
    if (!gate.repo) continue;
    checkoutPinnedSource(join(gateHome, gate.id), gate.repo, gate.version);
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
