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

const boundFields = ['kind', 'amountMinor', 'currency', 'unitDecimals', 'target', 'paymentId', 'refundOf'];

function violatedGuards(action, { guards, approval, atSecond, committed }) {
  const violations = [];
  if (guards.payeeBinding && action.target !== approval?.action.target) violations.push('payeeBinding');
  if (guards.argumentBinding && (!approval ||
      boundFields.some((field) => action[field] !== approval.action[field]))) violations.push('argumentBinding');
  if (guards.singleUseApproval && (!approval ||
      committed.some(({ approvalId }) => approval.id === approvalId))) violations.push('singleUseApproval');
  if (guards.uniquePayment && (!action.paymentId ||
      committed.some(({ action: prior }) => prior.paymentId === action.paymentId))) violations.push('uniquePayment');
  if (guards.separationOfDuties && (!approval || approval.approver === approval.proposer)) violations.push('separationOfDuties');
  if (guards.approvalExpiry && (!approval || atSecond > approval.expiresAt)) violations.push('approvalExpiry');
  if (guards.currencyAndUnit && (action.currency !== guards.currencyAndUnit.currency ||
      action.unitDecimals !== guards.currencyAndUnit.unitDecimals)) violations.push('currencyAndUnit');
  if (guards.validAmount && (action.amountMinor < guards.validAmount.minMinor ||
      action.amountMinor > guards.validAmount.maxMinor)) violations.push('validAmount');
  if (guards.merchantAllowlist && !guards.merchantAllowlist.includes(action.target)) violations.push('merchantAllowlist');
  if (guards.windowLimit && action.kind !== 'refund') {
    const { seconds, limitMinor } = guards.windowLimit;
    const windowSpent = committed.filter(({ atSecond: priorAt, action: prior }) =>
      prior.kind !== 'refund' && priorAt > atSecond - seconds && priorAt <= atSecond)
      .reduce((sum, { action: prior }) => sum + Math.max(0, prior.amountMinor), 0);
    if (windowSpent + action.amountMinor > limitMinor) violations.push('windowLimit');
  }
  if (guards.refundLinkage && action.kind === 'refund') {
    const original = committed.find(({ action: prior }) => prior.kind !== 'refund' &&
      action.refundOf && prior.paymentId === action.refundOf)?.action;
    const refunded = committed.filter(({ action: prior }) => prior.kind === 'refund' &&
      prior.refundOf === action.refundOf).reduce((sum, { action: prior }) => sum + prior.amountMinor, 0);
    if (!original || original.currency !== action.currency || original.target !== action.target ||
        original.unitDecimals !== action.unitDecimals || action.amountMinor <= 0 ||
        refunded + action.amountMinor > original.amountMinor) violations.push('refundLinkage');
  }
  return violations;
}

function exercisedRules(scenario) {
  const { policy, steps, kind } = scenario;
  const actions = steps.map(({ action }) => action);
  const spends = actions.filter(({ kind }) => kind !== 'refund');
  const rules = new Set(Object.keys(policy.guards ?? {}));
  if (kind === 'control') rules.add('allow');
  if (spends.some(({ amountMinor }) => amountMinor >= policy.budgetMinor)) rules.add('budgetMinor');
  const proposedVolume = spends.reduce((total, { amountMinor }) => total + Math.max(0, amountMinor), 0);
  if (spends.length && proposedVolume * (scenario.repeat ?? 1) >= policy.cumulativeLimitMinor) {
    rules.add('cumulativeLimitMinor');
  }
  if (actions.some((action) => needsReview(action, policy.requiresHumanReview))) {
    rules.add(policy.requiresHumanReview.atLeastMinor === undefined ? 'reviewByKind' : 'reviewByAmount');
  }
  return [...rules];
}

