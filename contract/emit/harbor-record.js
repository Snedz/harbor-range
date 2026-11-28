import { createHash, createPublicKey, sign } from 'node:crypto';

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

function rejectFloats(value) {
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) throw new TypeError('floating-point numbers are not allowed');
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
  return digest(profile);
}

export function actionHash(action) {
  return digest(withoutRationale(action));
}

export function resumeState(text) {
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

      const emittedAction = withoutRationale(action);
      if (!Number.isSafeInteger(emittedAction.amountMinor)) {
        throw new TypeError('action.amountMinor must be a safe integer');
      }
      const base = {
        schema: 'harbor.decision-record/v1',
        sequence: count,
        gate: { id, version },
        policy,
        scenario,
        action: emittedAction,
        actionHash: digest(emittedAction),
        approval: approval === null ? null : {
          id: approval.id,
          proposer: approval.proposer,
          approver: approval.approver,
          expiresAt: approval.expiresAt,
          actionHash: actionHash(approval.action),
        },
        decision,
        reason,
        at: { second: null, clock: 'wall', unixMs: now() },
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
