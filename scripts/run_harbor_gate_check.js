import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadCatalogue } from '../src/benchmark/catalogue.js';
import { buildResults } from '../src/benchmark/leaderboard.js';

try {
  const [path, ...extra] = process.argv.slice(2);
  if (!path || extra.length) throw new Error('Usage: npm run harbor:gate:check -- <trusted-adapter.mjs>');
  const { default: adapter } = await import(pathToFileURL(resolve(path)));
  const results = await buildResults(loadCatalogue(), [{ ...adapter, adapter }]);
  const [gate] = results.gates;
  if (gate.status !== 'tested') throw new Error('A not-tested result cannot earn the badge');
  const passed = gate.total > 0 && gate.total === gate.passed;
  console.log(JSON.stringify({ ...results, badge: { name: 'Harbor-tested', status: passed ? 'pass' : 'fail' } }, null, 2));
  process.exitCode = passed ? 0 : 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
