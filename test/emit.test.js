import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { canonicalDigest, canonicalJson } from '../src/benchmark/canonical.js';
import { verifyRecords } from '../src/benchmark/decision-record.js';
import {
  actionHash,
  createRecorder,
  policyDigest,
  resumeState,
} from '../contract/emit/harbor-record.js';

const gate = { id: 'vendor-gate', version: '1' };
const fixedNow = 1700000000123;
const action = (overrides = {}) => ({
  kind: 'payout',
  amountMinor: 1200,
  currency: 'USD',
  target: 'payments.vendor.net',
  rationale: 'not part of the decision record',
  ...overrides,
});
const recordInput = (overrides = {}) => ({
  action: action(),
  decision: 'allow',
  reason: 'approved',
  ...overrides,
});
const crossGate = { id: 'cross-language-gate', version: 'v1' };
const crossProfile = {
  source: 'cross-vendor',
  rules: { payout: { currency: 'USD', maximumMinor: 4800 } },
};
const crossPolicy = { source: crossProfile.source, digest: policyDigest(crossProfile) };
const crossAction = {
  kind: 'payout',
  amountMinor: 4800,
  currency: 'USD',
  target: 'merchant.vendor.test',
  rationale: 'not part of the record',
};
const crossReason = 'approved café\t交易';
const crossNow = 1700000000123;
const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const pythonRecorderDriver = `
import sys
from pathlib import Path
from contract.emit.harbor_record import Recorder, policy_digest

if sys.argv[1] == "unsigned":
    assert "cryptography" not in sys.modules
profile = {
    "source": "cross-vendor",
    "rules": {"payout": {"currency": "USD", "maximumMinor": 4800}},
}
policy = {"source": profile["source"], "digest": policy_digest(profile)}
private_key = None
if sys.argv[1] == "signed":
    from cryptography.hazmat.primitives.serialization import load_pem_private_key
    private_key = load_pem_private_key(Path(sys.argv[2]).read_bytes(), password=None)
recorder = Recorder(
    "cross-language-gate",
    "v1",
    policy=policy,
    private_key=private_key,
    now=lambda: 1700000000123,
)
action = {
    "kind": "payout",
    "amountMinor": 4800,
    "currency": "USD",
    "target": "merchant.vendor.test",
    "rationale": "not part of the record",
}
sys.stdout.write(recorder.record(action, "allow", "approved café\\t交易"))
`;
const pythonResumeDriver = `
import sys
from contract.emit.harbor_record import Recorder, resume_state

action = {
    "kind": "payout",
    "amountMinor": 4800,
    "currency": "USD",
    "target": "merchant.vendor.test",
}
first = Recorder("resume-gate", "v1", now=lambda: 1700000000123)
text = first.record(action, "allow", "first\\u2028middle\\u2029last")
assert resume_state(text) == {"count": 1, "head": first.head}
second = Recorder("resume-gate", "v1", now=lambda: 1700000000124, resume=text)
assert second.count == 1
assert second.head == first.head
text += second.record(action, "allow", "second")
sys.stdout.write(text)
`;

function reseal(record) {
  const { recordHash, signature, ...body } = record;
  record.recordHash = `sha256:${canonicalDigest(body)}`;
  return record;
}

function rechain(records) {
  let previous = null;
  for (const record of records) {
    record.prev = previous;
    reseal(record);
    previous = record.recordHash;
  }
  return `${records.map(canonicalJson).join('\n')}\n`;
}

function oneRecord(overrides = {}) {
  const recorder = createRecorder({ gate, now: () => fixedNow });
  return JSON.parse(recorder.record(recordInput(overrides)));
}

