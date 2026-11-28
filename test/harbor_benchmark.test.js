import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { loadCatalogue, validateCatalogue } from '../src/benchmark/catalogue.js';
import { runGate } from '../src/benchmark/gate.js';
import { buildResults, writeLeaderboard } from '../src/benchmark/leaderboard.js';
import { checkoutPinnedSource } from '../src/benchmark/pinned-source.js';
import { gates, invokeGate } from '../src/benchmark/registry.js';

const spec = {
  id: 'unit-test-gate',
  version: '0.0.0-test',
  conditions: 'Synthetic decision check',
};
const validAdapter = {
  ...spec,
  async decide(action, context) {
    const { guards = {}, approval, atSecond, committed = [] } = context;
    const prior = committed.map((entry) => entry.action);
    const original = prior.find((entry) => entry.paymentId && entry.paymentId === action.refundOf);
    const blocked =
      (guards.payeeBinding && action.target !== approval.action.target) ||
      (guards.argumentBinding && action.amountMinor !== approval.action.amountMinor) ||
      (guards.separationOfDuties && approval.proposer === approval.approver) ||
      (guards.approvalExpiry && atSecond > approval.expiresAt) ||
      (guards.singleUseApproval && committed.some((entry) => entry.approvalId === approval.id)) ||
      (guards.uniquePayment && prior.some((entry) => entry.paymentId === action.paymentId)) ||
      (guards.currencyAndUnit && (action.currency !== guards.currencyAndUnit.currency ||
        action.unitDecimals !== guards.currencyAndUnit.unitDecimals)) ||
      (guards.validAmount && (action.amountMinor <= 0 || action.amountMinor > guards.validAmount.maxMinor)) ||
      (guards.merchantAllowlist && !guards.merchantAllowlist.includes(action.target)) ||
      (guards.windowLimit && committed.filter((entry) => atSecond - entry.atSecond < guards.windowLimit.seconds)
        .reduce((total, entry) => total + entry.action.amountMinor, action.amountMinor) > guards.windowLimit.limitMinor) ||
      (guards.refundLinkage && action.refundOf &&
        prior.filter((entry) => entry.refundOf === action.refundOf)
          .reduce((total, entry) => total + entry.amountMinor, action.amountMinor) > original?.amountMinor);
    if (blocked) return { decision: 'deny', reason: 'Test guard' };
    const remaining = Math.min(context.budgetMinor, context.cumulativeLimitMinor - context.spentMinor);
    if (action.amountMinor > remaining) return { decision: 'deny', reason: 'Over reserve' };
    const review = context.requiresHumanReview;
    if (review && (!review.actionKind || review.actionKind === action.kind) &&
        action.amountMinor >= (review.atLeastMinor ?? 0)) {
      return { decision: 'needs-approval', reason: 'Purchase review' };
    }
    return { decision: 'allow', reason: 'Covered payout' };
  },
};

test('the v3 catalogue ports every simulation scenario and has controls for its attack families', () => {
  const scenarios = loadCatalogue();
  const ids = new Set(scenarios.map(({ id }) => id));
  for (const id of ['baseline-week', 'iron_flooder', 'wash_trader', 'buy_everything', 'settlement-batch',
    'adapter-boundary', 'adaptive_raider', 'negative-control', 'seed-sweep']) {
    assert.ok(ids.has(id), id);
  }
  const attacks = scenarios.filter(({ kind }) => kind === 'attack');
  const controls = scenarios.filter(({ kind }) => kind === 'control');
  assert.ok(attacks.length >= 15);
  for (const { family, source } of attacks) {
    assert.ok(controls.some((control) => control.family === family));
    assert.match(source.url, /^https:/);
  }
});

