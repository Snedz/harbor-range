import assert from 'node:assert/strict';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { verifyRecords } from '../src/benchmark/decision-record.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const vectorRoot = join(repoRoot, 'contract/vectors/decision-record/v1');
const conformanceActionPath = join(repoRoot, 'conformance/action.yml');
const emitCases = JSON.parse(readFileSync(join(vectorRoot, 'emit/cases.json'), 'utf8'));
const verifyCases = JSON.parse(readFileSync(join(vectorRoot, 'verify/cases.json'), 'utf8'));
const cliPath = join(repoRoot, 'bin/harbor-range.js');
const generatorPath = join(repoRoot, 'scripts/gen_record_vectors.js');
const jsEmitterPath = join(repoRoot, 'contract/emit/conformance-emitter.js');
const pythonEmitterPath = join(repoRoot, 'contract/emit/conformance_emitter.py');
const pythonHasCryptography = spawnSync('python3', ['-c', 'import cryptography'], {
  cwd: repoRoot,
}).status === 0;
const errorBadge = {
  schemaVersion: 1,
  label: 'Harbor records',
  message: 'error',
  color: 'red',
};

const runCli = (...args) => spawnSync(process.execPath, [cliPath, ...args], {
  cwd: repoRoot,
  encoding: 'utf8',
  timeout: 120_000,
});
const nodeEmitterCommand = `${JSON.stringify(process.execPath)} ${JSON.stringify(jsEmitterPath)}`;
const pythonEmitterCommand = `python3 ${JSON.stringify(pythonEmitterPath)}`;

function makeOneCaseVectors(directory, vector) {
  mkdirSync(join(directory, 'emit'), { recursive: true });
  writeFileSync(join(directory, 'emit/cases.json'), `${JSON.stringify([vector], null, 2)}\n`);
  copyFileSync(
    join(vectorRoot, 'emit', vector.expected),
    join(directory, 'emit', vector.expected),
  );
}

function checkVerifyVectors(directory = vectorRoot) {
  const vectors = JSON.parse(readFileSync(join(directory, 'verify/cases.json'), 'utf8'));
  for (const vector of vectors) {
    const verification = verifyRecords(
      readFileSync(join(directory, 'verify', vector.file), 'utf8'),
      {
        ...(vector.publicKey ? {
          publicKey: readFileSync(join(directory, vector.publicKey)),
        } : {}),
        ...(vector.head === null ? {} : { head: vector.head }),
      },
    );
    assert.equal(verification.ok, vector.ok, vector.id);
    if (vector.error === null) {
      assert.equal(verification.errors.length, 0, vector.id);
    } else {
      assert.ok(
        verification.errors[0]?.message.includes(vector.error),
        `${vector.id}: ${verification.errors[0]?.message}`,
      );
    }
  }
}

