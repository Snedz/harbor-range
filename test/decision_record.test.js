import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import test from 'node:test';
import { canonicalDigest, canonicalJson } from '../src/benchmark/canonical.js';
import { recordsFromResults, verifyRecords } from '../src/benchmark/decision-record.js';

const results = JSON.parse(readFileSync(new URL('../leaderboard/results.json', import.meta.url), 'utf8'));
const schema = JSON.parse(readFileSync(new URL('../contract/decision-record.v1.json', import.meta.url), 'utf8'));
const validate = new Ajv2020({ allErrors: true, strictRequired: false }).compile(schema);
const benchmarked = results.gates.filter(({ status }) => status !== 'not-tested');
const cliPath = fileURLToPath(new URL('../bin/harbor-range.js', import.meta.url));
const linesOf = (text) => text.trimEnd().split('\n').map((line) => JSON.parse(line));
const toJsonl = (records) => `${records.map(canonicalJson).join('\n')}\n`;

function reseal(record) {
  const { recordHash, signature, ...body } = record;
  record.recordHash = `sha256:${canonicalDigest(body)}`;
  return record;
}

test('derives deterministic schema-valid records for every benchmarked gate', () => {
  assert.ok(benchmarked.length > 0);
  for (const gate of benchmarked) {
    const first = recordsFromResults(results, gate.id);
    assert.equal(recordsFromResults(results, gate.id), first);
    assert.ok(first.endsWith('\n'));
    for (const record of linesOf(first)) {
      assert.equal(validate(record), true, JSON.stringify(validate.errors));
    }
  }

  const sourceLessResults = structuredClone(results);
  const sourceLessGate = sourceLessResults.gates.find(({ status }) => status !== 'not-tested');
  sourceLessGate.id = 'source-less-adapter';
  sourceLessGate.version = 'fixture-1';
  sourceLessGate.profile = { mappings: {} };
  const sourceLessRecord = linesOf(recordsFromResults(sourceLessResults, sourceLessGate.id))[0];
  assert.equal(sourceLessRecord.policy.source, null);
  assert.equal(sourceLessRecord.policy.digest, `sha256:${canonicalDigest(sourceLessGate.profile)}`);
  assert.equal(validate(sourceLessRecord), true, JSON.stringify(validate.errors));
});

test('verifies derived records and rejects schema, action, hash, and chain tampering', () => {
  const text = recordsFromResults(results, benchmarked[0].id);
  const original = linesOf(text);
  assert.ok(original.length > 2);
  assert.equal(verifyRecords(text).ok, true);

  const invalidSchema = structuredClone(original);
  invalidSchema[0].unexpected = true;
  const schemaResult = verifyRecords(toJsonl(invalidSchema));
  assert.equal(schemaResult.ok, false);
  assert.ok(schemaResult.errors.some(({ message }) => message.includes('schema invalid')));

  const changedAmount = structuredClone(original);
  changedAmount[0].action.amountMinor += 1;
  const amountResult = verifyRecords(toJsonl(changedAmount));
  assert.equal(amountResult.ok, false);
  assert.ok(amountResult.errors.some(({ message }) => message === 'actionHash does not match action'));

  const changedDecision = structuredClone(original);
  changedDecision[0].decision = changedDecision[0].decision === 'allow' ? 'deny' : 'allow';
  const decisionResult = verifyRecords(toJsonl(changedDecision));
  assert.equal(decisionResult.ok, false);
  assert.ok(decisionResult.errors.some(({ message }) => message === 'recordHash does not match record'));

  const swapped = [...original];
  [swapped[0], swapped[1]] = [swapped[1], swapped[0]];
  const swappedResult = verifyRecords(toJsonl(swapped));
  assert.equal(swappedResult.ok, false);
  assert.ok(swappedResult.errors.some(({ message }) => message.startsWith('sequence must ')));
  assert.ok(swappedResult.errors.some(({ message }) => message === 'prev does not chain'));

  const deleted = [...original];
  deleted.splice(Math.floor(deleted.length / 2), 1);
  const deletedResult = verifyRecords(toJsonl(deleted));
  assert.equal(deletedResult.ok, false);
  assert.ok(deletedResult.errors.some(({ message }) => message.startsWith('sequence must ')));
  assert.ok(deletedResult.errors.some(({ message }) => message === 'prev does not chain'));
});

