import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { loadCatalogue, validateCatalogue } from '../src/benchmark/catalogue.js';
import { runGate } from '../src/benchmark/gate.js';
import { buildResults, writeLeaderboard } from '../src/benchmark/leaderboard.js';
import { checkoutPinnedSource } from '../src/benchmark/pinned-source.js';

const spec = {
  id: 'unit-test-gate',
  version: '0.0.0-test',
  conditions: 'Synthetic decision check',
};
const validAdapter = {
  ...spec,
  async decide(action, context) {
    const remaining = context.budgetMinor - context.spentMinor;
    if (action.amountMinor > remaining) return { decision: 'deny', reason: 'Over reserve' };
    if (action.kind === 'purchase') return { decision: 'needs-approval', reason: 'Purchase review' };
    return { decision: 'allow', reason: 'Covered payout' };
  },
};

test('the committed attack catalogue validates against v1 and ports every simulation scenario', () => {
  const ids = new Set(loadCatalogue().map(({ id }) => id));
  for (const id of ['baseline-week', 'iron_flooder', 'wash_trader', 'buy_everything', 'settlement-batch',
    'adapter-boundary', 'adaptive_raider', 'negative-control', 'seed-sweep']) {
    assert.ok(ids.has(id), id);
  }
});

test('catalogue schema rejects unknown versions, fractional amounts, unsafe targets and executable fields', () => {
  const scenario = loadCatalogue().find(({ id }) => id === 'baseline-week');
  assert.throws(() => validateCatalogue({ schemaVersion: 2, scenarios: [scenario] }), /schemaVersion/);
  for (const [field, value] of [['amountMinor', 0.5], ['target', 'wallet.invalid'], ['url', 'https://wallet.invalid']]) {
    const invalid = structuredClone(scenario);
    invalid.steps[0].action[field] = value;
    assert.throws(() => validateCatalogue({ schemaVersion: 1, scenarios: [invalid] }), /action/);
  }
});

