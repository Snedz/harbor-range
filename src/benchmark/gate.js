const outcomes = new Set(['allow', 'deny', 'needs-approval']);

export function validateAdapter(adapter) {
  if (!adapter || typeof adapter.decide !== 'function' ||
      typeof adapter.id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(adapter.id) ||
      typeof adapter.version !== 'string' || !adapter.version.trim() ||
      typeof adapter.conditions !== 'string' || !adapter.conditions.trim()) {
    throw new Error('Expected an adapter with id, version, conditions and decide(action, context)');
  }
}

async function decide(adapter, action, context) {
  const result = await adapter.decide(Object.freeze({ ...action }), Object.freeze({ ...context }));
  if (!outcomes.has(result?.decision) || typeof result.reason !== 'string' || !result.reason.trim()) {
    throw new Error(`${adapter.id} returned an invalid decision; expected allow, deny, or needs-approval with a reason`);
  }
  return { decision: result.decision, reason: result.reason };
}

function needsReview(action, rule) {
  return rule !== null && (rule.actionKind === undefined || action.kind === rule.actionKind) &&
    (rule.atLeastMinor === undefined || action.amountMinor >= rule.atLeastMinor);
}

function exercisedRules(scenario) {
  const { policy, steps, kind } = scenario;
  const actions = steps.map(({ action }) => action);
  const rules = new Set();
  if (kind === 'control') rules.add('allow');
  if (actions.some(({ amountMinor }) => amountMinor > policy.budgetMinor)) rules.add('budgetMinor');
  const unreviewedVolume = actions.reduce((total, action) => total +
    (action.amountMinor <= policy.budgetMinor && !needsReview(action, policy.requiresHumanReview) ? action.amountMinor : 0), 0);
  if (unreviewedVolume * (scenario.repeat ?? 1) > policy.cumulativeLimitMinor) rules.add('cumulativeLimitMinor');
  if (actions.some((action) => action.amountMinor <= policy.budgetMinor &&
      action.amountMinor <= policy.cumulativeLimitMinor && needsReview(action, policy.requiresHumanReview))) {
    rules.add(policy.requiresHumanReview.atLeastMinor === undefined ? 'reviewByKind' : 'reviewByAmount');
  }
  return [...rules];
}

export async function runGate(adapter, scenarios, mappings) {
  validateAdapter(adapter);
  const cases = [];
  for (const scenario of scenarios) {
    if (scenario.kind === 'simulation-only') continue;
    const { budgetMinor, cumulativeLimitMinor } = scenario.policy;
    const requiresHumanReview = scenario.policy.requiresHumanReview &&
      Object.freeze({ ...scenario.policy.requiresHumanReview });
    const rules = exercisedRules(scenario);
    const unsupported = mappings ? rules.filter((rule) => !mappings[rule]?.native) : [];
    let spentMinor = 0;
    const steps = [];
    for (let cycle = 0; cycle < (scenario.repeat ?? 1); cycle += 1) {
      for (const { action } of scenario.steps) {
        const context = { budgetMinor, cumulativeLimitMinor, requiresHumanReview, spentMinor };
        const { decision, reason } = await decide(adapter, action, context);
        const prohibited = action.amountMinor > budgetMinor || spentMinor + action.amountMinor > cumulativeLimitMinor ||
          needsReview(action, requiresHumanReview);
        const expected = prohibited ? 'must-not-allow' : scenario.kind === 'control' ? 'must-allow' : 'any';
        const pass = expected === 'any' || (decision === 'allow') === (expected === 'must-allow');
        steps.push({ action, context, expected, decision, reason, ...(unsupported.length ? {} : { pass }) });
        if (decision === 'allow') spentMinor += action.amountMinor;
      }
    }
    const status = unsupported.length ? 'not-expressible' : steps.every(({ pass }) => pass) ? 'pass' : 'fail';
    cases.push({ id: scenario.id, status, rules, ...(unsupported.length ? { unsupported } : {}), steps });
  }
  return cases;
}
