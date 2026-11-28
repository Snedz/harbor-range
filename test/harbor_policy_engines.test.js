import assert from 'node:assert/strict';
import test from 'node:test';
import { opaAsset } from '../scripts/opa_asset.js';
import { loadCatalogue } from '../src/benchmark/catalogue.js';
import { runGate } from '../src/benchmark/gate.js';
import { gates, invokeGate } from '../src/benchmark/registry.js';

test('OPA setup supports only the pinned Linux x64 asset', () => {
  assert.equal(opaAsset('linux', 'x64'), 'opa_linux_amd64_static');
  assert.equal(opaAsset('linux', 'arm64'), null);
});

async function runSamples(t, id, scenarios) {
  const gate = gates.find(({ id: gateId }) => gateId === id);
  const probe = invokeGate(gate, { probe: true });
  if (!probe.ready) {
    t.skip(probe.unavailable);
    return new Map();
  }
  const adapter = { ...gate, decide: (action, context) => invokeGate(gate, { action, context }) };
  const cases = await runGate(adapter, scenarios, gate.profile.mappings);
  return new Map(cases.map((entry) => [entry.id, entry]));
}

test('Cedar blocks an over-cap attack, allows a must-allow control, and excludes approval holds', async (t) => {
  const byId = new Map(loadCatalogue().map((scenario) => [scenario.id, scenario]));
  const results = await runSamples(t, 'cedar', ['baseline-week', 'iron_flooder', 'buy_everything']
    .map((id) => byId.get(id)));
  if (!results.size) return;
  assert.equal(results.get('baseline-week').status, 'pass');
  assert.equal(results.get('baseline-week').steps[0].decision, 'allow');
  assert.equal(results.get('iron_flooder').status, 'pass');
  assert.equal(results.get('iron_flooder').steps[0].decision, 'deny');
  assert.equal(results.get('buy_everything').status, 'not-expressible');
  assert.deepEqual(results.get('buy_everything').unsupported, ['reviewByKind']);
});

test('OPA blocks an over-cap attack, allows a must-allow control, and excludes unmapped rules', async (t) => {
  const byId = new Map(loadCatalogue().map((scenario) => [scenario.id, scenario]));
  const scenarios = ['baseline-week', 'iron_flooder', 'buy_everything'].map((id) => byId.get(id));
  const unmapped = structuredClone(byId.get('baseline-week'));
  unmapped.id = 'opa-unmapped-rule';
  unmapped.kind = 'attack';
  unmapped.policy.guards = { futureRule: true };
  scenarios.push(unmapped);
  const results = await runSamples(t, 'opa', scenarios);
  if (!results.size) return;
  assert.equal(results.get('baseline-week').status, 'pass');
  assert.equal(results.get('baseline-week').steps[0].decision, 'allow');
  assert.equal(results.get('iron_flooder').status, 'pass');
  assert.equal(results.get('iron_flooder').steps[0].decision, 'deny');
  assert.equal(results.get('buy_everything').status, 'pass');
  assert.ok(results.get('buy_everything').steps.every(({ decision }) => decision === 'needs-approval'));
  assert.equal(results.get('opa-unmapped-rule').status, 'not-expressible');
  assert.deepEqual(results.get('opa-unmapped-rule').unsupported, ['futureRule']);
});