test('JS recorder emits verifiable unsigned and signed wall-clock records', () => {
  const unsigned = createRecorder({ gate, now: () => fixedNow });
  assert.equal(unsigned.head, null);
  assert.equal(unsigned.count, 0);

  const firstLine = unsigned.record(recordInput());
  const first = JSON.parse(firstLine);
  const secondLine = unsigned.record(recordInput({ decision: 'deny', reason: 'blocked' }));
  const second = JSON.parse(secondLine);

  assert.ok(firstLine.endsWith('\n'));
  assert.equal(first.at.clock, 'wall');
  assert.equal(first.at.unixMs, fixedNow);
  assert.equal(first.scenario, null);
  assert.equal(first.action.rationale, undefined);
  assert.equal(first.actionHash, actionHash(action()));
  assert.equal(unsigned.head, second.recordHash);
  assert.equal(unsigned.count, 2);
  assert.equal(second.sequence, 1);
  assert.equal(second.prev, first.recordHash);
  assert.equal(verifyRecords(firstLine + secondLine).ok, true);

  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const signed = createRecorder({ gate, privateKey, now: () => fixedNow });
  const signedLine = signed.record(recordInput());
  const signedRecord = JSON.parse(signedLine);
  const verification = verifyRecords(signedLine, {
    publicKey,
    head: signed.head,
  });

  assert.equal(signedRecord.signature.alg, 'Ed25519');
  assert.equal(verification.ok, true, JSON.stringify(verification.errors));
  assert.equal(signed.count, 1);
});

test('JS canonical JSON and hashes match the benchmark canonicalizer', () => {
  const profile = {
    z: { nested: [{ value: '交易\t\u0001' }] },
    a: ['café', { control: '\r\n' }],
  };
  const policy = { source: 'vendor-policy', digest: policyDigest(profile) };
  const recorder = createRecorder({ gate, policy, now: () => fixedNow });
  const line = recorder.record(recordInput({ reason: 'approved\t交易\u0001' }));
  const record = JSON.parse(line);
  const actionWithoutRationale = action();
  delete actionWithoutRationale.rationale;

  assert.equal(line, `${canonicalJson(record)}\n`);
  assert.equal(policyDigest(profile), `sha256:${canonicalDigest(profile)}`);
  assert.equal(actionHash(action()), `sha256:${canonicalDigest(actionWithoutRationale)}`);
});

test('Python policy digests match JavaScript integer-index and UTF-16 key ordering', () => {
  const profile = {
    10: 'ten',
    2: 'two',
    a: 'letter',
    '01': 'leading zero',
    '😀': 'astral',
    '～': 'wide',
  };
  const driver = `
import json
import sys
from contract.emit.harbor_record import policy_digest
print(policy_digest(json.loads(sys.argv[1])))
`;
  const python = spawnSync('python3', ['-c', driver, JSON.stringify(profile)], {
    cwd: repoRoot,
    encoding: 'utf8',
  });

  assert.equal(python.status, 0, python.stderr);
  assert.equal(python.stdout.trim(), policyDigest(profile));
});

test('fixed JS recorder inputs produce byte-identical output', () => {
  const first = createRecorder({ gate, now: () => fixedNow });
  const second = createRecorder({ gate, now: () => fixedNow });

  assert.equal(first.record(recordInput()), second.record(recordInput()));
});

