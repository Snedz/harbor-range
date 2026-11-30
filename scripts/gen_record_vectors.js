#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { verifyRecords } from '../src/benchmark/decision-record.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vectorsRoot = path.join(root, 'contract/vectors/decision-record/v1');
const emitter = path.join(root, 'contract/emit/conformance-emitter.js');
const outputIndex = process.argv.indexOf('--output-dir');
const outputRoot = outputIndex === -1
  ? vectorsRoot
  : path.resolve(process.argv[outputIndex + 1]);
const cases = JSON.parse(readFileSync(path.join(vectorsRoot, 'emit/cases.json'), 'utf8'));

mkdirSync(path.join(outputRoot, 'emit'), { recursive: true });
mkdirSync(path.join(outputRoot, 'verify'), { recursive: true });

const emitted = new Map();
for (const vector of cases) {
  const result = spawnSync(process.execPath, [emitter], {
    input: JSON.stringify(vector.input),
    timeout: 10_000,
  });
  if (result.error || result.status !== 0) {
    throw result.error ?? new Error(`${vector.id} reference emitter exited ${result.status}`);
  }
  emitted.set(vector.id, result.stdout);
  writeFileSync(path.join(outputRoot, 'emit', vector.expected), result.stdout);
}

const publicKeyPath = path.join(vectorsRoot, 'test-key.pub.pem');
const publicKey = readFileSync(publicKeyPath);
const stableErrorSubstrings = [
  'invalid JSON',
  'actionHash does not match action',
  'recordHash does not match record',
  'sequence must be 0',
  'sequence must be 1',
  'final recordHash does not match expected head',
  'signature does not verify',
  'signature is required when a public key is provided',
  'prev does not chain',
];
const readRecords = (id) => emitted.get(id).toString('utf8')
  .trimEnd()
  .split('\n')
  .map((line) => JSON.parse(line));
const basicUnsigned = readRecords('record-unsigned-basic');
const basicSigned = readRecords('record-signed-basic');
const verifyVectors = [];

function addVerifyVector(id, text, { key = null, head = null } = {}) {
  const verification = verifyRecords(text, {
    ...(key ? { publicKey: key } : {}),
    ...(head ? { head } : {}),
  });
  const firstError = verification.errors[0]?.message ?? null;
  const file = `${id}.jsonl`;
  writeFileSync(path.join(outputRoot, 'verify', file), text);
  verifyVectors.push({
    id,
    file,
    publicKey: key ? 'test-key.pub.pem' : null,
    head,
    ok: verification.ok,
    error: firstError === null
      ? null
      : stableErrorSubstrings.find((message) => firstError.includes(message)) ?? firstError,
  });
}

const unsignedText = (records) => `${records.map((record) => JSON.stringify(record)).join('\n')}\n`;
const signedText = unsignedText(basicSigned);
addVerifyVector('valid-unsigned', unsignedText(basicUnsigned));
addVerifyVector('valid-signed', signedText, { key: publicKey });
addVerifyVector('valid-head', unsignedText(basicUnsigned), {
  head: basicUnsigned.at(-1).recordHash,
});

const changedAmount = structuredClone(basicUnsigned);
changedAmount[0].action.amountMinor += 1;
addVerifyVector('tampered-amount', unsignedText(changedAmount));

const changedDecision = structuredClone(basicUnsigned);
changedDecision[0].decision = 'deny';
addVerifyVector('tampered-decision', unsignedText(changedDecision));

addVerifyVector('reordered', unsignedText([
  basicUnsigned[1], basicUnsigned[0], basicUnsigned[2],
]));
addVerifyVector('deleted-middle', unsignedText([
  basicUnsigned[0], basicUnsigned[2],
]));
addVerifyVector('truncated-head', unsignedText(basicUnsigned.slice(0, 2)), {
  head: basicUnsigned.at(-1).recordHash,
});

const badSignature = structuredClone(basicSigned);
const signature = badSignature[0].signature.value;
badSignature[0].signature.value = `${signature[0] === 'A' ? 'B' : 'A'}${signature.slice(1)}`;
addVerifyVector('bad-signature', unsignedText(badSignature), { key: publicKey });
addVerifyVector('unsigned-with-pubkey', unsignedText(basicUnsigned), { key: publicKey });

const badPrevious = structuredClone(basicUnsigned);
badPrevious[1].prev = `sha256:${'0'.repeat(64)}`;
addVerifyVector('bad-prev', unsignedText(badPrevious));
addVerifyVector('bad-json', '{"not-json":}\n');

writeFileSync(
  path.join(outputRoot, 'verify/cases.json'),
  `${JSON.stringify(verifyVectors, null, 2)}\n`,
);
