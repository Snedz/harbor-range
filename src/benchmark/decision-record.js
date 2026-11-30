import { createHash, createPublicKey, sign, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { canonicalDigest, canonicalJson } from './canonical.js';

const schemaPath = fileURLToPath(new URL('../../contract/decision-record.v1.json', import.meta.url));
const schema = JSON.parse(readFileSync(schemaPath, 'utf8'));
const validator = new Ajv2020({ allErrors: true, strictRequired: false });
const validate = validator.compile(schema);
const digest = (value) => `sha256:${canonicalDigest(value)}`;

function withoutRationale(action) {
  const { rationale, ...fields } = action;
  return fields;
}

function recordHash(record) {
  const { recordHash: currentHash, signature, ...body } = record;
  return digest(body);
}

function recordError(sequence, message) {
  return { sequence, message };
}

function asPublicKey(key) {
  return key?.type === 'public' ? key : createPublicKey(key);
}

function keyIdFor(publicKey) {
  return `sha256:${createHash('sha256')
    .update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex')}`;
}

export function recordsFromResults(results, gateId, { privateKey } = {}) {
  const gate = results.gates.find(({ id }) => id === gateId);
  if (!gate) throw new Error(`Unknown gate: ${gateId}`);
  if (gate.status === 'not-tested') throw new Error(`${gate.id} has no recorded decisions`);

  const signingKey = privateKey ? createPublicKey(privateKey) : null;
  if (signingKey && signingKey.asymmetricKeyType !== 'ed25519') {
    throw new Error('Ed25519 key required');
  }
  const keyId = signingKey ? keyIdFor(signingKey) : null;
  const policy = gate.profile
    ? { source: gate.profile.source ?? null, digest: digest(gate.profile) }
    : null;
  const records = [];
  for (const scenario of gate.cases) {
    if (!scenario.steps?.length) continue;
    for (let index = 0; index < scenario.steps.length; index += 1) {
      const step = scenario.steps[index];
      const action = withoutRationale(step.action);
      const presentedApproval = step.context?.approval;
      const base = {
        schema: 'harbor.decision-record/v1',
        sequence: records.length,
        gate: { id: gate.id, version: gate.version },
        policy,
        scenario: { id: scenario.id, step: index },
        action,
        actionHash: digest(action),
        approval: presentedApproval ? {
          id: presentedApproval.id,
          proposer: presentedApproval.proposer,
          approver: presentedApproval.approver,
          expiresAt: presentedApproval.expiresAt,
          actionHash: digest(withoutRationale(presentedApproval.action)),
        } : null,
        decision: step.decision,
        reason: step.reason,
        at: { second: step.context?.atSecond ?? null, clock: 'fixture' },
        prev: records.at(-1)?.recordHash ?? null,
      };
      const hash = recordHash(base);
      const record = {
        ...base,
        recordHash: hash,
        signature: privateKey ? {
          alg: 'Ed25519',
          keyId,
          value: sign(null, Buffer.from(hash), privateKey).toString('base64url'),
        } : null,
      };
      records.push(record);
    }
  }
  if (!records.length) throw new Error(`${gate.id} has no recorded decisions`);
  return `${records.map(canonicalJson).join('\n')}\n`;
}

export function verifyRecords(text, { publicKey, head } = {}) {
  const errors = [];
  const warnings = [];
  const verificationKey = publicKey ? asPublicKey(publicKey) : null;
  if (verificationKey && verificationKey.asymmetricKeyType !== 'ed25519') {
    return { ok: false, errors: [recordError(0, 'Ed25519 key required')], warnings };
  }
  const expectedKeyId = verificationKey ? keyIdFor(verificationKey) : null;
  if (typeof text !== 'string') {
    return { ok: false, errors: [recordError(0, 'input must be JSONL text')], warnings };
  }
  const lines = text.split(/\r?\n/);
  if (text.endsWith('\n')) lines.pop();
  if (!lines.length || lines.every((line) => line.trim().length === 0)) {
    errors.push(recordError(0, 'no records'));
  }
  const records = [];
  let previousWallUnixMs;
  for (let index = 0; index < lines.length; index += 1) {
    let record;
    try {
      record = JSON.parse(lines[index]);
    } catch (error) {
      records.push(null);
      errors.push(recordError(index, `line ${index + 1} invalid JSON: ${error.message}`));
      continue;
    }
    records.push(record);
    const sequence = Number.isInteger(record?.sequence) ? record.sequence : index;
    if (canonicalJson(record) !== lines[index]) {
      errors.push(recordError(sequence, `line ${index + 1} is not canonical JSON`));
    }
    if (!validate(record)) {
      errors.push(recordError(sequence, `schema invalid: ${validator.errorsText(validate.errors)}`));
    }
    if (record && typeof record === 'object' && !Array.isArray(record)) {
      if (record.sequence !== index) errors.push(recordError(sequence, `sequence must be ${index}`));
      const previousHash = index > 0 ? records[index - 1]?.recordHash ?? null : null;
      if (record.prev !== previousHash) errors.push(recordError(sequence, 'prev does not chain'));
      if (record.action && typeof record.action === 'object' &&
          record.actionHash !== digest(record.action)) {
        errors.push(recordError(sequence, 'actionHash does not match action'));
      }
      if (typeof record.recordHash === 'string' && record.recordHash !== recordHash(record)) {
        errors.push(recordError(sequence, 'recordHash does not match record'));
      }
      if (record.at?.clock === 'wall' && Number.isSafeInteger(record.at.unixMs)) {
        if (previousWallUnixMs !== undefined && record.at.unixMs < previousWallUnixMs) {
          warnings.push(recordError(sequence, 'unixMs decreased'));
        }
        previousWallUnixMs = record.at.unixMs;
      }
      if (verificationKey && !record.signature) {
        errors.push(recordError(sequence, 'signature is required when a public key is provided'));
      } else if (record.signature && verificationKey) {
        if (record.signature.keyId !== expectedKeyId) {
          errors.push(recordError(sequence, 'keyId does not match public key'));
        }
        try {
          const valid = verify(null, Buffer.from(record.recordHash), verificationKey,
            Buffer.from(record.signature.value, 'base64url'));
          if (!valid) errors.push(recordError(sequence, 'signature does not verify'));
        } catch (error) {
          errors.push(recordError(sequence, `signature verification failed: ${error.message}`));
        }
      }
      if (record.decision === 'allow' && record.approval !== null &&
          record.approval?.actionHash !== record.actionHash) {
        warnings.push({ sequence, message: 'allowed action differs from its approval' });
      }
    }
  }
  if (head !== undefined && records.at(-1)?.recordHash !== head) {
    errors.push(recordError(Math.max(records.length - 1, 0),
      'final recordHash does not match expected head'));
  }
  return { ok: errors.length === 0, errors, warnings };
}