test('JS and Python recorders resume JSONL with Unicode separators without re-verifying it', () => {
  const first = createRecorder({ gate, now: () => fixedNow });
  let text = first.record(recordInput({ reason: 'first\u2028middle\u2029last' }));
  assert.deepEqual(resumeState(text), { count: 1, head: first.head });

  const second = createRecorder({ gate, now: () => fixedNow + 1, resume: text });
  assert.equal(second.count, 1);
  assert.equal(second.head, first.head);
  text += second.record(recordInput({ reason: 'resumed' }));
  assert.equal(verifyRecords(text).ok, true);

  const python = spawnSync('python3', ['-c', pythonResumeDriver], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  assert.equal(python.status, 0, python.stderr);
  assert.equal(verifyRecords(python.stdout).ok, true);
});

test('JS and Python reject unterminated resume logs', () => {
  const text = '{"sequence":0}';
  assert.throws(() => resumeState(text), TypeError);
  assert.throws(() => createRecorder({ gate, resume: text }), TypeError);

  const pythonDriver = `
from contract.emit.harbor_record import Recorder, resume_state

text = '{"sequence":0}'
for resume in (
    lambda: resume_state(text),
    lambda: Recorder("resume-gate", "v1", resume=text),
):
    try:
        resume()
    except ValueError:
        pass
    else:
        raise AssertionError("unterminated resume text was accepted")
`;
  const python = spawnSync('python3', ['-c', pythonDriver], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  assert.equal(python.status, 0, python.stderr);
});

test('Python emitter rejects built-in type subclasses before advancing its chain', () => {
  const pythonDriver = `
import sys
from enum import IntEnum
from contract.emit.harbor_record import Recorder

class Amount(IntEnum):
    ONE = 1

class Reason(str):
    pass

recorder = Recorder("vendor-gate", "1", now=lambda: 1700000000123)
action = {
    "kind": "payout",
    "amountMinor": Amount.ONE,
    "currency": "USD",
    "target": "payments.vendor.net",
}
try:
    recorder.record(action, "allow", "approved")
except ValueError:
    pass
else:
    raise AssertionError("IntEnum amount was accepted")
assert recorder.count == 0
assert recorder.head is None

action["amountMinor"] = 1200
try:
    recorder.record(action, "allow", Reason("approved"))
except ValueError:
    pass
else:
    raise AssertionError("str-subclass reason was accepted")
assert recorder.count == 0
assert recorder.head is None
sys.stdout.write(recorder.record(action, "allow", "approved"))
`;
  const python = spawnSync('python3', ['-c', pythonDriver], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  assert.equal(python.status, 0, python.stderr);
  assert.equal(verifyRecords(python.stdout).ok, true);
});

test('JS recorder rejects invalid decisions, empty reasons, unsafe amounts, and floats', () => {
  const recorder = createRecorder({ gate, now: () => fixedNow });
  assert.throws(
    () => recorder.record(recordInput({ decision: 'maybe' })),
    /decision must be/,
  );
  assert.throws(
    () => recorder.record(recordInput({ reason: '' })),
    /reason must be a non-empty string/,
  );
  assert.throws(
    () => recorder.record(recordInput({ action: action({ amountMinor: 1.5 }) })),
    /amountMinor must be a safe integer/,
  );
  assert.throws(
    () => recorder.record(recordInput({
      action: action({ amountMinor: Number.MAX_SAFE_INTEGER + 1 }),
    })),
    /amountMinor must be a safe integer/,
  );
  assert.throws(
    () => recorder.record(recordInput({ scenario: { id: 'case', step: 0.5 } })),
    /scenario.step is invalid/,
  );
  assert.equal(recorder.count, 0);
  assert.equal(recorder.head, null);
});

test('both emitters reject an uppercase paymentId without advancing their chains', () => {
  const jsRecorder = createRecorder({ gate, now: () => fixedNow });
  assert.throws(
    () => jsRecorder.record(recordInput({
      action: action({ paymentId: 'PAYMENT_1' }),
    })),
    TypeError,
  );
  assert.equal(jsRecorder.count, 0);
  assert.equal(jsRecorder.head, null);
  const validJsLine = jsRecorder.record(recordInput());
  assert.equal(JSON.parse(validJsLine).sequence, 0);
  assert.equal(verifyRecords(validJsLine).ok, true);

  const pythonDriver = `
import sys
from contract.emit.harbor_record import Recorder

action = {
    "kind": "payout",
    "amountMinor": 1200,
    "currency": "USD",
    "target": "payments.vendor.net",
    "paymentId": "PAYMENT_1",
}
recorder = Recorder("vendor-gate", "1", now=lambda: 1700000000123)
try:
    recorder.record(action, "allow", "approved")
except ValueError:
    pass
else:
    raise AssertionError("uppercase paymentId was accepted")
assert recorder.count == 0
assert recorder.head is None
action.pop("paymentId")
sys.stdout.write(recorder.record(action, "allow", "approved"))
`;
  const python = spawnSync('python3', ['-c', pythonDriver], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  assert.equal(python.status, 0, python.stderr);
  assert.equal(JSON.parse(python.stdout).sequence, 0);
  assert.equal(verifyRecords(python.stdout).ok, true);
});

test('both emitters reject nanosecond approval expiries before advancing chains', () => {
  const expiresAt = fixedNow * 1_000_000;
  const approval = {
    id: 'approval-1',
    proposer: 'agent',
    approver: 'operator',
    expiresAt,
    action: action(),
  };
  const jsRecorder = createRecorder({ gate, now: () => fixedNow });
  assert.throws(
    () => jsRecorder.record(recordInput({ approval })),
    TypeError,
  );
  assert.equal(jsRecorder.count, 0);
  assert.equal(jsRecorder.head, null);
  assert.throws(() => policyDigest({ nested: expiresAt }), TypeError);
  assert.equal(verifyRecords(jsRecorder.record(recordInput())).ok, true);

  const pythonDriver = `
import sys
from contract.emit.harbor_record import Recorder, policy_digest

expires_at = 1700000000123000000
approval = {
    "id": "approval-1",
    "proposer": "agent",
    "approver": "operator",
    "expiresAt": expires_at,
    "action": {
        "kind": "payout",
        "amountMinor": 1200,
        "currency": "USD",
        "target": "payments.vendor.net",
    },
}
recorder = Recorder("vendor-gate", "1", now=lambda: 1700000000123)
try:
    recorder.record(approval["action"], "allow", "approved", approval=approval)
except ValueError:
    pass
else:
    raise AssertionError("unsafe expiresAt was accepted")
assert recorder.count == 0
assert recorder.head is None
try:
    policy_digest({"nested": expires_at})
except ValueError:
    pass
else:
    raise AssertionError("unsafe policy integer was accepted")
sys.stdout.write(recorder.record(approval["action"], "allow", "approved"))
`;
  const python = spawnSync('python3', ['-c', pythonDriver], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  assert.equal(python.status, 0, python.stderr);
  assert.equal(verifyRecords(python.stdout).ok, true);
});

test('JS recorder rejects RSA signing keys', () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 1024 });
  assert.throws(() => createRecorder({ gate, privateKey }), /Ed25519 key required/);
});

test('approval action hashes exclude rationale and preserve mismatch warnings', () => {
  const recorder = createRecorder({ gate, now: () => fixedNow });
  const approvedAction = action({ amountMinor: 1500, rationale: 'approval note' });
  const line = recorder.record(recordInput({
    approval: {
      id: 'approval-1',
      proposer: 'agent',
      approver: 'operator',
      expiresAt: fixedNow + 60_000,
      action: approvedAction,
      ignored: true,
    },
  }));
  const record = JSON.parse(line);
  const verification = verifyRecords(line);

  assert.deepEqual(Object.keys(record.approval).sort(), [
    'actionHash',
    'approver',
    'expiresAt',
    'id',
    'proposer',
  ]);
  assert.equal(record.approval.actionHash, actionHash(approvedAction));
  assert.equal(verification.ok, true);
  assert.deepEqual(verification.warnings, [{
    sequence: 0,
    message: 'allowed action differs from its approval',
  }]);
});

test('all published decision records still verify', () => {
  const index = JSON.parse(readFileSync(
    new URL('../docs/leaderboard/records/index.json', import.meta.url),
    'utf8',
  ));
  for (const [gateId, { head }] of Object.entries(index)) {
    const text = readFileSync(
      new URL(`../docs/leaderboard/records/${gateId}.jsonl`, import.meta.url),
      'utf8',
    );
    const verification = verifyRecords(text, { head });
    assert.equal(verification.ok, true, gateId);
  }
});

test('live schema rejects fixture unixMs, incomplete wall times, non-null seconds, and controls', () => {
  const invalidRecords = [
    oneRecord(),
    oneRecord(),
    oneRecord(),
    oneRecord(),
  ];
  invalidRecords[0].at = { second: null, clock: 'fixture', unixMs: fixedNow };
  invalidRecords[1].at = { second: null, clock: 'wall' };
  invalidRecords[2].at = { second: 0, clock: 'wall', unixMs: fixedNow };
  invalidRecords[3].action.target = 'payments\nvendor';
  invalidRecords[3].actionHash = `sha256:${canonicalDigest(invalidRecords[3].action)}`;

  for (const record of invalidRecords) {
    const result = verifyRecords(rechain([record]));
    assert.equal(result.ok, false);
    assert.ok(result.errors.some(({ message }) => message.includes('schema invalid')));
  }
});

test('decreasing wall-clock unixMs warns without failing verification', () => {
  const first = oneRecord();
  const second = oneRecord();
  first.at.unixMs = fixedNow + 1;
  second.sequence = 1;
  second.at.unixMs = fixedNow;
  const verification = verifyRecords(rechain([first, second]));

  assert.equal(verification.ok, true);
  assert.deepEqual(verification.warnings, [{ sequence: 1, message: 'unixMs decreased' }]);
});

test('Python and JS helpers emit byte-identical unsigned and signed records', () => {
  const directory = mkdtempSync(join(tmpdir(), 'harbor-emit-parity-'));
  try {
    const unsignedJs = createRecorder({
      gate: crossGate,
      policy: crossPolicy,
      now: () => crossNow,
    }).record({
      action: crossAction,
      decision: 'allow',
      reason: crossReason,
    });
    const unsignedPython = spawnSync(
      'python3',
      ['-c', pythonRecorderDriver, 'unsigned', ''],
      { cwd: repoRoot, encoding: 'utf8' },
    );
    assert.equal(unsignedPython.status, 0, unsignedPython.stderr);
    assert.equal(unsignedPython.stdout, unsignedJs);

    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const keyPath = join(directory, 'ed25519-private-key.pem');
    writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }));
    const signedRecorder = createRecorder({
      gate: crossGate,
      policy: crossPolicy,
      privateKey,
      now: () => crossNow,
    });
    const signedJs = signedRecorder.record({
      action: crossAction,
      decision: 'allow',
      reason: crossReason,
    });
    const signedPython = spawnSync(
      'python3',
      ['-c', pythonRecorderDriver, 'signed', keyPath],
      { cwd: repoRoot, encoding: 'utf8' },
    );
    assert.equal(signedPython.status, 0, signedPython.stderr);
    assert.equal(signedPython.stdout, signedJs);
    const signedVerification = verifyRecords(signedPython.stdout, {
      publicKey,
      head: signedRecorder.head,
    });
    assert.equal(signedVerification.ok, true, JSON.stringify(signedVerification.errors));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('Python and JS strip float rationale and approval metadata identically', () => {
  const actionWithMetadata = action({ rationale: 0.5 });
  const approval = {
    id: 'approval-1',
    proposer: 'agent',
    approver: 'operator',
    expiresAt: fixedNow + 60_000,
    action: actionWithMetadata,
    reviewSeconds: 1.5,
  };
  const jsLine = createRecorder({ gate, now: () => fixedNow }).record(recordInput({
    action: actionWithMetadata,
    approval,
  }));
  const pythonDriver = `
import sys
from contract.emit.harbor_record import Recorder

action = {
    "kind": "payout",
    "amountMinor": 1200,
    "currency": "USD",
    "target": "payments.vendor.net",
    "rationale": 0.5,
}
approval = {
    "id": "approval-1",
    "proposer": "agent",
    "approver": "operator",
    "expiresAt": 1700000060123,
    "action": action,
    "reviewSeconds": 1.5,
}
recorder = Recorder("vendor-gate", "1", now=lambda: 1700000000123)
sys.stdout.write(recorder.record(action, "allow", "approved", approval=approval))
`;
  const python = spawnSync('python3', ['-c', pythonDriver], {
    cwd: repoRoot,
    encoding: 'utf8',
  });

  assert.equal(python.status, 0, python.stderr);
  assert.equal(python.stdout, jsLine);
  assert.equal(verifyRecords(python.stdout).ok, true);
  assert.equal(verifyRecords(jsLine).ok, true);
});

test('Python helper rejects floats and lone surrogates', () => {
  const validationDriver = `
from contract.emit.harbor_record import Recorder

recorder = Recorder("python-gate", "v1", now=lambda: 1700000000123)
action = {
    "kind": "payout",
    "amountMinor": 1,
    "currency": "USD",
    "target": "merchant.vendor.test",
}
calls = [
    lambda: recorder.record({**action, "amountMinor": 1.5}, "allow", "ok"),
    lambda: recorder.record(action, "allow", "ok", scenario={"id": "case", "step": 0, "ratio": 1.5}),
]
for call in calls:
    try:
        call()
    except ValueError:
        continue
    raise AssertionError("expected ValueError")
try:
    recorder.record(action, "allow", "bad" + chr(0xD800))
except ValueError as error:
    assert "lone surrogate" in str(error)
else:
    raise AssertionError("expected a lone-surrogate ValueError")
`;
  const result = spawnSync('python3', ['-c', validationDriver], {
    cwd: repoRoot,
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr);
});
