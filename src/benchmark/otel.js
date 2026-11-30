import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { verifyRecords } from './decision-record.js';

const packageJson = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf8'),
);
const stringAttribute = (key, value) => ({ key, value: { stringValue: value } });
const intAttribute = (key, value) => ({ key, value: { intValue: String(value) } });
const boolAttribute = (key, value) => ({ key, value: { boolValue: value } });
const spanIdFor = (record) => record.recordHash.slice('sha256:'.length, 'sha256:'.length + 16);
const MAX_UINT64 = (1n << 64n) - 1n;

function attributesFor(record, signatureVerified) {
  const attributes = [
    stringAttribute('gen_ai.operation.name', 'execute_tool'),
    stringAttribute('gen_ai.tool.name', record.action.kind),
    stringAttribute('harbor.schema', record.schema),
    intAttribute('harbor.sequence', record.sequence),
    stringAttribute('harbor.gate.id', record.gate.id),
    stringAttribute('harbor.gate.version', record.gate.version),
    ...(record.scenario === null ? [] : [
      stringAttribute('harbor.scenario.id', record.scenario.id),
      intAttribute('harbor.scenario.step', record.scenario.step),
    ]),
    stringAttribute('harbor.decision', record.decision),
    stringAttribute('harbor.reason', record.reason),
    stringAttribute('harbor.action_hash', record.actionHash),
    stringAttribute('harbor.record_hash', record.recordHash),
  ];
  if (record.policy) {
    attributes.push(stringAttribute('harbor.policy.digest', record.policy.digest));
    if (record.policy.source !== null) {
      attributes.push(stringAttribute('harbor.policy.source', record.policy.source));
    }
  }
  if (record.prev !== null) attributes.push(stringAttribute('harbor.prev', record.prev));
  if (record.approval !== null) {
    attributes.push(stringAttribute('harbor.approval.action_hash', record.approval.actionHash));
  }
  if (record.signature !== null) {
    attributes.push(stringAttribute('harbor.signature.key_id', record.signature.keyId));
    attributes.push(boolAttribute('harbor.signature.verified', signatureVerified));
  }
  if (record.at.second !== null) attributes.push(intAttribute('harbor.at.second', record.at.second));
  if (record.at.unixMs !== undefined) attributes.push(intAttribute('harbor.at.unix_ms', record.at.unixMs));
  return attributes;
}

export function recordsToOtlp(text, options = {}) {
  const {
    publicKey,
    head,
    serviceName = 'harbor-range',
  } = options;
  const hasExplicitStartTime = options.startTimeUnixNano !== undefined;
  const startTimeUnixNano = hasExplicitStartTime ? options.startTimeUnixNano : '0';
  if (hasExplicitStartTime &&
      (typeof startTimeUnixNano !== 'string' || !/^\d+$/.test(startTimeUnixNano))) {
    throw new Error('startTimeUnixNano must be a decimal string');
  }
  const verification = verifyRecords(text, { publicKey, head });
  if (!verification.ok) {
    throw new Error(`records failed verification: ${verification.errors[0]?.message ?? 'unknown error'}`);
  }

  const records = text.split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line));
  const allWallClock = records.every((record) => record.at.clock === 'wall');
  const traceId = createHash('sha256')
    .update(`${records[0].gate.id}\n${records.at(-1).recordHash}`)
    .digest('hex')
    .slice(0, 32);
  const startTimeBase = BigInt(startTimeUnixNano);
  if (hasExplicitStartTime &&
      startTimeBase + BigInt(records.length - 1) * 1000n > MAX_UINT64) {
    throw new Error('startTimeUnixNano out of range');
  }
  const spans = records.map((record, index) => ({
    traceId,
    spanId: spanIdFor(record),
    ...(index > 0 ? { parentSpanId: spanIdFor(records[index - 1]) } : {}),
    name: `execute_tool ${record.action.kind}`,
    kind: 1,
    startTimeUnixNano: hasExplicitStartTime
      ? (startTimeBase + BigInt(index) * 1000n).toString()
      : allWallClock ? (BigInt(record.at.unixMs) * 1000000n).toString() : '0',
    endTimeUnixNano: hasExplicitStartTime
      ? (startTimeBase + BigInt(index) * 1000n).toString()
      : allWallClock ? (BigInt(record.at.unixMs) * 1000000n).toString() : '0',
    attributes: attributesFor(record, publicKey !== undefined && publicKey !== null),
    status: { code: 0 },
  }));

  return {
    resourceSpans: [{
      resource: {
        attributes: [stringAttribute('service.name', serviceName)],
      },
      scopeSpans: [{
        scope: { name: 'harbor-range', version: packageJson.version },
        spans,
      }],
    }],
  };
}