test('composite conformance action passes inputs through env variables', () => {
  const action = readFileSync(conformanceActionPath, 'utf8');
  for (const [name, input] of [
    ['HARBOR_EMITTER', 'emitter'],
    ['HARBOR_OUTPUT', 'output'],
    ['HARBOR_RECORDS', 'records'],
    ['HARBOR_PUBLIC_KEY', 'public-key'],
    ['HARBOR_HEAD', 'head'],
  ]) {
    assert.ok(
      action.includes(`${name}: \${{ inputs.${input} }}`),
      `missing env binding for ${input}`,
    );
  }

  let runCount = 0;
  let runBlockIndent = null;
  for (const line of action.split(/\r?\n/)) {
    const match = line.match(/^(\s*)-\s+run:\s*(.*)$/);
    if (match) {
      runCount += 1;
      assert.doesNotMatch(match[2], /\$\{\{\s*inputs\./);
      runBlockIndent = match[2].trim() === '|' ? match[1].length + 2 : null;
      continue;
    }
    if (runBlockIndent !== null && line.trim()) {
      const indent = line.match(/^\s*/)[0].length;
      if (indent <= runBlockIndent) {
        runBlockIndent = null;
      } else {
        assert.doesNotMatch(line, /\$\{\{\s*inputs\./);
      }
    }
  }
  assert.equal(runCount, 3);
});

test('record vector generator is deterministic and only writes expected fixtures', () => {
  const directory = mkdtempSync(join(tmpdir(), 'harbor-vector-generation-'));
  try {
    const result = spawnSync(process.execPath, [
      generatorPath,
      '--output-dir',
      directory,
    ], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 30_000,
    });
    assert.equal(result.status, 0, result.stderr);
    const generatedEmit = readdirSync(join(directory, 'emit')).sort();
    const committedEmit = readdirSync(join(vectorRoot, 'emit'))
      .filter((name) => name.endsWith('.out'))
      .sort();
    assert.deepEqual(generatedEmit, committedEmit);
    const generatedVerify = readdirSync(join(directory, 'verify')).sort();
    const committedVerify = readdirSync(join(vectorRoot, 'verify')).sort();
    assert.deepEqual(generatedVerify, committedVerify);
    for (const name of generatedEmit) {
      assert.deepEqual(
        readFileSync(join(directory, 'emit', name)),
        readFileSync(join(vectorRoot, 'emit', name)),
        name,
      );
    }
    for (const name of generatedVerify) {
      assert.deepEqual(
        readFileSync(join(directory, 'verify', name)),
        readFileSync(join(vectorRoot, 'verify', name)),
        name,
      );
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('JavaScript reference emitter passes all cases through the CLI', () => {
  const directory = mkdtempSync(join(tmpdir(), 'harbor-conformance-badge-'));
  try {
    const badgePath = join(directory, 'badge.json');
    const result = runCli(
      'conformance',
      '--emitter',
      nodeEmitterCommand,
      '--output',
      badgePath,
    );
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.equal(result.stdout.trim().split('\n').length, emitCases.length);
    assert.ok(result.stdout.trimEnd().split('\n').every((line) => line.startsWith('PASS ')));
    assert.deepEqual(JSON.parse(readFileSync(badgePath, 'utf8')), {
      schemaVersion: 1,
      label: 'Harbor records',
      message: `conformant ${emitCases.length}/${emitCases.length}`,
      color: 'brightgreen',
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

for (const vector of emitCases) {
  const skip = vector.id === 'record-signed-basic' && !pythonHasCryptography
    ? 'cryptography is unavailable; skipping only the Python signed vector'
    : false;
  test(`Python reference emitter passes ${vector.id} through the CLI`, { skip }, () => {
    const directory = mkdtempSync(join(tmpdir(), 'harbor-python-conformance-'));
    try {
      makeOneCaseVectors(directory, vector);
      const result = runCli(
        'conformance',
        '--emitter',
        pythonEmitterCommand,
        '--vectors',
        directory,
      );
      assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
      assert.equal(result.stdout.trim(), `PASS ${vector.id}`);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
}

test('every non-error emitted record verifies', () => {
  const publicKey = readFileSync(join(vectorRoot, 'test-key.pub.pem'));
  for (const vector of emitCases.filter(({ input }) => input.op === 'record')) {
    if (vector.id === 'record-resume') continue;
    const text = readFileSync(join(vectorRoot, 'emit', vector.expected), 'utf8');
    const records = text.split('\n').filter((line) => line && line !== 'ERROR');
    const verification = verifyRecords(`${records.join('\n')}\n`, {
      ...(vector.id === 'record-signed-basic' ? { publicKey } : {}),
    });
    assert.equal(verification.ok, true, `${vector.id}: ${JSON.stringify(verification.errors)}`);
  }
});

test('resumed output verifies when appended after the first two basic records', () => {
  const basic = readFileSync(join(vectorRoot, 'emit/record-unsigned-basic.out'), 'utf8')
    .split('\n');
  const resumed = readFileSync(join(vectorRoot, 'emit/record-resume.out'), 'utf8');
  const combined = `${basic.slice(0, 2).join('\n')}\n${resumed}`;
  assert.equal(verifyRecords(combined).ok, true);
});

test('verify vectors match every expected status and stable error substring', () => {
  checkVerifyVectors();
  assert.equal(verifyCases.length, 12);
});

test('conformance output cannot overwrite a vector file', () => {
  const result = runCli(
    'conformance',
    '--emitter',
    nodeEmitterCommand,
    '--output',
    join(vectorRoot, 'emit/cases.json'),
  );
  assert.equal(result.status, 2);
  assert.match(result.stderr, /must not overwrite the vectors/);
});

test('conformance writes an error badge when an expected output is missing', () => {
  const directory = mkdtempSync(join(tmpdir(), 'harbor-stale-badge-'));
  try {
    const vectorsPath = join(directory, 'vectors');
    mkdirSync(join(vectorsPath, 'emit'), { recursive: true });
    writeFileSync(join(vectorsPath, 'emit/cases.json'), `${JSON.stringify([{
      id: 'missing-output',
      input: { op: 'actionHash', action: {} },
      expected: 'missing.out',
    }])}\n`);
    const badgePath = join(directory, 'badge.json');
    writeFileSync(badgePath, '{"schemaVersion":1,"label":"Harbor records","message":"conformant 12/12","color":"brightgreen"}\n');
    const result = runCli(
      'conformance',
      '--emitter',
      nodeEmitterCommand,
      '--vectors',
      vectorsPath,
      '--output',
      badgePath,
    );
    assert.equal(result.status, 2);
    assert.match(result.stderr, /missing\.out/);
    assert.deepEqual(JSON.parse(readFileSync(badgePath, 'utf8')), errorBadge);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('conformance writes an error badge when the emit case list is empty', () => {
  const directory = mkdtempSync(join(tmpdir(), 'harbor-empty-suite-'));
  try {
    const vectorsPath = join(directory, 'vectors');
    mkdirSync(join(vectorsPath, 'emit'), { recursive: true });
    writeFileSync(join(vectorsPath, 'emit/cases.json'), '[]\n');
    const badgePath = join(directory, 'badge.json');
    writeFileSync(badgePath, '{"schemaVersion":1,"label":"Harbor records","message":"conformant 12/12","color":"brightgreen"}\n');
    const result = runCli(
      'conformance',
      '--emitter',
      nodeEmitterCommand,
      '--vectors',
      vectorsPath,
      '--output',
      badgePath,
    );
    assert.equal(result.status, 2);
    assert.match(result.stderr, /conformance suite has no emit cases/);
    assert.deepEqual(JSON.parse(readFileSync(badgePath, 'utf8')), errorBadge);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('conformance writes an error badge through a symlinked output path', () => {
  const directory = mkdtempSync(join(tmpdir(), 'harbor-symlink-badge-'));
  try {
    const vectorsPath = join(directory, 'vectors');
    mkdirSync(join(vectorsPath, 'emit'), { recursive: true });
    writeFileSync(join(vectorsPath, 'emit/cases.json'), `${JSON.stringify([{
      id: 'missing-output',
      input: { op: 'actionHash', action: {} },
      expected: 'missing.out',
    }])}\n`);
    const targetPath = join(directory, 'target-badge.json');
    const outputPath = join(directory, 'badge-link.json');
    writeFileSync(targetPath, '{"schemaVersion":1,"label":"Harbor records","message":"conformant 12/12","color":"brightgreen"}\n');
    symlinkSync(targetPath, outputPath);
    const result = runCli(
      'conformance',
      '--emitter',
      nodeEmitterCommand,
      '--vectors',
      vectorsPath,
      '--output',
      outputPath,
    );
    assert.equal(result.status, 2);
    assert.match(result.stderr, /missing\.out/);
    assert.equal(existsSync(outputPath), true);
    assert.equal(lstatSync(outputPath).isSymbolicLink(), true);
    assert.deepEqual(JSON.parse(readFileSync(targetPath, 'utf8')), errorBadge);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('an emitter that drops the trailing newline fails conformance', () => {
  const directory = mkdtempSync(join(tmpdir(), 'harbor-drop-newline-'));
  try {
    const vector = emitCases[0];
    makeOneCaseVectors(directory, vector);
    const wrapper = join(directory, 'drop-newline.mjs');
    writeFileSync(wrapper, `
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const result = spawnSync(process.execPath, [process.argv[2]], {
  input: readFileSync(0),
  maxBuffer: 10 * 1024 * 1024,
});
if (result.status !== 0) process.exit(result.status ?? 1);
const output = result.stdout ?? Buffer.alloc(0);
process.stdout.write(output.subarray(0, Math.max(0, output.length - 1)));
`);
    const result = runCli(
      'conformance',
      '--emitter',
      `${JSON.stringify(process.execPath)} ${JSON.stringify(wrapper)} ${JSON.stringify(jsEmitterPath)}`,
      '--vectors',
      directory,
    );
    assert.equal(result.status, 1);
    assert.match(result.stdout.trim(), /^FAIL record-unsigned-basic: \d+$/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('an emitter that advances the chain on ERROR fails record-rejects', () => {
  const directory = mkdtempSync(join(tmpdir(), 'harbor-advance-on-error-'));
  try {
    makeOneCaseVectors(
      directory,
      emitCases.find(({ id }) => id === 'record-rejects'),
    );
    copyFileSync(
      join(repoRoot, 'contract/emit/harbor_record.py'),
      join(directory, 'harbor_record.py'),
    );
    const original = readFileSync(pythonEmitterPath, 'utf8');
    const needle = String.raw`        except (TypeError, ValueError):
            sys.stdout.write("ERROR\n")`;
    const index = original.lastIndexOf(needle);
    assert.notEqual(index, -1);
    const replacement = String.raw`        except (TypeError, ValueError):
            recorder.record(
                {"kind": "payout", "amountMinor": 1, "currency": "USD", "target": "vendor.example"},
                "allow",
                "rejected",
                approval=None,
                scenario=None,
            )
            sys.stdout.write("ERROR\n")`;
    const mutant = `${original.slice(0, index)}${replacement}${original.slice(index + needle.length)}`;
    const mutantPath = join(directory, 'conformance_emitter.py');
    writeFileSync(mutantPath, mutant);
    const result = runCli(
      'conformance',
      '--emitter',
      `python3 ${JSON.stringify(mutantPath)}`,
      '--vectors',
      directory,
    );
    assert.equal(result.status, 1);
    assert.match(result.stdout.trim(), /^FAIL record-rejects: \d+$/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('Python key-order mutation fails the digest-key-order vector', () => {
  const directory = mkdtempSync(join(tmpdir(), 'harbor-python-key-order-'));
  try {
    makeOneCaseVectors(
      directory,
      emitCases.find(({ id }) => id === 'digest-key-order'),
    );
    copyFileSync(
      join(repoRoot, 'contract/emit/harbor_record.py'),
      join(directory, 'harbor_record.py'),
    );
    const original = readFileSync(pythonEmitterPath, 'utf8');
    const importLine = 'from harbor_record import Recorder, action_hash, policy_digest';
    assert.ok(original.includes(importLine));
    const mutant = original.replace(
      importLine,
      `import harbor_record\n${importLine}\nharbor_record._ordered_keys = lambda keys: sorted(keys)`,
    );
    const mutantPath = join(directory, 'conformance_emitter.py');
    writeFileSync(mutantPath, mutant);
    const result = runCli(
      'conformance',
      '--emitter',
      `python3 ${JSON.stringify(mutantPath)}`,
      '--vectors',
      directory,
    );
    assert.equal(result.status, 1);
    assert.match(result.stdout.trim(), /^FAIL digest-key-order: \d+$/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('flipping a verify vector ok flag is detected', () => {
  const directory = mkdtempSync(join(tmpdir(), 'harbor-flipped-verify-vector-'));
  try {
    mkdirSync(join(directory, 'verify'));
    const flipped = structuredClone(verifyCases);
    flipped[0].ok = !flipped[0].ok;
    writeFileSync(join(directory, 'verify/cases.json'), `${JSON.stringify(flipped, null, 2)}\n`);
    for (const vector of verifyCases) {
      copyFileSync(
        join(vectorRoot, 'verify', vector.file),
        join(directory, 'verify', vector.file),
      );
    }
    copyFileSync(
      join(vectorRoot, 'test-key.pub.pem'),
      join(directory, 'test-key.pub.pem'),
    );
    assert.throws(() => checkVerifyVectors(directory), /valid-unsigned/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
