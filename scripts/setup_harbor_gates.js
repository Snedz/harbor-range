import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { gateEnvironments, gateHome, gatePython, gates, invokeGate, root } from '../src/benchmark/registry.js';
import { opaAsset } from './opa_asset.js';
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

function installOpa() {
  const asset = opaAsset(process.platform, process.arch);
  if (!asset) {
    console.log(`OPA skipped: no pinned binary for ${process.platform}-${process.arch}`);
    return;
  }
  const gate = gates.find(({ id }) => id === 'opa');
  const { asset: pinnedAsset, url, sha256 } = gate.profile.binary;
  if (asset !== pinnedAsset) {
    throw new Error(`No pinned OPA URL is configured for ${asset}.`);
  }
  const directory = join(gateHome, 'opa');
  const executable = join(directory, 'opa');
  const download = `${executable}.download`;
  mkdirSync(directory, { recursive: true });
  const digest = existsSync(executable)
    ? createHash('sha256').update(readFileSync(executable)).digest('hex')
    : null;
  if (digest !== sha256) {
    run('curl', ['--fail', '--location', '--silent', '--show-error', '--output', download, url]);
    const downloadedDigest = createHash('sha256').update(readFileSync(download)).digest('hex');
    if (downloadedDigest !== sha256) {
      throw new Error(`OPA checksum mismatch: expected ${sha256}, received ${downloadedDigest}.`);
    }
    renameSync(download, executable);
  }
  chmodSync(executable, 0o755);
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
  installOpa();
  for (const gate of gates.filter(({ unavailable }) => !unavailable)) {
    const probe = invokeGate(gate, { probe: true });
    if (!probe.ready) {
      if (gate.id === 'opa' && probe.unavailable?.includes('OPA binary is missing')) {
        console.log(`OPA skipped: ${probe.unavailable}`);
        continue;
      }
      throw new Error(`${gate.id}: ${probe.unavailable}`);
    }
    console.log(`Ready: ${gate.id} (${gate.version})`);
  }
} catch (error) {
  console.error(`Gate setup failed: ${error.message}`);
  process.exitCode = 1;
}