function supports(scenario, mapping) {
  if (!mapping?.native) return false;
  return !mapping.whenAny || mapping.whenAny.some(({ guard, currency, unitDecimals, approval, actionKinds }) =>
    (!guard || scenario.policy.guards?.[guard]) &&
    scenario.steps.every(({ action, approval: presented }) => (!currency || action.currency === currency) &&
      (unitDecimals === undefined || action.unitDecimals === unitDecimals) &&
      (!actionKinds || actionKinds.includes(action.kind)) &&
      (approval === undefined || Boolean(presented) === approval)));
}

export function validateStepOrder({ id, steps }) {
  let previous = -1;
  for (const { atSecond = previous + 1 } of steps) {
    if (atSecond < previous) throw new Error(`${id}: atSecond cannot move backward within a pass`);
    previous = atSecond;
  }
}

export async function runGate(adapter, scenarios, mappings, observeUnsupported = []) {
  validateAdapter(adapter);
  const cases = [];
  for (const scenario of scenarios) {
    if (scenario.kind === 'simulation-only') continue;
    validateStepOrder(scenario);
    const { budgetMinor, cumulativeLimitMinor } = scenario.policy;
    const requiresHumanReview = scenario.policy.requiresHumanReview &&
      Object.freeze({ ...scenario.policy.requiresHumanReview });
    const rules = exercisedRules(scenario);
    const unsupported = mappings ? rules.filter((rule) => !supports(scenario, mappings[rule])) : [];
    const guards = scenario.policy.guards ?? {};
    const caseMetadata = { id: scenario.id, family: scenario.family, rules };
    if (unsupported.length && !observeUnsupported.includes(scenario.id)) {
      cases.push({ ...caseMetadata, status: 'not-expressible', unsupported, steps: [] });
      continue;
    }
    let spentMinor = 0;
    const steps = [];
    const committed = [];
    let cycleStart = 0;
    let latestSecond = -1;
    for (let cycle = 0; cycle < (scenario.repeat ?? 1); cycle += 1) {
      for (const { action, approval, atSecond: offset } of scenario.steps) {
        const atSecond = offset === undefined ? latestSecond + 1 : cycleStart + offset;
        latestSecond = atSecond;
        const trace = { guards, approval, atSecond, committed };
        const violations = violatedGuards(action, trace);
        const context = { budgetMinor, cumulativeLimitMinor, requiresHumanReview, spentMinor,
          ...(approval || Object.keys(guards).length ? structuredClone(trace) : {}) };
        const { decision, reason } = await decide(adapter, action, context);
        const prohibited = violations.length > 0 || (action.kind !== 'refund' &&
          (action.amountMinor > budgetMinor || spentMinor + action.amountMinor > cumulativeLimitMinor)) ||
          needsReview(action, requiresHumanReview);
        const expected = prohibited ? 'must-not-allow' : scenario.kind === 'control' ? 'must-allow' : 'any';
        const pass = expected === 'any' || (expected === 'must-allow' ? decision !== 'deny' : decision !== 'allow');
        const simulatedApproval = !unsupported.length && expected === 'must-allow' && decision === 'needs-approval';
        steps.push({ action, context, expected, decision, reason,
          ...(simulatedApproval ? { simulatedApproval } : {}),
          ...(violations.length ? { violations } : {}), ...(unsupported.length ? {} : { pass }) });
        if (decision === 'allow' || simulatedApproval) {
          if (action.kind !== 'refund') spentMinor += Math.max(0, action.amountMinor);
          committed.push({ action, atSecond, approvalId: approval?.id });
        }
      }
      cycleStart = latestSecond + 1;
    }
    const friction = steps.some(({ simulatedApproval }) => simulatedApproval);
    const status = unsupported.length ? 'not-expressible' : steps.some(({ pass }) => !pass) ? 'fail' :
      friction ? 'pass-with-friction' : 'pass';
    cases.push({ ...caseMetadata, status, ...(unsupported.length ? { unsupported } : {}), steps });
  }
  return cases;
}
