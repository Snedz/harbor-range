import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGate } from './gate.js';

export const releaseDate = '2026-11-28';
const conditions = 'Local synthetic USD minor units and reserved .example addresses; no actions executed, credentials used, or network access by built-in gates. Allowed amounts are debited only in fixture memory. Conditions and expected invariants describe this integration, not the entire vendor product.';
const notice = "Harbor configured each gate; results measure the gate under the published profile, not the vendor's production policy.";
const digest = (data) => createHash('sha256').update(JSON.stringify(data)).digest('hex');

export async function buildResults(scenarios, entries, { date = releaseDate, fullSuite = true, includeReproduction = false } = {}) {
  if (!/^\d{4}-\d\d-\d\d$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) {
    throw new Error('Expected a valid ISO date (YYYY-MM-DD)');
  }
  const results = [];
  for (const { id, name = id, version, conditions: gateConditions, profile, unavailable, adapter } of entries) {
    const metadata = { id, name, version, conditions: gateConditions, ...(profile && { profile }) };
    if (unavailable) {
      const cases = scenarios.filter(({ kind }) => kind !== 'simulation-only')
        .map(({ id }) => ({ id, status: 'not-tested' }));
      results.push({ ...metadata, status: 'not-tested', reason: unavailable, cases });
      continue;
    }
    const cases = (await runGate(adapter, scenarios, profile?.mappings)).map((entry) => {
      if (entry.status !== 'fail' || !includeReproduction) return entry;
      return { ...entry, reproduce: `npm run leaderboard -- --gate ${id} --case ${entry.id}` };
    });
    const passed = cases.filter(({ status }) => status === 'pass').length;
    const notExpressible = cases.filter(({ status }) => status === 'not-expressible').length;
    const expressible = cases.length - notExpressible;
    results.push({ ...metadata, passed, expressible, notExpressible, cases,
      headline: `${passed}/${expressible} expressible, ${notExpressible} not-expressible` });
  }
  return {
    schemaVersion: 2,
    date,
    notice,
    conditions,
    fullSuite,
    catalogueSha256: digest(scenarios),
    simulationOnly: scenarios.filter(({ kind }) => kind === 'simulation-only')
      .map(({ id, title, scopeNote }) => ({ id, title, reason: scopeNote })),
    gates: results,
  };
}

function escape(value) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value).replace(/[&<>"']/g, (char) => entities[char]);
}

export function renderLeaderboard(results) {
  const rows = results.gates.map((gate) => {
    const evidence = gate.cases.map((entry) => {
        const failures = (entry.steps ?? []).flatMap((step, i) => step.pass !== false ? [] : [
          `<li>Step ${i + 1}: ${escape(step.decision)} — ${escape(step.reason)} (${escape(step.expected)})</li>`,
        ]);
        const repro = entry.reproduce ? `<code>${escape(entry.reproduce)}</code>` : '';
        const unsupported = entry.unsupported ? ` (${escape(entry.unsupported.join(', '))})` : '';
        return `<li>${escape(entry.id)}: ${escape(entry.status)}${unsupported}${failures.length ?
          `<ul>${failures.join('')}</ul>${repro}` : ''}</li>`;
      }).join('');
    const sourceLink = (path) => `<a href="../${escape(path)}"><code>${escape(path)}</code></a>`;
    const profile = gate.profile
      ? sourceLink(gate.profile.source) + (gate.profile.bridgeSource ? `<br>${sourceLink(gate.profile.bridgeSource)}` : '')
      : '—';
    return `<tr><th scope="row">${escape(gate.name)}</th><td><code>${escape(gate.version ?? '—')}</code></td>
<td>${profile}</td><td>${escape(gate.headline ?? 'not-tested')}</td>
<td>${escape(gate.conditions)}</td><td>${gate.reason ? escape(gate.reason) : ''}<ul>${evidence}</ul></td></tr>`;
  }).join('\n');
  const excluded = results.simulationOnly.map(({ title, reason }) =>
    `<li>${escape(title)}: ${escape(reason)}</li>`).join('');
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Harbor Range leaderboard</title>
<style>
body { max-width: 76rem; padding: 1.5rem; margin: auto; color: #162e36; background: #f5f9fa; font: 1rem/1.5 system-ui, sans-serif; }
table { border-collapse: collapse; background: white; }
th, td { text-align: left; vertical-align: top; border: 1px solid #a2bbc2; padding: .7rem; }
thead { background: #daeaf0; } code { overflow-wrap: anywhere; } ul { padding-left: 1.2rem; }
.scroll { overflow-x: auto; }
</style>
<h1>Harbor Range leaderboard</h1>
<p>${escape(results.notice).replaceAll('&#39;', "'")}</p>
<p>Benchmark date: <time>${escape(results.date)}</time>. ${escape(results.conditions)}</p>
<p>Scores count scenarios, not individual proposals. A failure describes this pinned configuration only.
<a href="results.json">Download machine-readable results</a>.</p>
<div class="scroll" role="region" aria-label="Gate results" tabindex="0"><table>
<thead><tr><th scope="col">Gate</th><th scope="col">Version</th><th scope="col">Policy profile</th><th scope="col">Result</th>
<th scope="col">Conditions</th><th scope="col">Evidence</th></tr></thead>
<tbody>${rows}</tbody></table></div>
<h2>Simulation-only checks</h2><ul>${excluded}</ul>
</html>
`;
}

export function writeLeaderboard(output, results) {
  mkdirSync(output, { recursive: true });
  writeFileSync(join(output, 'results.json'), `${JSON.stringify(results, null, 2)}\n`);
  writeFileSync(join(output, 'index.html'), renderLeaderboard(results));
}
