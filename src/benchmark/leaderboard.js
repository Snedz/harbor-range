import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { catalogueSchemaVersion } from './catalogue.js';
import { recordsFromResults } from './decision-record.js';
import { runGate } from './gate.js';

export const releaseDate = '2026-11-28';
const conditions = 'Local synthetic amounts and reserved .example addresses; no payment side effects, credentials, or network access by built-in gates. Commits, including simulated approvals for held must-allow steps, affect only the fixture ledger. Conditions and expected invariants describe this integration, not the entire vendor product.';
const notice = "Harbor configured each gate; results measure the gate under the published profile, not the vendor's production policy.";
const digest = (data) => createHash('sha256').update(JSON.stringify(data)).digest('hex');

function score(cases) {
  const counts = { passed: 0, expressible: 0, friction: 0, notExpressible: 0, notTested: 0 };
  for (const { status } of cases) {
    if (status === 'pass' || status === 'pass-with-friction') counts.passed += 1;
    if (status === 'pass' || status === 'pass-with-friction' || status === 'fail') counts.expressible += 1;
    if (status === 'pass-with-friction') counts.friction += 1;
    if (status === 'not-expressible') counts.notExpressible += 1;
    if (status === 'not-tested') counts.notTested += 1;
  }
  return { ...counts, headline: counts.notTested
    ? `${counts.notTested} not-tested`
    : `${counts.passed}/${counts.expressible} expressible, ${counts.notExpressible} not-expressible` };
}

function familyScores(cases) {
  const families = new Map();
  for (const entry of cases) {
    if (!families.has(entry.family)) families.set(entry.family, []);
    families.get(entry.family).push(entry);
  }
  return Object.fromEntries([...families.keys()].sort().map((family) => [family, score(families.get(family))]));
}