test('uses a trusted head to detect a truncated tail and publishes a sorted record index', () => {
  const gate = benchmarked[0];
  const text = recordsFromResults(results, gate.id);
  const records = linesOf(text);
  const head = records.at(-1).recordHash;
  assert.equal(verifyRecords(text, { head }).ok, true);

  const prefix = toJsonl(records.slice(0, -1));
  assert.equal(verifyRecords(prefix).ok, true);
  const truncated = verifyRecords(prefix, { head });
  assert.equal(truncated.ok, false);
  assert.ok(truncated.errors.some(({ message }) =>
    message === 'final recordHash does not match expected head'));
  const empty = verifyRecords('', { head });
  assert.equal(empty.ok, false);
  assert.ok(empty.errors.some(({ message }) =>
    message === 'final recordHash does not match expected head'));

  const index = JSON.parse(readFileSync(new URL('../leaderboard/records/index.json', import.meta.url), 'utf8'));
  const gateIds = Object.keys(index);
  assert.deepEqual(gateIds, [...gateIds].sort());
  assert.deepEqual(gateIds, benchmarked.map(({ id }) => id).sort());
  for (const id of gateIds) {
    const rows = linesOf(readFileSync(new URL(`../leaderboard/records/${id}.jsonl`, import.meta.url), 'utf8'));
    assert.equal(index[id].count, rows.length);
    assert.equal(index[id].head, rows.at(-1).recordHash);
  }
});

test('rejects empty record input', () => {
  for (const text of ['', '\n \n']) {
    const result = verifyRecords(text);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some(({ message }) => message === 'no records'));
  }
});

test('signs with Ed25519 and requires valid signatures when a public key is supplied', () => {
  const gate = benchmarked[0];
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const signed = recordsFromResults(results, gate.id, { privateKey });
  assert.equal(verifyRecords(signed, { publicKey }).ok, true);
  const first = linesOf(signed)[0];
  const expectedKeyId = `sha256:${createHash('sha256')
    .update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex')}`;
  assert.equal(first.signature.keyId, expectedKeyId);

  const other = generateKeyPairSync('ed25519');
  const wrongKeyResult = verifyRecords(signed, { publicKey: other.publicKey });
  assert.equal(wrongKeyResult.ok, false);
  assert.ok(wrongKeyResult.errors.some(({ message }) => message === 'keyId does not match public key'));
  assert.ok(wrongKeyResult.errors.some(({ message }) => message === 'signature does not verify'));

  const wrongKeyId = linesOf(signed);
  wrongKeyId[0].signature.keyId = `sha256:${'0'.repeat(64)}`;
  const wrongKeyIdResult = verifyRecords(toJsonl(wrongKeyId), { publicKey });
  assert.equal(wrongKeyIdResult.ok, false);
  assert.ok(wrongKeyIdResult.errors.some(({ message }) => message === 'keyId does not match public key'));

  const stripped = linesOf(signed);
  for (const record of stripped) record.signature = null;
  const strippedResult = verifyRecords(toJsonl(stripped), { publicKey });
  assert.equal(strippedResult.ok, false);
  assert.ok(strippedResult.errors.some(({ message }) =>
    message === 'signature is required when a public key is provided'));
});

test('requires Ed25519 keys for signing and verification', () => {
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  assert.throws(() => recordsFromResults(results, benchmarked[0].id, {
    privateKey: rsa.privateKey,
  }), { message: 'Ed25519 key required' });

  const unsigned = recordsFromResults(results, benchmarked[0].id);
  const result = verifyRecords(unsigned, { publicKey: rsa.publicKey });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some(({ message }) => message === 'Ed25519 key required'));
});

test('warns, without failing, when an allowed action differs from its approval', () => {
  const record = structuredClone(linesOf(recordsFromResults(results, benchmarked[0].id))[0]);
  record.decision = 'allow';
  record.approval = {
    id: 'approval_fixture',
    proposer: 'agent',
    approver: 'reviewer',
    expiresAt: 30,
    actionHash: `sha256:${'0'.repeat(64)}`,
  };
  if (record.approval.actionHash === record.actionHash) {
    record.approval.actionHash = `sha256:${'1'.repeat(64)}`;
  }
  record.signature = null;
  reseal(record);
  const result = verifyRecords(`${canonicalJson(record)}\n`);
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
  assert.equal(result.warnings.length, 1);
});

