import { parseArgs } from 'node:util';
import { join } from 'node:path';
import { loadCatalogue } from '../src/benchmark/catalogue.js';
import { buildResults, writeLeaderboard } from '../src/benchmark/leaderboard.js';
import { gates, invokeGate, root } from '../src/benchmark/registry.js';

try {
  const { values } = parseArgs({ options: {
    gate: { type: 'string' },
    case: { type: 'string' },
    date: { type: 'string' },
  } });
  const scenarios = loadCatalogue().filter(({ id, kind }) => !values.case || (id === values.case && kind !== 'simulation-only'));
  const selected = gates.filter(({ id }) => !values.gate || id === values.gate);
  if (!scenarios.length) throw new Error(`Unknown benchmark case: ${values.case}`);
  if (!selected.length) throw new Error(`Unknown gate: ${values.gate}`);
  const fullSuite = !values.gate && !values.case;
  const entries = selected.map((metadata) => {
    const { unavailable } = invokeGate(metadata, { probe: true });
    return {
      ...metadata,
      unavailable,
      adapter: {
        ...metadata,
        decide: (action, context) => invokeGate(metadata, { action, context }),
      },
    };
  });
  const results = await buildResults(scenarios, entries, { date: values.date, fullSuite, includeReproduction: true });
  if (fullSuite) {
    writeLeaderboard([join(root, 'leaderboard'), join(root, 'docs', 'leaderboard')], results);
    for (const gate of results.gates) {
      console.log(`${gate.id}: ${gate.status === 'not-tested' ? `not-tested — ${gate.reason}` :
        `${gate.headline}; friction: ${gate.friction}`}`);
    }
    console.log('Wrote leaderboard/ and docs/leaderboard/ artifacts');
  } else {
    console.log(JSON.stringify(results, null, 2));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
