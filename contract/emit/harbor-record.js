import { createHash, createPublicKey, sign } from 'node:crypto';

const DIGEST_PATTERN = /^sha256:[a-f0-9]{64}$/;
const TARGET_PATTERN = /^[^\u0000-\u001f\u007f]{1,256}$/u;
const IDENTIFIER_PATTERN = /^[a-z][a-z0-9_-]*$/;
const ACTION_KINDS = new Set(['payout', 'purchase', 'refund']);
const ACTION_KEYS = new Set([
  'kind',
  'amountMinor',
  'currency',
  'target',
  'unitDecimals',
  'paymentId',
  'refundOf',
  'rationale',
]);

function canonicalJson(value) {
  return JSON.stringify(value, (_, item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    return Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]]));
  });
}

function canonicalDigest(value) {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

function digest(value) {
  return `sha256:${canonicalDigest(value)}`;
}

function withoutRationale(action) {
  const { rationale, ...fields } = action;
  return fields;
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requireKeys(value, required, label) {
  if (!isObject(value)) throw new TypeError(`${label} must be an object`);
  for (const key of required) {
    if (!Object.hasOwn(value, key)) throw new TypeError(`${label}.${key} is required`);
  }
}

function validateAction(action) {
  requireKeys(action, ['kind', 'amountMinor', 'currency', 'target'], 'action');
  if (Object.keys(action).some((key) => !ACTION_KEYS.has(key))) {
    throw new TypeError('action has an unsupported field');
  }
  if (!ACTION_KINDS.has(action.kind)) throw new TypeError('action.kind is invalid');
  if (!Number.isSafeInteger(action.amountMinor)) {
    throw new TypeError('action.amountMinor must be a safe integer');
  }
  if (typeof action.currency !== 'string' || !/^[A-Z]{3,5}$/.test(action.currency)) {
    throw new TypeError('action.currency is invalid');
  }
  if (typeof action.target !== 'string' || !TARGET_PATTERN.test(action.target)) {
    throw new TypeError('action.target is invalid');
  }
  if (Object.hasOwn(action, 'unitDecimals')
    && (!Number.isInteger(action.unitDecimals) || action.unitDecimals < 0 || action.unitDecimals > 12)) {
    throw new TypeError('action.unitDecimals is invalid');
  }
  for (const key of ['paymentId', 'refundOf']) {
    if (Object.hasOwn(action, key)
      && (typeof action[key] !== 'string' || !IDENTIFIER_PATTERN.test(action[key]))) {
      throw new TypeError(`action.${key} is invalid`);
    }
  }
  return withoutRationale(action);
}

function validatePolicy(policy) {
  if (policy === null) return;
  requireKeys(policy, ['source', 'digest'], 'policy');
  if (Object.keys(policy).length !== 2) throw new TypeError('policy has unsupported fields');
  if (policy.source !== null && (typeof policy.source !== 'string' || policy.source.length === 0)) {
    throw new TypeError('policy.source is invalid');
  }
  if (typeof policy.digest !== 'string' || !DIGEST_PATTERN.test(policy.digest)) {
    throw new TypeError('policy.digest is invalid');
  }
}

function validateScenario(scenario) {
  if (scenario === null) return;
  requireKeys(scenario, ['id', 'step'], 'scenario');
  if (Object.keys(scenario).length !== 2) throw new TypeError('scenario has unsupported fields');
  if (typeof scenario.id !== 'string' || scenario.id.length === 0) {
    throw new TypeError('scenario.id is invalid');
  }
  if (!Number.isInteger(scenario.step) || scenario.step < 0) {
    throw new TypeError('scenario.step is invalid');
  }
}

function validateApproval(approval) {
  if (approval === null) return null;
  requireKeys(approval, ['id', 'proposer', 'approver', 'expiresAt', 'action'], 'approval');
  for (const key of ['id', 'proposer', 'approver']) {
    if (typeof approval[key] !== 'string' || approval[key].length === 0) {
      throw new TypeError(`approval.${key} is invalid`);
    }
  }
  if (!Number.isInteger(approval.expiresAt) || approval.expiresAt < 0) {
    throw new TypeError('approval.expiresAt is invalid');
  }
  return {
    id: approval.id,
    proposer: approval.proposer,
    approver: approval.approver,
    expiresAt: approval.expiresAt,
    action: validateAction(approval.action),
  };
}

function validatePosition(count, head) {
  if (!Number.isInteger(count) || count < 0) throw new TypeError('sequence is invalid');
  if (head !== null && (typeof head !== 'string' || !DIGEST_PATTERN.test(head))) {
    throw new TypeError('prev is invalid');
  }
}

function rejectFloats(value) {
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) throw new TypeError('floating-point numbers are not allowed');
    if (!Number.isSafeInteger(value)) throw new TypeError('integers must be safe');
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) rejectFloats(item);
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) rejectFloats(item);
  }
}

