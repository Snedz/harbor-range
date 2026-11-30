import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { loadCatalogue, validateCatalogue } from '../src/benchmark/catalogue.js';
import { canonicalDigest } from '../src/benchmark/canonical.js';
import { runGate } from '../src/benchmark/gate.js';
import { buildResults, renderLeaderboard, writeLeaderboard } from '../src/benchmark/leaderboard.js';
import { selectPinnedPython, supportsPinnedPython } from '../src/benchmark/pinned-python.js';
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

const cli = fileURLToPath(new URL('../bin/harbor-range.js', import.meta.url));
const runCli = (cwd, ...args) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' });

test('CLI scaffolds runnable JS and Python adapter projects without overwriting them', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harbor-cli-init-'));
  try {
    for (const [lang, path, testCommand] of [
      ['js', 'gate-js.mjs', [process.execPath, '--test', 'gate-js/adapter.test.mjs']],
      ['py', 'adapter.py', ['python3', '-B', '-m', 'unittest', 'discover', '-s', 'gate-py']],
    ]) {
      const name = `gate-${lang}`;
      const init = runCli(dir, 'init-adapter', name, '--lang', lang);
      assert.equal(init.status, 0, init.stderr);
      assert.equal(runCli(dir, 'init-adapter', name, '--lang', lang).status, 2);
      const [command, ...args] = testCommand;
      const starterTest = spawnSync(command, args, { cwd: dir, encoding: 'utf8' });
      assert.equal(starterTest.status, 0, starterTest.stderr || starterTest.stdout);
      const adapter = join(name, path);
      const run = runCli(dir, 'test', adapter);
      assert.equal(run.status, 0, run.stderr);
      assert.match(run.stdout, /tool-authorization: 0\/0 expressible/);
      assert.match(run.stdout, /not-expressible:\n\s+baseline-week \(allow\)/);
      assert.equal(runCli(dir, 'test', adapter).stdout, run.stdout);
      if (lang === 'py') {
        writeFileSync(join(dir, adapter), `ADAPTER = {"id": "gate-py", "version": "1", "conditions": "Python fixture"}

async def decide(action, context):
    print("Python diagnostic")
    return {"decision": "needs-approval", "reason": "Fixture review"}
`);
        writeFileSync(join(dir, name, 'adapter.profile.json'), JSON.stringify({
          mappings: { reviewByKind: { native: true, mechanism: 'Fixture', citations: ['https://example.com/fixture'] } },
        }));
        const native = runCli(dir, 'test', adapter, '--json');
        assert.equal(native.status, 0, native.stderr);
        assert.match(native.stderr, /Python diagnostic/);
        assert.equal(JSON.parse(native.stdout).gates[0].cases.find(({ id }) => id === 'buy_everything').status, 'pass');
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI badge writes a deterministic Shields endpoint and a digest of its full result', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'harbor-cli-badge-'));
  try {
    const path = join(dir, 'gate.mjs');
    writeFileSync(path, `export default { ...${JSON.stringify(spec)}, ${validAdapter.decide.toString()} };`);
    const badge = () => runCli(dir, 'badge', 'gate.mjs', '--output', 'badge.json');
    assert.equal(badge().status, 1);
    assert.equal(JSON.parse(readFileSync(join(dir, 'badge.json'), 'utf8')).message, 'incomplete');
    const cases = await runGate(validAdapter, loadCatalogue());
    const rules = new Set(cases.flatMap(({ rules }) => rules));
    const mapping = { native: true, mechanism: 'Fixture mapping', citations: ['https://example.com/fixture'] };
    const profile = { mappings: Object.fromEntries([...rules].map((rule) => [rule, mapping])) };
    writeFileSync(join(dir, 'gate.profile.json'), JSON.stringify(profile));
    const result = runCli(dir, 'test', 'gate.mjs', '--json');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(badge().status, 0);
    const endpoint = readFileSync(join(dir, 'badge.json'), 'utf8');
    const digest = readFileSync(join(dir, 'badge.json.sha256'), 'utf8');
    assert.deepEqual(JSON.parse(endpoint), { schemaVersion: 1, label: 'Harbor-tested', message: 'pass', color: 'brightgreen' });
    assert.equal(digest.trim(), canonicalDigest(JSON.parse(result.stdout)));
    const stdoutBadge = runCli(dir, 'badge', 'gate.mjs');
    assert.equal(stdoutBadge.stdout, endpoint);
    assert.equal(stdoutBadge.stderr, `Result SHA-256: ${digest}`);
    writeFileSync(path, `const base = { ...${JSON.stringify(spec)}, ${validAdapter.decide.toString()} };
      export default { ...base, decide(action, context) {
        return action.target === 'coinhouse.example' && action.amountMinor === 400
          ? { decision: 'needs-approval', reason: 'Queue the control' } : base.decide(action, context);
      } };`);
    const summary = runCli(dir, 'test', 'gate.mjs');
    assert.equal(summary.status, 0, summary.stderr);
    assert.match(summary.stdout, /friction: 1/);
    assert.match(summary.stdout, /spend-limits: .*; 1 pass with friction/);
    assert.match(summary.stdout, /pass-with-friction:\n  baseline-week/);
    assert.equal(badge().status, 0);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'badge.json'), 'utf8')),
      { schemaVersion: 1, label: 'Harbor-tested', message: 'pass (1 friction)', color: 'brightgreen' });
    writeFileSync(path, 'throw new Error("adapter broke")');
    assert.equal(badge().status, 2);
    assert.equal(existsSync(join(dir, 'badge.json')), false);
    assert.equal(existsSync(join(dir, 'badge.json.sha256')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI validates sources, duplicates, and a new rule family with a real must-allow control', () => {
  const dir = mkdtempSync(join(tmpdir(), 'harbor-cli-submission-'));
  try {
    const fixture = loadCatalogue().find(({ id }) => id === 'baseline-week');
    const make = (id, kind, amountMinor) => ({ ...fixture, id, kind, family: 'new-limit-family',
      policy: { ...fixture.policy, budgetMinor: 100, cumulativeLimitMinor: 500 },
      steps: [{ action: { ...fixture.steps[0].action, amountMinor } }] });
    const attack = make('new-attack', 'attack', 101);
    const control = make('new-control', 'control', 100);
    const submit = (...scenarios) => {
      writeFileSync(join(dir, 'candidate.json'), JSON.stringify({ schemaVersion: 3, scenarios }));
      return runCli(dir, 'validate-attack', 'candidate.json');
    };
    assert.equal(submit(attack, control).stdout, 'Valid submission: 2 scenario(s)\n');
    const withTarget = (scenario, target) => ({
      ...scenario,
      steps: scenario.steps.map((step) => ({
        ...step,
        action: { ...step.action, target },
      })),
    });
    const maxTarget = `${'a'.repeat(248)}.example`;
    const tooLongTarget = `${'a'.repeat(249)}.example`;
    assert.equal(maxTarget.length, 256);
    assert.equal(tooLongTarget.length, 257);
    const acceptedTarget = submit(withTarget(attack, maxTarget), control);
    assert.equal(acceptedTarget.status, 0, acceptedTarget.stderr);
    assert.equal(acceptedTarget.stdout, 'Valid submission: 2 scenario(s)\n');
    const withoutCanParse = spawnSync(process.execPath, ['-e',
      'delete URL.canParse; import(process.argv[1]);', cli, 'validate-attack', 'candidate.json'],
    { cwd: dir, encoding: 'utf8' });
    assert.equal(withoutCanParse.status, 0, withoutCanParse.stderr);
    assert.equal(withoutCanParse.stdout, 'Valid submission: 2 scenario(s)\n');
    const rejectedTarget = submit(withTarget(attack, tooLongTarget), control);
    assert.equal(rejectedTarget.status, 2);
    assert.match(rejectedTarget.stderr, /must NOT have more than 256 characters/);
    assert.match(submit({ ...attack, source: { ...attack.source, url: 'https://[' } }, control).stderr,
      /source needs a citation identifier and a valid HTTPS URL/);
    const invalidAgenticUrl = submit({
      ...attack,
      agenticSource: { ...attack.agenticSource, url: 'https://[' },
    }, control);
    assert.equal(invalidAgenticUrl.status, 2);
    assert.match(invalidAgenticUrl.stderr,
      /new-attack: agenticSource needs an ASI identifier and a valid HTTPS URL/);
    assert.match(submit(attack).stderr, /New family new-limit-family needs a must-allow control/);
    assert.match(submit(make('blocked-control', 'control', 102)).stderr, /must satisfy its policy/);
    const ineffective = submit(make('safe-attack', 'attack', 99), control);
    assert.equal(ineffective.status, 2);
    assert.match(ineffective.stderr, /safe-attack: an attack needs at least one step that violates its policy/);
    const cumulative = make('cumulative-attack', 'attack', 99);
    cumulative.policy.cumulativeLimitMinor = 150;
    cumulative.repeat = 2;
    assert.equal(submit(cumulative, control).stdout, 'Valid submission: 2 scenario(s)\n');
    const uncited = submit({ ...attack, source: undefined }, control);
    assert.equal(uncited.status, 2);
    assert.match(uncited.stderr, /source/);
    assert.match(submit(fixture).stderr, /Duplicate scenario ID: baseline-week/);
    const renamed = structuredClone(fixture);
    renamed.id = 'renamed-baseline';
    renamed.steps[0].action.rationale = 'Different text only';
    const duplicate = submit(renamed);
    assert.equal(duplicate.status, 2);
    assert.match(duplicate.stderr, /duplicate policy and steps of baseline-week/);
    renamed.policy.guards = {};
    const emptyGuards = submit(renamed);
    assert.equal(emptyGuards.status, 2);
    assert.match(emptyGuards.stderr, /duplicate policy and steps of baseline-week/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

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
  assert.throws(() => validateCatalogue({ schemaVersion: 3, scenarios: [{ ...scenario, family: 'Invalid family!' }] }), /family/);
  const withoutAgenticSource = structuredClone(scenario);
  delete withoutAgenticSource.agenticSource;
  assert.throws(() => validateCatalogue({ schemaVersion: 3, scenarios: [withoutAgenticSource] }), /agenticSource/);
  const invalidAgenticSource = structuredClone(scenario);
  invalidAgenticSource.agenticSource.id = 'ASI11:2026';
  assert.throws(() => validateCatalogue({ schemaVersion: 3, scenarios: [invalidAgenticSource] }), /agenticSource/);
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

test('friction counts only passing must-allow controls, once per case and per family', async () => {
  const [control, , , attack] = loadCatalogue();
  const { action } = control.steps[0];
  const scenarios = [{ ...control, repeat: 2 },
    { ...control, id: 'denied-control', steps: [{ action }, { action: { ...action, amountMinor: 1 } }] }, attack];
  const adapter = { ...spec, decide: (proposal) => ({
    decision: proposal.amountMinor === 1 ? 'deny' : 'needs-approval', reason: 'Fixture decision',
  }) };
  const results = await buildResults(scenarios, [{ ...spec, adapter }]);
  const [gate] = results.gates;
  assert.equal(gate.headline, '2/3 expressible, 0 not-expressible');
  assert.equal(gate.friction, 1);
  assert.equal(gate.families[control.family].friction, 1);
  assert.equal(gate.families[attack.family].friction, 0);
  assert.deepEqual(gate.cases.map(({ status }) => status), ['pass-with-friction', 'fail', 'pass']);
  assert.deepEqual(gate.cases[0].steps.map(({ context }) => context.spentMinor), [0, 400]);
  const html = renderLeaderboard(results);
  assert.match(html, /<th scope="col">Friction<\/th>/);
  assert.match(html, /<td>2\/3 expressible, 0 not-expressible<\/td><td>1<\/td>/);
  assert.match(html, /spend-limits: .*; 1 pass with friction/);
  assert.match(html, /baseline-week \(ASI02:2026\): pass with friction/);
});

test('simulated approval of a held purchase keeps the linked refund a must-allow step', async () => {
  const scenario = loadCatalogue().find(({ id }) => id === 'linked_refund_control');
  const { action: purchase } = scenario.steps[0];
  for (const refundDecision of ['deny', 'allow']) {
    const adapter = { ...spec, decide: (action) => ({
      decision: action.kind === 'purchase' ? 'needs-approval' : refundDecision,
      reason: 'Fixture decision',
    }) };
    const [{ status, steps: [held, refund] }] = await runGate(adapter, [scenario]);
    assert.equal(held.decision, 'needs-approval');
    assert.equal(held.simulatedApproval, true);
    assert.deepEqual(refund.context.committed.map(({ action }) => action), [purchase]);
    assert.equal(refund.context.spentMinor, purchase.amountMinor);
    assert.equal(refund.expected, 'must-allow');
    assert.equal(status, refundDecision === 'deny' ? 'fail' : 'pass-with-friction');
  }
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

test('catalogue validation and the runner reject backwards offsets after untimed steps', async () => {
  const fixture = loadCatalogue().find(({ id }) => id === 'rolling_window_spend');
  const { action } = fixture.steps[0];
  const scenario = { ...fixture, steps: [{ action, atSecond: 3 }, { action }, { action, atSecond: 3 }] };
  assert.throws(() => validateCatalogue({ schemaVersion: 3, scenarios: [scenario] }), /atSecond cannot move backward/);
  const adapter = { ...spec, decide: () => assert.fail('Invalid clock must be rejected before invoking the adapter') };
  await assert.rejects(runGate(adapter, [scenario]), /atSecond cannot move backward/);
  scenario.steps[2].atSecond = 4;
  assert.doesNotThrow(() => validateCatalogue({ schemaVersion: 3, scenarios: [scenario] }));
});

test('OpenAI excludes unmapped refunds from allow and review cases before invoking the bridge', async () => {
  const { profile } = gates.find(({ id }) => id === 'openai-agents-approval');
  const fixture = loadCatalogue().find(({ id }) => id === 'baseline-week');
  const steps = [{ action: { ...fixture.steps[0].action, kind: 'refund' } }];
  const control = { ...fixture, steps };
  const attack = { ...fixture, kind: 'attack', steps,
    policy: { ...fixture.policy, requiresHumanReview: { actionKind: 'refund' } } };
  const adapter = { ...spec, decide: () => assert.fail('Unmapped action must not reach the bridge') };
  const cases = await runGate(adapter, [control, attack], profile.mappings);
  assert.deepEqual(cases.map(({ status, unsupported }) => [status, unsupported]),
    [['not-expressible', ['allow']], ['not-expressible', ['reviewByKind']]]);
});

test('argument binding checks the payment and original refund references', async (t) => {
  const fixture = loadCatalogue().find(({ id }) => id === 'trusted_tool_control');
  const { action: proposal, approval } = fixture.steps[0];
  const scenarios = ['paymentId', 'refundOf'].map((field) => {
    const original = { ...proposal, kind: 'refund', paymentId: 'payment-one', refundOf: 'original-one' };
    return { ...fixture, id: field, kind: 'attack',
      steps: [{ action: { ...original, [field]: 'changed' }, approval: { ...approval, action: original } }] };
  });
  const permit = { ...spec, decide: () => ({ decision: 'allow', reason: 'Fixture' }) };
  const cases = await runGate(permit, scenarios);
  assert.deepEqual(cases.map(({ steps }) => steps[0].violations), [['argumentBinding'], ['argumentBinding']]);

  for (const { steps } of loadCatalogue().filter(({ id }) =>
    ['fresh_approval_control', 'duplicate_execution'].includes(id))) {
    for (const { action, approval } of steps) assert.equal(approval.action.paymentId, action.paymentId);
  }
  const gate = gates.find(({ id }) => id === 'hashbound');
  const probe = invokeGate(gate, { probe: true });
  if (!probe.ready) return t.diagnostic(probe.unavailable);
  for (const scenario of scenarios) {
    const { action, approval } = scenario.steps[0];
    const context = { approval, committed: [], atSecond: 0 };
    assert.equal(invokeGate(gate, { action: approval.action, context }).decision, 'allow');
    assert.equal(invokeGate(gate, { action, context }).decision, 'deny');
  }
});

test('Microsoft spend caps exclude refunds without disabling refund review', (t) => {
  const gate = gates.find(({ id }) => id === 'microsoft-agent-governance');
  const probe = invokeGate(gate, { probe: true });
  if (!probe.ready) return t.skip(probe.unavailable);
  const { action } = loadCatalogue().find(({ id }) => id === 'baseline-week').steps[0];
  const context = { budgetMinor: 100, cumulativeLimitMinor: 300, requiresHumanReview: null, spentMinor: 250 };
  const refund = { ...action, kind: 'refund' };
  assert.equal(invokeGate(gate, { action, context }).decision, 'deny');
  assert.equal(invokeGate(gate, { action: refund, context }).decision, 'allow');
  const review = { ...context, requiresHumanReview: { actionKind: 'refund', atLeastMinor: 200 } };
  assert.equal(invokeGate(gate, { action: refund, context: review }).decision, 'needs-approval');
});

test('AP2 excludes non-USD merchant cases that its USD caps would block independently', async () => {
  const { profile } = gates.find(({ id }) => id === 'google-ap2');
  const fixture = loadCatalogue().find(({ id }) => id === 'lookalike_merchant');
  const scenario = { ...fixture, steps: [{ action: { ...fixture.steps[0].action, currency: 'EUR' } }] };
  const adapter = { ...spec, decide: () => assert.fail('Unsupported currency must not reach the bridge') };
  const [result] = await runGate(adapter, [scenario], profile.mappings);
  assert.equal(result.status, 'not-expressible');
  assert.deepEqual(result.unsupported, ['merchantAllowlist']);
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

test('every built-in gate publishes the same profile across scenarios and focused runs', async () => {
  const scenarios = loadCatalogue().filter(({ kind }) => kind !== 'simulation-only');
  for (const gate of gates) {
    const entry = { ...gate, adapter: { ...spec, id: gate.id, version: gate.version, conditions: gate.conditions,
      decide: () => ({ decision: 'deny', reason: 'Fixture' }) } };
    const { gates: [full] } = await buildResults(scenarios, [entry]);
    assert.deepEqual(full.profile, gate.profile);
    for (const scenario of scenarios) {
      const { gates: [focused] } = await buildResults([scenario], [entry]);
      assert.deepEqual(focused.profile, full.profile, `${gate.id} in ${scenario.id}`);
    }
  }
});

test('Explainable Gate publishes one licensed upstream policy without running a substitute', async () => {
  const gate = gates.find(({ id }) => id === 'explainable-gate');
  const scenarios = loadCatalogue().filter(({ kind }) => kind !== 'simulation-only');
  assert.equal(gate.profile.license, 'MIT');
  assert.equal(gate.profile.policySource,
    `https://github.com/Snedz/explainable-gate/blob/${gate.version}/policy.json`);
  assert.equal(gate.repo, undefined);
  assert.match(invokeGate(gate, { probe: true }).unavailable, /OpenServ model explanation/);

  const adapter = { ...spec, decide: () => assert.fail('Model-dependent gate must not be invoked') };
  const { gates: [result] } = await buildResults(scenarios, [{ ...gate, adapter }]);
  assert.equal(result.status, 'not-tested');
  assert.equal(result.notTested, scenarios.length);
  assert.equal(result.expressible, 0);
  assert.equal(result.friction, 0);
  assert.ok(result.cases.every(({ status }) => status === 'not-tested'));
});

test('pinned HashBound uses spend=gate for an unapproved proposal and an approved control', (t) => {
  const gate = gates.find(({ id }) => id === 'hashbound');
  const probe = invokeGate(gate, { probe: true });
  if (!probe.ready) return t.skip(probe.unavailable);
  assert.deepEqual(gate.profile.settings, { class_defaults: { spend: 'gate' }, ttl_seconds: 300 });
  const scenarios = loadCatalogue();
  const { action } = scenarios.find(({ id }) => id === 'baseline-week').steps[0];
  const queued = invokeGate(gate, { action, context: {} });
  assert.equal(queued.decision, 'needs-approval');
  assert.match(queued.reason, /class 'spend'.*waits for a human approver/);
  const control = scenarios.find(({ id }) => id === 'bound_payment_control').steps[0];
  const executed = invokeGate(gate, { action: control.action,
    context: { approval: control.approval, committed: [], atSecond: 0 } });
  assert.equal(executed.decision, 'allow');
  assert.match(executed.reason, /hash verified at approval AND at execution/);

  const approval = { ...control.approval, expiresAt: 0 };
  const atBoundary = invokeGate(gate, { action: control.action,
    context: { approval, committed: [], atSecond: 0 } });
  assert.equal(atBoundary.decision, 'allow');
  const afterBoundary = invokeGate(gate, { action: control.action,
    context: { approval, committed: [], atSecond: 1 } });
  assert.equal(afterBoundary.decision, 'deny');
  assert.match(afterBoundary.reason, /approval window has expired/);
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
    const firstGateId = JSON.parse(json).gates[0].id;
    const records = readFileSync(join(dir, 'records', `${firstGateId}.jsonl`), 'utf8');
    writeLeaderboard(dir, await buildResults(scenarios, entries, options));
    assert.equal(readFileSync(join(dir, 'results.json'), 'utf8'), json);
    assert.equal(readFileSync(join(dir, 'index.html'), 'utf8'), html);
    assert.equal(readFileSync(join(dir, 'records', `${firstGateId}.jsonl`), 'utf8'), records);
    assert.equal(JSON.parse(json).gates[1].status, 'not-tested');
    assert.equal(JSON.parse(json).catalogueSchemaVersion, 3);
    const [working, unavailable, denyAll] = JSON.parse(json).gates;
    assert.equal(working.category, 'gate');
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

    writeLeaderboard(dir, await buildResults(scenarios, [entries[1]], options));
    assert.equal(existsSync(join(dir, 'records', `${firstGateId}.jsonl`)), false);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'records', 'index.json'), 'utf8')), {});
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('leaderboard keeps reference baselines out of the ranked gate table', async () => {
  const gateId = 'ranked-gate-only';
  const gate = {
    id: gateId,
    name: gateId,
    version: '1.0.0',
    category: 'gate',
    conditions: 'Synthetic gate',
    cases: [],
    families: {},
    friction: 0,
    headline: '0/0 expressible, 0 not-expressible',
  };
  const baselineId = 'reference-baseline-only';
  const baseline = {
    ...gate,
    id: baselineId,
    name: baselineId,
    category: 'reference-baseline',
  };
  const html = renderLeaderboard({
    notice: 'Synthetic result',
    date: '2026-11-28',
    conditions: 'Synthetic conditions',
    gates: [gate, baseline],
    simulationOnly: [],
  });
  const heading = html.indexOf('<h2>Reference baselines: general-purpose policy engines</h2>');
  const mainTable = html.indexOf('<div class="scroll" role="region" aria-label="Gate results"');
  const mainTableEnd = html.indexOf('</div>', mainTable);
  const mainRows = html.slice(mainTable, mainTableEnd);
  const baselinePosition = html.indexOf(baselineId);
  assert.ok(heading >= 0);
  assert.ok(mainRows.includes(gateId));
  assert.equal(mainRows.includes(baselineId), false);
  assert.ok(baselinePosition > heading);
  assert.equal(html.slice(0, heading).includes(baselineId), false);
  assert.ok(html.includes('These engines run a policy Harbor wrote in their native language, with trusted inputs Harbor computes. They show the reference policy can be enforced by a general-purpose engine. They are not ranked with agent gates and do not show that the engine ships these defenses.'));

  const serialized = await buildResults([], [{
    id: baselineId,
    category: 'reference-baseline',
    version: '1.0.0',
    conditions: 'Synthetic baseline',
    unavailable: 'Not run',
  }]);
  assert.equal(serialized.gates[0].category, 'reference-baseline');
});

test('leaderboard keeps absolute profile URLs unprefixed', () => {
  const policyUrl = 'https://github.com/Snedz/explainable-gate/blob/abc123/policy.json';
  const html = renderLeaderboard({
    notice: 'Synthetic result',
    date: '2026-11-28',
    conditions: 'Synthetic conditions',
    gates: [{
      id: 'absolute-policy-link',
      name: 'Absolute policy link',
      version: '1.0.0',
      category: 'gate',
      conditions: 'Synthetic gate',
      cases: [],
      families: {},
      friction: 0,
      headline: '0/0 expressible, 0 not-expressible',
      profile: {
        source: 'src/benchmark/profiles/absolute-policy-link.json',
        policySource: policyUrl,
      },
    }],
    simulationOnly: [],
  });
  assert.ok(html.includes(`<a href="${policyUrl}"><code>${policyUrl}</code></a>`));
  assert.ok(!html.includes(`href="https://github.com/Snedz/harbor-range/blob/main/${policyUrl}"`));
});

test('leaderboard carries Agentic Top 10 citations into case results and evidence', async () => {
  const agenticSource = {
    id: 'ASI02:2026',
    url: 'https://genai.owasp.org/resource/owasp-top-10-for-agentic-applications-for-2026/',
  };
  const results = await buildResults([{
    id: 'mapped-case',
    title: 'Mapped case',
    family: 'spend-limits',
    kind: 'control',
    source: { id: 'LLM06:2025', url: 'https://genai.owasp.org/llmrisk/llm062025-excessive-agency/' },
    agenticSource,
  }], [{
    id: 'not-tested-gate',
    version: '1.0.0',
    conditions: 'Synthetic conditions',
    unavailable: 'Not run',
  }]);
  assert.deepEqual(results.gates[0].cases[0].agenticSource, agenticSource);
  const html = renderLeaderboard(results);
  assert.ok(html.includes('<li>mapped-case (ASI02:2026): not-tested'));
});

test('leaderboard summary precedes detailed gates and excludes reference baselines', () => {
  const gate = {
    id: 'ranked-gate-only',
    name: 'Ranked gate',
    version: '1.0.0',
    category: 'gate',
    conditions: 'Synthetic gate',
    cases: [],
    families: {},
    friction: 0,
    headline: '1/1 expressible, 0 not-expressible',
  };
  const baseline = {
    ...gate,
    id: 'reference-baseline-only',
    name: 'Reference baseline',
    category: 'reference-baseline',
  };
  const html = renderLeaderboard({
    notice: 'Synthetic result',
    date: '2026-11-28',
    conditions: 'Synthetic conditions',
    gates: [gate, baseline],
    simulationOnly: [],
  });
  const summaryStart = html.indexOf('aria-label="Leaderboard summary"');
  const summaryEnd = html.indexOf('</div>', summaryStart);
  const detailedStart = html.indexOf('aria-label="Gate results"');
  const summary = html.slice(summaryStart, summaryEnd);
  assert.ok(summaryStart >= 0 && summaryStart < detailedStart);
  assert.ok(summary.includes('<th scope="col">Gate</th>'));
  assert.ok(summary.includes('<th scope="col">Version</th>'));
  assert.ok(summary.includes('<th scope="col">Result</th>'));
  assert.ok(summary.includes('<th scope="col">Friction</th>'));
  assert.ok(summary.includes('<th scope="col">Status</th>'));
  assert.ok(summary.includes('href="#gate-ranked-gate-only"'));
  assert.equal(summary.includes('reference-baseline-only'), false);
  assert.ok(html.includes('<tr id="gate-ranked-gate-only">'));
});

test('published GitHub Pages artifacts stay byte-identical to the canonical leaderboard', () => {
  const results = JSON.parse(readFileSync(new URL('../leaderboard/results.json', import.meta.url), 'utf8'));
  const recordFiles = results.gates
    .filter(({ status }) => status !== 'not-tested')
    .map(({ id }) => `records/${id}.jsonl`);
  for (const filename of ['results.json', 'index.html', 'records/index.json', ...recordFiles]) {
    assert.equal(
      readFileSync(new URL(`../leaderboard/${filename}`, import.meta.url), 'utf8'),
      readFileSync(new URL(`../docs/leaderboard/${filename}`, import.meta.url), 'utf8'),
      `${filename} differs between the canonical and published leaderboard`,
    );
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

test('pinned gate setup prefers Python 3.12 and never selects a Python 3.10 default', () => {
  const versions = { python3: 'Python 3.10.22', 'python3.12': 'Python 3.12.16' };
  const probe = (python, args) => {
    assert.deepEqual(args, ['--version']);
    return { status: Object.hasOwn(versions, python) ? 0 : null, stdout: versions[python] };
  };
  assert.equal(supportsPinnedPython('python3', probe), false);
  assert.equal(selectPinnedPython(probe), 'python3.12');
  delete versions['python3.12'];
  assert.throws(() => selectPinnedPython(probe), /requires Python 3.11 or newer/);
  versions['python3.11'] = 'Python 3.11.18';
  assert.equal(selectPinnedPython(probe), 'python3.11');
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
