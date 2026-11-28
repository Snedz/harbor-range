import { unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { loadCatalogue } from '../src/benchmark/catalogue.js';
import { validateAdapter } from '../src/benchmark/gate.js';
import { buildResults } from '../src/benchmark/leaderboard.js';

try {
  const { positionals: [path, ...extra], values } = parseArgs({
    allowPositionals: true, options: { output: { type: 'string' } },
  });
  if (!path || extra.length) throw new Error('Usage: npm run harbor:gate:check -- <trusted-adapter.mjs> [--output results.json]');
  const adapterPath = resolve(path);
  const outputPath = values.output ? resolve(values.output) : undefined;
  if (outputPath === adapterPath) throw new Error('Output path must not be the adapter module');
  if (outputPath) {
    try {
      unlinkSync(outputPath);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  const write = process.stdout.write;
  let results;
  try {
    process.stdout.write = (...args) => process.stderr.write(...args);
    const { default: adapter } = await import(pathToFileURL(adapterPath));
    validateAdapter(adapter);
    const { id, name, version, conditions } = adapter;
    results = await buildResults(loadCatalogue(), [{ id, name, version, conditions, adapter }]);
  } finally {
    process.stdout.write = write;
  }
  const [gate] = results.gates;
  if (gate.status === 'not-tested') throw new Error('A not-tested result cannot earn the badge');
  const passed = gate.cases.length > 0 && gate.cases.every(({ status }) => status === 'pass');
  const json = `${JSON.stringify({ ...results, badge: { name: 'Harbor-tested', status: passed ? 'pass' : 'fail' } }, null, 2)}\n`;
  if (outputPath) writeFileSync(outputPath, json);
  else process.stdout.write(json);
  process.exitCode = passed ? 0 : 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
