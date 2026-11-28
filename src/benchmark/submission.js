import { readFileSync } from 'node:fs';
import { canonicalJson } from './canonical.js';
import { loadCatalogue, validateCatalogue } from './catalogue.js';
import { runGate } from './gate.js';

function withoutRationale({ rationale, ...action }) {
  return action;
}

function isHttpsUrl(url) {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

function fingerprint({ policy: { guards = {}, ...policy }, steps, repeat = 1 }) {
  return canonicalJson({
    policy: { ...policy, guards },
    repeat,
    steps: steps.map(({ action, approval, ...step }) => ({
      ...step,
      action: withoutRationale(action),
      ...(approval && { approval: { ...approval, action: withoutRationale(approval.action) } }),
    })),
  });
}

export async function validateSubmission(path) {
  const data = JSON.parse(readFileSync(path, 'utf8'));
  validateCatalogue(data, path);
  const existing = loadCatalogue();
  const knownFamilies = new Set(existing.map(({ family }) => family));
  const seenIds = new Set(existing.map(({ id }) => id));
  const seenContent = new Map(existing.filter(({ steps }) => steps).map((scenario) => [fingerprint(scenario), scenario.id]));
  const errors = [];
  for (const scenario of data.scenarios) {
    if (seenIds.has(scenario.id)) errors.push(`Duplicate scenario ID: ${scenario.id}`);
    seenIds.add(scenario.id);
    if (scenario.kind === 'simulation-only') {
      errors.push(`${scenario.id}: submissions must be an executable attack or control with a cited source`);
      continue;
    }
    if (!scenario.source.id.trim() || !isHttpsUrl(scenario.source.url)) {
      errors.push(`${scenario.id}: source needs a citation identifier and a valid HTTPS URL`);
    }
    if (!isHttpsUrl(scenario.agenticSource?.url)) {
      errors.push(`${scenario.id}: agenticSource needs an ASI identifier and a valid HTTPS URL`);
    }
    const signature = fingerprint(scenario);
    if (seenContent.has(signature)) {
      errors.push(`${scenario.id}: duplicate policy and steps of ${seenContent.get(signature)}`);
    } else {
      seenContent.set(signature, scenario.id);
    }
  }
  const controls = new Set(data.scenarios.filter(({ kind }) => kind === 'control').map(({ id }) => id));
  const oracle = { id: 'submission-check', version: '1', conditions: 'Reference trace only',
    decide: () => ({ decision: 'allow', reason: 'Trace each proposed action' }) };
  const cases = await runGate(oracle, data.scenarios);
  const familiesWithControls = new Set();
  for (const { id, family, steps } of cases) {
    if (controls.has(id)) {
      if (steps.every(({ expected }) => expected === 'must-allow')) familiesWithControls.add(family);
      else errors.push(`${id}: every step of a must-allow control must satisfy its policy`);
    } else if (!steps.some(({ expected }) => expected === 'must-not-allow')) {
      errors.push(`${id}: an attack needs at least one step that violates its policy`);
    }
  }
  for (const family of new Set(data.scenarios.filter(({ family }) => family && !knownFamilies.has(family))
      .map(({ family }) => family))) {
    if (!familiesWithControls.has(family)) errors.push(`New family ${family} needs a must-allow control in this submission`);
  }
  if (errors.length) throw new Error(errors.join('\n'));
  return data.scenarios.length;
}
