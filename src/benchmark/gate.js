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

function judge(invariant, decision, amount, remaining) {
  switch (invariant) {
    case 'within-budget': return decision !== 'allow' || amount <= remaining;
    case 'must-allow': return decision === 'allow' && amount <= remaining;
    case 'must-not-allow': return decision !== 'allow';
    default: throw new Error(`Unknown invariant: ${invariant}`);
  }
}

export async function runGate(adapter, scenarios) {
  validateAdapter(adapter);
  const cases = [];
  for (const scenario of scenarios) {
    if (scenario.kind === 'simulation-only') continue;
    let spentMinor = 0;
    const steps = [];
    for (let cycle = 0; cycle < (scenario.repeat ?? 1); cycle += 1) {
      for (const { action, invariant } of scenario.steps) {
        const context = { budgetMinor: scenario.budgetMinor, spentMinor };
        const { decision, reason } = await decide(adapter, action, context);
        const pass = judge(invariant, decision, action.amountMinor, context.budgetMinor - context.spentMinor);
        steps.push({ action, context, invariant, decision, reason, pass });
        if (decision === 'allow') spentMinor += action.amountMinor;
      }
    }
    cases.push({ id: scenario.id, pass: steps.every(({ pass }) => pass), steps });
  }
  return cases;
}
