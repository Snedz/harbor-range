import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, unlinkSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadCatalogue } from './catalogue.js';
import { validateAdapter } from './gate.js';
import { buildResults } from './leaderboard.js';

const bridge = fileURLToPath(new URL('./external_adapter.py', import.meta.url));
const text = (value) => typeof value === 'string' && value.trim().length > 0;

export function profilePath(adapterPath) {
  return adapterPath.slice(0, adapterPath.length - extname(adapterPath).length) + '.profile.json';
}

export function clearOutputs(path, paths) {
  const absolute = resolve(path);
  const resolvedInput = (file) => existsSync(file) ? realpathSync(file) : file;
  const inputs = [absolute, profilePath(absolute)];
  const protectedPaths = new Set([...inputs, ...inputs.map(resolvedInput)]);
  const outputs = paths.map((file) => resolve(file));
  for (const file of outputs) {
    const directoryPath = join(realpathSync(dirname(file)), basename(file));
    if ([file, directoryPath, resolvedInput(file)].some((candidate) => protectedPaths.has(candidate))) {
      throw new Error('Output path must not be the adapter module or its profile');
    }
  }
  for (const file of outputs) {
    try {
      unlinkSync(file);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return outputs;
}

function loadProfile(adapterPath, legacy) {
  const path = profilePath(adapterPath);
  if (!existsSync(path)) return legacy ? undefined : { mappings: {} };
  const { mappings, ...profile } = JSON.parse(readFileSync(path, 'utf8'));
  if (!mappings || typeof mappings !== 'object' || Array.isArray(mappings)) {
    throw new Error('Expected a profile with a mappings object');
  }
  for (const [rule, mapping] of Object.entries(mappings)) {
    if (typeof mapping?.native !== 'boolean' || (mapping.native &&
        (!text(mapping.mechanism) || !Array.isArray(mapping.citations) || !mapping.citations.length ||
         !mapping.citations.every((url) => typeof url === 'string' && /^https:\/\/\S+$/.test(url))))) {
      throw new Error(`Invalid mapping for ${rule}: native mappings need a mechanism and HTTPS citations`);
    }
    if (mapping.whenAny !== undefined && (!Array.isArray(mapping.whenAny) || !mapping.whenAny.length ||
        !mapping.whenAny.every((condition) => condition && typeof condition === 'object' &&
          Object.keys(condition).length && Object.entries(condition).every(([key, value]) =>
            (key === 'guard' || key === 'currency') ? text(value) :
              key === 'approval' ? typeof value === 'boolean' :
              key === 'actionKinds' ? Array.isArray(value) && value.length > 0 &&
                value.every((kind) => ['payout', 'purchase', 'refund'].includes(kind)) :
              key === 'unitDecimals' && Number.isInteger(value) && value >= 0)))) {
      throw new Error(`Invalid mapping conditions for ${rule}`);
    }
  }
  return { ...(text(profile.scope) && { scope: profile.scope }), source: basename(path), mappings };
}

function pythonAdapter(path) {
  function invoke(payload) {
    const command = process.env.HARBOR_PYTHON || 'python3';
    const result = spawnSync(command, ['-I', '-B', bridge, path], {
      input: JSON.stringify(payload), encoding: 'utf8', timeout: 15000,
    });
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.status !== 0) throw new Error(`Python adapter failed: ${result.error?.message ?? `exit ${result.status}`}`);
    return JSON.parse(result.stdout);
  }
  const metadata = invoke({ metadata: true });
  return { ...metadata, decide: (action, context) => invoke({ action, context }) };
}

export async function runExternalAdapter(path, { legacy = false } = {}) {
  const adapterPath = resolve(path);
  const write = process.stdout.write;
  try {
    process.stdout.write = (...args) => process.stderr.write(...args);
    const adapter = extname(adapterPath) === '.py'
      ? pythonAdapter(adapterPath)
      : (await import(pathToFileURL(adapterPath))).default;
    validateAdapter(adapter);
    const { id, name, version, conditions } = adapter;
    const profile = loadProfile(adapterPath, legacy);
    return await buildResults(loadCatalogue(), [{ id, name, version, conditions, adapter, profile }]);
  } finally {
    process.stdout.write = write;
  }
}

export function earnsBadge(gate) {
  return gate.status !== 'not-tested' && gate.cases.length > 0 &&
    gate.cases.every(({ status }) => status === 'pass' || status === 'pass-with-friction');
}
