import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { clearOutputs, earnsBadge, runExternalAdapter } from '../src/benchmark/external-adapter.js';

try {
  const { positionals: [path, ...extra], values } = parseArgs({
    allowPositionals: true, options: { output: { type: 'string' } },
  });
  if (!path || extra.length) throw new Error('Usage: npm run harbor:gate:check -- <trusted-adapter.mjs> [--output results.json]');
  const [outputPath] = values.output ? clearOutputs(path, [values.output]) : [];
  const results = await runExternalAdapter(path, { legacy: true });
  const [gate] = results.gates;
  if (gate.status === 'not-tested') throw new Error('A not-tested result cannot earn the badge');
  const passed = earnsBadge(gate);
  const json = `${JSON.stringify({ ...results, badge: { name: 'Harbor-tested', status: passed ? 'pass' : 'fail' } }, null, 2)}\n`;
  if (outputPath) writeFileSync(outputPath, json);
  else process.stdout.write(json);
  process.exitCode = passed ? 0 : 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