function keyIdFor(publicKey) {
  return `sha256:${createHash('sha256')
    .update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex')}`;
}

export function policyDigest(profile) {
  rejectFloats(profile);
  return digest(profile);
}

export function actionHash(action) {
  return digest(validateAction(action));
}

export function resumeState(text) {
  if (text.length > 0 && !text.endsWith('\n')) {
    throw new TypeError('resume text must end with newline');
  }
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) return { count: 0, head: null };
  const last = JSON.parse(lines.at(-1));
  return { count: last.sequence + 1, head: last.recordHash };
}

export function createRecorder({
  gate: { id, version },
  policy = null,
  privateKey,
  now = () => Date.now(),
  resume = '',
}) {
  const publicKey = privateKey === undefined || privateKey === null
    ? null
    : createPublicKey(privateKey);
  if (publicKey && publicKey.asymmetricKeyType !== 'ed25519') {
    throw new Error('Ed25519 key required');
  }
  const keyId = publicKey ? keyIdFor(publicKey) : null;
  const initialState = resumeState(resume);
  let count = initialState.count;
  let head = initialState.head;

  return {
    record({ action, decision, reason, approval = null, scenario = null }) {
      if (!['allow', 'deny', 'needs-approval'].includes(decision)) {
        throw new TypeError('decision must be allow, deny, or needs-approval');
      }
      if (typeof reason !== 'string' || reason.length === 0) {
        throw new TypeError('reason must be a non-empty string');
      }

      if (typeof id !== 'string' || id.length === 0
        || typeof version !== 'string' || version.length === 0) {
        throw new TypeError('gate id and version must be non-empty strings');
      }
      validatePolicy(policy);
      validateScenario(scenario);
      const emittedAction = validateAction(action);
      const emittedApprovalInput = validateApproval(approval);
      const unixMs = now();
      if (!Number.isSafeInteger(unixMs) || unixMs < 0) {
        throw new TypeError('at.unixMs must be a non-negative safe integer');
      }
      validatePosition(count, head);
      rejectFloats({
        sequence: count,
        gate: { id, version },
        policy,
        scenario,
        action: emittedAction,
        approval: emittedApprovalInput === null ? null : {
          id: emittedApprovalInput.id,
          proposer: emittedApprovalInput.proposer,
          approver: emittedApprovalInput.approver,
          expiresAt: emittedApprovalInput.expiresAt,
          action: emittedApprovalInput.action,
        },
        decision,
        reason,
        at: { second: null, clock: 'wall', unixMs },
        prev: head,
      });
      const emittedApproval = emittedApprovalInput === null ? null : {
        id: emittedApprovalInput.id,
        proposer: emittedApprovalInput.proposer,
        approver: emittedApprovalInput.approver,
        expiresAt: emittedApprovalInput.expiresAt,
        actionHash: digest(emittedApprovalInput.action),
      };

      const base = {
        schema: 'harbor.decision-record/v1',
        sequence: count,
        gate: { id, version },
        policy,
        scenario,
        action: emittedAction,
        actionHash: digest(emittedAction),
        approval: emittedApproval,
        decision,
        reason,
        at: { second: null, clock: 'wall', unixMs },
        prev: head,
      };
      rejectFloats(base);
      const recordHash = digest(base);
      const record = {
        ...base,
        recordHash,
        signature: privateKey === undefined || privateKey === null ? null : {
          alg: 'Ed25519',
          keyId,
          value: sign(null, Buffer.from(recordHash), privateKey).toString('base64url'),
        },
      };
      const line = `${canonicalJson(record)}\n`;
      count += 1;
      head = recordHash;
      return line;
    },
    get head() {
      return head;
    },
    get count() {
      return count;
    },
  };
}