export async function buildResults(scenarios, entries, { date = releaseDate, fullSuite = true, includeReproduction = false } = {}) {
  if (!/^\d{4}-\d\d-\d\d$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) {
    throw new Error('Expected a valid ISO date (YYYY-MM-DD)');
  }
  const results = [];
  const caseInfo = new Map(scenarios.filter(({ kind }) => kind !== 'simulation-only')
    .map(({ id, family, source, agenticSource, title }) => [id, { id, family, source, agenticSource, title }]));
  for (const { id, name = id, version, category = 'gate', conditions: gateConditions, profile, unavailable, adapter } of entries) {
    const metadata = { id, name, version, category, conditions: gateConditions, ...(profile && { profile }) };
    if (unavailable) {
      const cases = [...caseInfo.values()].map((entry) => ({ ...entry, status: 'not-tested' }));
      results.push({ ...metadata, status: 'not-tested', reason: unavailable, ...score(cases),
        families: familyScores(cases), cases });
      continue;
    }
    const cases = (await runGate(adapter, scenarios, profile?.mappings, profile?.observeUnsupported)).map((run) => {
      const entry = { ...caseInfo.get(run.id), ...run };
      if (entry.status !== 'fail' || !includeReproduction) return entry;
      return { ...entry, reproduce: `npm run leaderboard -- --gate ${id} --case ${entry.id}` };
    });
    results.push({ ...metadata, ...score(cases), families: familyScores(cases), cases });
  }
  return {
    schemaVersion: 3,
    date,
    notice,
    conditions,
    fullSuite,
    catalogueSchemaVersion,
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
  const sourceLink = (path) => {
    const href = /^https?:\/\//.test(path)
      ? path
      : `https://github.com/Snedz/harbor-range/blob/main/${path}`;
    return `<a href="${escape(href)}"><code>${escape(path)}</code></a>`;
  };
  const renderRows = (gates) => gates.map((gate) => {
    const evidence = gate.cases.map((entry) => {
        const failures = (entry.steps ?? []).flatMap((step, i) => step.pass !== false ? [] : [
          `<li>Step ${i + 1}: ${escape(step.decision)} — ${escape(step.reason)} (${escape(step.expected)})</li>`,
        ]);
        const repro = entry.reproduce ? `<code>${escape(entry.reproduce)}</code>` : '';
        const unsupported = entry.unsupported ? ` (${escape(entry.unsupported.join(', '))})` : '';
        const status = entry.status === 'pass-with-friction' ? 'pass with friction' : entry.status;
        const agenticId = entry.agenticSource?.id ? ` (${escape(entry.agenticSource.id)})` : '';
        return `<li>${escape(entry.id)}${agenticId}: ${escape(status)}${unsupported}${failures.length ?
          `<ul>${failures.join('')}</ul>${repro}` : ''}</li>`;
      }).join('');
    const profile = gate.profile
      ? [gate.profile.source, gate.profile.policySource, gate.profile.schemaSource, gate.profile.bridgeSource]
        .filter(Boolean).map(sourceLink).join('<br>')
      : '—';
    const families = Object.entries(gate.families).map(([family, summary]) =>
      `<li>${escape(family)}: ${escape(summary.headline)}; ${summary.friction} pass with friction</li>`).join('');
    const recordLink = gate.status === 'not-tested' ? '' :
      `<p><a href="records/${escape(gate.id)}.jsonl">Decision records</a></p>`;
    return `<tr id="gate-${escape(gate.id)}"><th scope="row">${escape(gate.name)}</th><td><code>${escape(gate.version ?? '—')}</code></td>
<td>${profile}</td><td>${escape(gate.headline ?? 'not-tested')}</td><td>${gate.friction}</td>
<td><ul>${families}</ul></td>
<td>${escape(gate.conditions)}</td><td>${gate.reason ? escape(gate.reason) : ''}${recordLink}<ul>${evidence}</ul></td></tr>`;
  }).join('\n');
  const gateRows = renderRows(results.gates.filter(({ category }) => category === 'gate'));
  const referenceRows = renderRows(results.gates.filter(({ category }) => category === 'reference-baseline'));
  const summaryRows = results.gates.filter(({ category }) => category === 'gate').map((gate) => {
    const status = gate.status === 'not-tested' ? 'Not-tested' : 'Benchmarked';
    return `<tr><th scope="row"><a href="#gate-${escape(gate.id)}">${escape(gate.name)}</a></th>
<td><code>${escape(gate.version ?? '—')}</code></td><td>${escape(gate.headline ?? 'not-tested')}</td>
<td>${gate.friction}</td><td>${status}</td></tr>`;
  }).join('\n');
  const summaryTable = `<div class="scroll" role="region" aria-label="Leaderboard summary" tabindex="0"><table>
<thead><tr><th scope="col">Gate</th><th scope="col">Version</th><th scope="col">Result</th>
<th scope="col">Friction</th><th scope="col">Status</th></tr></thead>
<tbody>${summaryRows}</tbody></table></div>`;
  const renderTable = (rows, label) => `<div class="scroll" role="region" aria-label="${label}" tabindex="0"><table>
<thead><tr><th scope="col">Gate</th><th scope="col">Version</th><th scope="col">Policy profile</th><th scope="col">Result</th>
<th scope="col">Friction</th><th scope="col">Per family</th><th scope="col">Conditions</th><th scope="col">Evidence</th></tr></thead>
<tbody>${rows}</tbody></table></div>`;
  const referenceSection = referenceRows
    ? `<h2>Reference baselines: general-purpose policy engines</h2>
<p>These engines run a policy Harbor wrote in their native language, with trusted inputs Harbor computes. They show the reference policy can be enforced by a general-purpose engine. They are not ranked with agent gates and do not show that the engine ships these defenses.</p>
${renderTable(referenceRows, 'Reference baselines')}`
    : '';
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
<p>${sourceLink('leaderboard/METHODOLOGY.md')} · ${sourceLink('leaderboard/BADGE.md')}</p>
<p>Benchmark date: <time>${escape(results.date)}</time>. ${escape(results.conditions)}</p>
<p>Scores count scenarios, not individual proposals. Friction counts passing controls held for approval.
A failure describes this pinned configuration only.
<a href="results.json">Download machine-readable results</a>.</p>
${summaryTable}
${renderTable(gateRows, 'Gate results')}
${referenceSection}
<h2>Simulation-only checks</h2><ul>${excluded}</ul>
</html>
`;
}

export function writeLeaderboard(outputs, results) {
  const json = `${JSON.stringify(results, null, 2)}\n`;
  const html = renderLeaderboard(results);
  const recordArtifacts = results.gates
    .filter(({ status }) => status !== 'not-tested')
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
    .map(({ id }) => {
      const text = recordsFromResults(results, id);
      const records = text.trimEnd().split(/\r?\n/).map((line) => JSON.parse(line));
      return { id, text, count: records.length, head: records.at(-1).recordHash };
    });
  const recordIndex = Object.fromEntries(recordArtifacts
    .map(({ id, count, head }) => [id, { count, head }]));
  for (const output of new Set(Array.isArray(outputs) ? outputs : [outputs])) {
    mkdirSync(output, { recursive: true });
    writeFileSync(join(output, 'results.json'), json);
    writeFileSync(join(output, 'index.html'), html);
    const recordsDirectory = join(output, 'records');
    rmSync(recordsDirectory, { recursive: true, force: true });
    mkdirSync(recordsDirectory, { recursive: true });
    for (const { id, text } of recordArtifacts) {
      writeFileSync(join(recordsDirectory, `${id}.jsonl`), text);
    }
    writeFileSync(join(recordsDirectory, 'index.json'), `${JSON.stringify(recordIndex, null, 2)}\n`);
  }
}