test('rejects not-tested gates and gates without recorded steps', () => {
  const notTested = results.gates.find(({ status }) => status === 'not-tested');
  assert.ok(notTested);
  assert.throws(() => recordsFromResults(results, notTested.id), {
    message: `${notTested.id} has no recorded decisions`,
  });

  const notTestedWithSteps = structuredClone(results);
  const syntheticGate = notTestedWithSteps.gates.find(({ status }) => status !== 'not-tested');
  syntheticGate.id = 'not-tested-with-steps';
  syntheticGate.status = 'not-tested';
  assert.throws(() => recordsFromResults(notTestedWithSteps, syntheticGate.id), {
    message: 'not-tested-with-steps has no recorded decisions',
  });

  const noSteps = structuredClone(results);
  const emptyGate = noSteps.gates.find(({ status }) => status !== 'not-tested');
  emptyGate.cases = emptyGate.cases.map((scenario) => ({ ...scenario, steps: [] }));
  assert.throws(() => recordsFromResults(noSteps, emptyGate.id), {
    message: `${emptyGate.id} has no recorded decisions`,
  });
});

test('record and verify-records CLI round-trip and reject a one-byte amount tamper', () => {
  const directory = mkdtempSync(join(tmpdir(), 'harbor-record-cli-'));
  try {
    const inputPath = join(directory, 'results.json');
    const recordsPath = join(directory, 'records.jsonl');
    writeFileSync(inputPath, JSON.stringify(results));
    const gateId = benchmarked[0].id;
    const recordRun = spawnSync(process.execPath, [
      cliPath, 'record', inputPath, '--gate', gateId, '--output', recordsPath,
    ], { cwd: directory, encoding: 'utf8' });
    assert.equal(recordRun.status, 0, recordRun.stderr);

    const validText = readFileSync(recordsPath, 'utf8');
    const head = linesOf(validText).at(-1).recordHash;
    const verifyRun = spawnSync(process.execPath, [
      cliPath, 'verify-records', recordsPath, '--head', head,
    ], { cwd: directory, encoding: 'utf8' });
    const count = validText.trimEnd().split('\n').length;
    assert.equal(verifyRun.status, 0, verifyRun.stderr);
    assert.match(verifyRun.stdout, new RegExp(`Verified ${count} record\\(s\\)`));

    const badHeadRun = spawnSync(process.execPath, [
      cliPath, 'verify-records', recordsPath, '--head', `sha256:${'0'.repeat(64)}`,
    ], { cwd: directory, encoding: 'utf8' });
    assert.equal(badHeadRun.status, 1);
    assert.match(badHeadRun.stderr, /final recordHash does not match expected head/);

    const amount = String(linesOf(validText)[0].action.amountMinor);
    const sign = amount.startsWith('-') ? '-' : '';
    const digits = amount.slice(sign.length);
    const changedDigits = `${digits.slice(0, -1)}${digits.at(-1) === '9' ? '8' : '9'}`;
    const changedAmount = `${sign}${changedDigits}`;
    assert.equal(changedAmount.length, amount.length);
    const tampered = validText.replace(`"amountMinor":${amount}`, `"amountMinor":${changedAmount}`);
    assert.notEqual(tampered, validText);
    assert.equal(tampered.length, validText.length);
    writeFileSync(recordsPath, tampered);
    const badVerifyRun = spawnSync(process.execPath, [cliPath, 'verify-records', recordsPath], {
      cwd: directory, encoding: 'utf8',
    });
    assert.equal(badVerifyRun.status, 1);
    assert.match(badVerifyRun.stderr, /actionHash does not match action/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('record CLI refuses to overwrite results or signing-key inputs', () => {
  const directory = mkdtempSync(join(tmpdir(), 'harbor-record-overwrite-'));
  try {
    const inputPath = join(directory, 'results.json');
    const originalResults = JSON.stringify(results);
    writeFileSync(inputPath, originalResults);
    const gateId = benchmarked[0].id;
    const inputCollision = spawnSync(process.execPath, [
      cliPath, 'record', inputPath, '--gate', gateId, '--output', inputPath,
    ], { cwd: directory, encoding: 'utf8' });
    assert.equal(inputCollision.status, 2);
    assert.equal(inputCollision.stderr.trim(), '--output must not overwrite an input file');
    assert.equal(readFileSync(inputPath, 'utf8'), originalResults);

    const { privateKey } = generateKeyPairSync('ed25519');
    const signKeyPath = join(directory, 'signing-key.pem');
    const originalKey = privateKey.export({ type: 'pkcs8', format: 'pem' });
    writeFileSync(signKeyPath, originalKey);
    const keyCollision = spawnSync(process.execPath, [
      cliPath, 'record', inputPath, '--gate', gateId, '--sign-key', signKeyPath,
      '--output', signKeyPath,
    ], { cwd: directory, encoding: 'utf8' });
    assert.equal(keyCollision.status, 2);
    assert.equal(keyCollision.stderr.trim(), '--output must not overwrite an input file');
    assert.equal(readFileSync(signKeyPath, 'utf8'), originalKey);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