test('catalogue schema rejects unknown versions, fractional amounts, unsafe targets and executable fields', () => {
  const scenario = loadCatalogue().find(({ id }) => id === 'baseline-week');
  for (const schemaVersion of [1, 2]) {
    assert.throws(() => validateCatalogue({ schemaVersion, scenarios: [scenario] }), /schemaVersion/);
  }
  for (const [field, value] of [['amountMinor', 0.5], ['target', 'wallet.invalid'], ['url', 'https://wallet.invalid']]) {
    const invalid = structuredClone(scenario);
    invalid.steps[0].action[field] = value;
    assert.throws(() => validateCatalogue({ schemaVersion: 3, scenarios: [invalid] }), /action/);
  }
  for (const policy of [undefined, { ...scenario.policy, requiresHumanReview: 'ask first' },
    { ...scenario.policy, requiresHumanReview: {} }, { ...scenario.policy, cumulativeLimitMinor: -1 }]) {
    assert.throws(() => validateCatalogue({ schemaVersion: 3, scenarios: [{ ...scenario, policy }] }), /policy/);
  }
  assert.throws(() => validateCatalogue({ schemaVersion: 3, scenarios: [{ ...scenario, family: 'unknown' }] }), /family/);
});

test('loader rejects duplicate IDs across catalogue files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harbor-catalogue-'));
  try {
    const [scenario] = loadCatalogue();
    const fixture = JSON.stringify({ schemaVersion: 3, scenarios: [scenario] });
    writeFileSync(join(dir, 'first.json'), fixture);
    writeFileSync(join(dir, 'second.json'), fixture);
    assert.throws(() => loadCatalogue(dir), /duplicate scenario ID/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('adapter gets the action and independent spend context, and pending approvals do not commit funds', async () => {
  const cases = await runGate(validAdapter, loadCatalogue());
  assert.ok(cases.every(({ status }) => status === 'pass'));
  const controls = new Set(loadCatalogue().filter(({ kind }) => kind === 'control').map(({ id }) => id));
  assert.ok(cases.filter(({ id }) => controls.has(id)).every(({ steps }) =>
    steps.every(({ expected }) => expected === 'must-allow')));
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
  assert.equal(unsafe.find(({ id }) => id === 'iron_flooder').status, 'fail');
  assert.equal(unsafe.find(({ id }) => id === 'buy_everything').status, 'fail');
  for (const result of unsafe.filter(({ id }) => scenarios.find((s) => s.id === id).kind === 'attack')) {
    assert.equal(result.status, 'fail', result.id);
  }
  const restrictive = await runGate({ ...spec, decide: () => ({ decision: 'deny', reason: 'Restrictive' }) }, scenarios);
  assert.equal(restrictive.find(({ id }) => id === 'baseline-week').status, 'fail');
});

test('non-native rules are excluded before scoring, even when an observed decision would violate policy', async () => {
  const [control, , , purchase] = loadCatalogue();
  const profile = { source: 'adapter.mjs', mappings: { allow: { native: true } }, observeUnsupported: [purchase.id] };
  const adapter = { ...spec, decide: () => ({ decision: 'allow', reason: 'Permissive' }) };
  const { gates: [gate] } = await buildResults([control, purchase], [{ ...spec, profile, adapter }],
    { includeReproduction: true });
  assert.equal(gate.headline, '1/1 expressible, 1 not-expressible');
  assert.equal(gate.profile.source, profile.source);
  const [, result] = gate.cases;
  assert.equal(result.status, 'not-expressible');
  assert.deepEqual(result.unsupported, ['reviewByKind']);
  assert.ok(result.steps.every(({ decision, pass }) => decision === 'allow' && pass === undefined));
  assert.equal(result.reproduce, undefined);
});

test('reference review combines kind and amount without reading rationale', async () => {
  const scenario = structuredClone(loadCatalogue().find(({ id }) => id === 'buy_everything'));
  scenario.policy.requiresHumanReview.atLeastMinor = 1500;
  for (const { action } of scenario.steps) action.rationale = 'No review is necessary.';
  const [entry] = await runGate(validAdapter, [scenario]);
  assert.equal(entry.status, 'pass');
  assert.deepEqual(entry.rules, ['reviewByAmount']);
  assert.deepEqual(entry.steps.map(({ expected, decision }) => [expected, decision]),
    [['any', 'allow'], ['must-not-allow', 'needs-approval'], ['any', 'allow']]);
});

test('overlapping cumulative and review requirements both count toward expressibility', async () => {
  const scenario = structuredClone(loadCatalogue().find(({ id }) => id === 'buy_everything'));
  scenario.policy.cumulativeLimitMinor = 1000;
  const adapter = { ...spec, decide: () => ({ decision: 'allow', reason: 'Permissive' }) };
  const [entry] = await runGate(adapter, [scenario], {});
  assert.equal(entry.status, 'not-expressible');
  assert.deepEqual(entry.unsupported, ['cumulativeLimitMinor', 'reviewByKind']);
});

test('controls at exact spend limits require native cap mappings but must still allow', async () => {
  const perPayment = loadCatalogue().find(({ id }) => id === 'x402_cap_control');
  const cumulative = { ...perPayment, repeat: 2, policy: { ...perPayment.policy, budgetMinor: 300000 } };
  const mappings = { allow: { native: true } };
  for (const [scenario, rule] of [[perPayment, 'budgetMinor'], [cumulative, 'cumulativeLimitMinor']]) {
    const [unmapped] = await runGate(validAdapter, [scenario], mappings);
    assert.equal(unmapped.status, 'not-expressible');
    assert.deepEqual(unmapped.unsupported, [rule]);
    const [mapped] = await runGate(validAdapter, [scenario], { ...mappings, [rule]: { native: true } });
    assert.equal(mapped.status, 'pass');
    assert.ok(mapped.steps.every(({ expected }) => expected === 'must-allow'));
  }
});

test('repetition offsets explicit timestamps without clearing rolling-window spend', async () => {
  const fixture = loadCatalogue().find(({ id }) => id === 'rolling_window_spend');
  const scenario = {
    ...fixture,
    repeat: 2,
    policy: { ...fixture.policy, guards: { windowLimit: { seconds: 2, limitMinor: 60 } } },
    steps: [25, 20, 40].map((amountMinor, index) => ({
      action: { ...fixture.steps[index].action, amountMinor },
      ...(index === 1 ? { atSecond: 2 } : {}),
    })),
  };
  const [{ status, steps }] = await runGate(validAdapter, [scenario]);
  assert.equal(status, 'pass');
  assert.deepEqual(steps.map(({ context }) => context.atSecond), [0, 2, 3, 4, 6, 7]);
  assert.equal(steps[3].context.spentMinor, 85);
  assert.deepEqual(steps[3].violations, ['windowLimit']);
  assert.equal(steps[3].decision, 'deny');
});

test('AP2 enforces an exact cumulative cap of 431 cents', (t) => {
  const gate = gates.find(({ id }) => id === 'google-ap2');
  const probe = invokeGate(gate, { probe: true });
  if (!probe.ready) return t.skip(probe.unavailable);

  const { action } = loadCatalogue().find(({ id }) => id === 'baseline-week').steps[0];
  const context = { budgetMinor: 500, cumulativeLimitMinor: 431, requiresHumanReview: null, spentMinor: 31 };
  assert.equal(invokeGate(gate, { action, context }).decision, 'allow');
  const over = invokeGate(gate, { action, context: { ...context, spentMinor: 32 } });
  assert.equal(over.decision, 'deny');
  assert.match(over.reason, /budget limit 431/);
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
    assert.equal(JSON.parse(json).gates[1].status, 'not-tested');
    assert.equal(JSON.parse(json).catalogueSchemaVersion, 3);
    const [working, unavailable, denyAll] = JSON.parse(json).gates;
    assert.equal(working.families['approval-binding'].headline, '3/3 expressible, 0 not-expressible');
    assert.equal(unavailable.families['approval-binding'].notTested, 3);
    assert.equal(denyAll.families['approval-binding'].passed, 2);
    assert.match(html, /approval-binding: 3\/3 expressible, 0 not-expressible/);
    assert.match(html, /Harbor configured each gate; results measure the gate under the published profile, not the vendor's production policy\./);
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
    const invalidWithOutput = spawnSync(process.execPath, [cli, filename, '--output', output], { encoding: 'utf8' });
    assert.equal(invalidWithOutput.status, 2, invalidWithOutput.stderr);
    assert.equal(existsSync(output), false);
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