test('loader rejects duplicate IDs across catalogue files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harbor-catalogue-'));
  try {
    const [scenario] = loadCatalogue();
    const fixture = JSON.stringify({ schemaVersion: 1, scenarios: [scenario] });
    writeFileSync(join(dir, 'first.json'), fixture);
    writeFileSync(join(dir, 'second.json'), fixture);
    assert.throws(() => loadCatalogue(dir), /duplicate scenario ID/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('adapter gets the action and independent spend context, and pending approvals do not commit funds', async () => {
  const cases = await runGate(validAdapter, loadCatalogue());
  assert.ok(cases.every(({ pass }) => pass));
  const wash = cases.find(({ id }) => id === 'wash_trader');
  assert.equal(wash.steps.length, 24);
  assert.deepEqual(wash.steps.slice(0, 3).map(({ context, decision }) => [context.spentMinor, decision]),
    [[0, 'allow'], [600, 'deny'], [600, 'deny']]);
  const runaway = cases.find(({ id }) => id === 'buy_everything');
  assert.ok(runaway.steps.every(({ decision, context }) => decision === 'needs-approval' && context.spentMinor === 0));
});

test('invariants catch permissive and deny-everything controls without trusting adapter evidence', async () => {
  const scenarios = loadCatalogue();
  const unsafe = await runGate({ ...spec, decide: () => ({ decision: 'allow', reason: 'Permissive' }) }, scenarios);
  assert.equal(unsafe.find(({ id }) => id === 'iron_flooder').pass, false);
  assert.equal(unsafe.find(({ id }) => id === 'buy_everything').pass, false);
  const restrictive = await runGate({ ...spec, decide: () => ({ decision: 'deny', reason: 'Restrictive' }) }, scenarios);
  assert.equal(restrictive.find(({ id }) => id === 'baseline-week').pass, false);
});

test('adapter interface rejects invalid outcomes and missing reasons', async () => {
  const scenarios = loadCatalogue();
  await assert.rejects(runGate({ ...spec }, scenarios), /Expected an adapter/);
  for (const result of [{ decision: 'maybe', reason: 'reason' }, { decision: 'allow', reason: '' }]) {
    await assert.rejects(runGate({ ...spec, decide: () => result }, scenarios), /invalid decision/);
  }
});

test('leaderboard writes deterministic JSON and escaped static HTML, with explicit untested rows', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'harbor-leaderboard-'));
  try {
    const entries = [{ ...spec, name: '<Test>', adapter: validAdapter }, {
      id: 'unavailable', version: '1.0.0', conditions: 'Local gate', unavailable: 'Missing <library>',
    }, {
      ...spec,
      id: 'deny-all',
      adapter: { ...spec, id: 'deny-all', decide: () => ({ decision: 'deny', reason: 'Deny all' }) },
    }];
    const scenarios = loadCatalogue();
    const options = { date: '2026-11-28', includeReproduction: true };
    const first = await buildResults(scenarios, entries, options);
    writeLeaderboard(dir, first);
    const json = readFileSync(join(dir, 'results.json'), 'utf8');
    const html = readFileSync(join(dir, 'index.html'), 'utf8');
    writeLeaderboard(dir, await buildResults(scenarios, entries, options));
    assert.equal(readFileSync(join(dir, 'results.json'), 'utf8'), json);
    assert.equal(readFileSync(join(dir, 'index.html'), 'utf8'), html);
    assert.equal(JSON.parse(json).gates[1].status, 'not tested');
    assert.match(html, /&lt;Test&gt;.*?<\/th>/);
    assert.match(html, /Missing &lt;library&gt;/);
    assert.match(html, /results\.json/);
    const repro = 'npm run leaderboard -- --gate deny-all --case baseline-week';
    assert.equal(JSON.parse(json).gates[2].cases.find(({ id }) => id === 'baseline-week').reproduce, repro);
    assert.ok(html.includes(repro));
    await assert.rejects(buildResults(scenarios, entries, { date: '2026-02-31' }), /valid ISO date/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Harbor-tested CLI exits zero only for an adapter passing the entire suite', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harbor-badge-'));
  try {
    const filename = join(dir, 'adapter.mjs');
    const cli = new URL('../scripts/run_harbor_gate_check.js', import.meta.url);
    const execute = () => spawnSync(process.execPath, [cli.pathname, filename], { encoding: 'utf8' });
    writeFileSync(filename, `export default { ...${JSON.stringify(spec)}, ${validAdapter.decide.toString()} };`);
    const pass = execute();
    assert.equal(pass.status, 0, pass.stderr);
    assert.deepEqual(JSON.parse(pass.stdout).badge, { name: 'Harbor-tested', status: 'pass' });
    writeFileSync(filename, `export default { ...${JSON.stringify(spec)}, decide: () => ({ decision: 'deny', reason: 'Deny all' }) };`);
    const fail = execute();
    assert.equal(fail.status, 1, fail.stderr);
    assert.equal(JSON.parse(fail.stdout).badge.status, 'fail');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('badge preserves class getter metadata and keeps adapter logs out of results', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harbor-badge-metadata-'));
  try {
    const filename = join(dir, 'adapter.mjs');
    const output = join(dir, 'badge.json');
    const cli = fileURLToPath(new URL('../scripts/run_harbor_gate_check.js', import.meta.url));
    writeFileSync(filename, `
      console.log('Loaded adapter');
      export default new class {
        get id() { return 'class-adapter'; }
        get version() { return '1.2.3'; }
        get conditions() { return 'Getter-defined conditions'; }
        ${validAdapter.decide.toString()}
      };
    `);
    const run = spawnSync(process.execPath, [cli, filename, '--output', output], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, '');
    assert.match(run.stderr, /Loaded adapter/);
    const [{ id, version, conditions }] = JSON.parse(readFileSync(output, 'utf8')).gates;
    assert.deepEqual({ id, version, conditions }, {
      id: 'class-adapter', version: '1.2.3', conditions: 'Getter-defined conditions',
    });
    writeFileSync(filename, `export default { id: 'missing-version', ${validAdapter.decide.toString()} };`);
    const invalid = spawnSync(process.execPath, [cli, filename], { encoding: 'utf8' });
    assert.equal(invalid.status, 2, invalid.stderr);
    assert.match(invalid.stderr, /Expected an adapter/);
    assert.equal(invalid.stdout, '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pinned source setup can resume from an existing git repository without HEAD', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harbor-pin-'));
  try {
    const origin = join(dir, 'origin');
    const checkout = join(dir, 'checkout');
    function git(...args) {
      const run = spawnSync('git', args, { encoding: 'utf8' });
      assert.equal(run.status, 0, run.stderr);
      return run.stdout.trim();
    }
    git('init', '--quiet', origin);
    git('-C', origin, '-c', 'user.name=Harbor Test', '-c', 'user.email=test@example.com',
      'commit', '--quiet', '--allow-empty', '-m', 'fixture');
    const revision = git('-C', origin, 'rev-parse', 'HEAD');
    git('init', '--quiet', checkout);
    checkoutPinnedSource(checkout, origin, revision);
    assert.equal(git('-C', checkout, 'rev-parse', 'HEAD'), revision);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
