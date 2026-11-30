import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { canonicalDigest, canonicalJson } from '../src/benchmark/canonical.js';
import { recordsFromResults } from '../src/benchmark/decision-record.js';
import { recordsToOtlp } from '../src/benchmark/otel.js';

const results = JSON.parse(readFileSync(new URL('../leaderboard/results.json', import.meta.url), 'utf8'));
const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const recordsText = readFileSync(
  new URL('../leaderboard/records/google-adk-confirmation.jsonl', import.meta.url),
  'utf8',
);
const records = recordsText.trimEnd().split('\n').map((line) => JSON.parse(line));
const recordIndex = JSON.parse(readFileSync(
  new URL('../leaderboard/records/index.json', import.meta.url),
  'utf8',
));
const gateId = 'google-adk-confirmation';
const head = recordIndex[gateId].head;
const cliPath = fileURLToPath(new URL('../bin/harbor-range.js', import.meta.url));
const runCli = (cwd, ...args) => spawnSync(process.execPath, [cliPath, ...args], {
  cwd,
  encoding: 'utf8',
});
const toJsonl = (rows) => `${rows.map(canonicalJson).join('\n')}\n`;
const spansFrom = (exported) => exported.resourceSpans[0].scopeSpans[0].spans;
const attributesFrom = (span) => Object.fromEntries(
  span.attributes.map(({ key, value }) => [key, value]),
);

function rechain(rows) {
  let previous = null;
  for (const row of rows) {
    row.prev = previous;
    const { recordHash, signature, ...body } = row;
    row.recordHash = `sha256:${canonicalDigest(body)}`;
    previous = row.recordHash;
  }
  return toJsonl(rows);
}

function wallClockRecordsText() {
  const rows = structuredClone(records);
  for (const [index, row] of rows.entries()) {
    row.scenario = null;
    row.at = { second: null, clock: 'wall', unixMs: 1704164645123 + index };
  }
  return rechain(rows);
}

test('converts published records to a deterministic, linked OTLP trace', () => {
  const first = recordsToOtlp(recordsText, { head });
  const second = recordsToOtlp(recordsText, { head });
  const spans = spansFrom(first);
  const expectedTraceId = createHash('sha256')
    .update(`${gateId}\n${records.at(-1).recordHash}`)
    .digest('hex')
    .slice(0, 32);
  const resourceSpans = first.resourceSpans[0];
  const scopeSpans = resourceSpans.scopeSpans[0];
  const resourceAttributes = attributesFrom({ attributes: resourceSpans.resource.attributes });

  assert.equal(spans.length, records.length);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.equal(resourceAttributes['service.name'].stringValue, 'harbor-range');
  assert.deepEqual(scopeSpans.scope, { name: 'harbor-range', version: packageJson.version });
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    const span = spans[index];
    const attributes = attributesFrom(span);
    assert.match(span.spanId, /^[0-9a-f]{16}$/);
    assert.equal(span.spanId, record.recordHash.slice('sha256:'.length, 'sha256:'.length + 16));
    assert.equal(span.traceId, expectedTraceId);
    if (index === 0) {
      assert.equal(Object.hasOwn(span, 'parentSpanId'), false);
    } else {
      assert.equal(span.parentSpanId, spans[index - 1].spanId);
    }
    assert.equal(span.name, `execute_tool ${record.action.kind}`);
    assert.equal(span.kind, 1);
    assert.deepEqual(span.attributes.slice(0, 12).map(({ key }) => key), [
      'gen_ai.operation.name',
      'gen_ai.tool.name',
      'harbor.schema',
      'harbor.sequence',
      'harbor.gate.id',
      'harbor.gate.version',
      'harbor.scenario.id',
      'harbor.scenario.step',
      'harbor.decision',
      'harbor.reason',
      'harbor.action_hash',
      'harbor.record_hash',
    ]);
    assert.equal(span.startTimeUnixNano, '0');
    assert.equal(span.endTimeUnixNano, '0');
    assert.deepEqual(span.status, { code: 0 });
    assert.equal(attributes['gen_ai.operation.name'].stringValue, 'execute_tool');
    assert.equal(attributes['gen_ai.tool.name'].stringValue, record.action.kind);
    assert.equal(attributes['harbor.sequence'].intValue, String(record.sequence));
    assert.equal(attributes['harbor.scenario.step'].intValue, String(record.scenario.step));
    if (record.at.second === null) {
      assert.equal(Object.hasOwn(attributes, 'harbor.at.second'), false);
    } else {
      assert.equal(attributes['harbor.at.second'].intValue, String(record.at.second));
    }
  }
});

test('uses wall-clock unixMs for all-wall traces and omits null scenario attributes', () => {
  const wallText = wallClockRecordsText();
  const wallRows = wallText.trimEnd().split('\n').map((line) => JSON.parse(line));
  const spans = spansFrom(recordsToOtlp(wallText));

  spans.forEach((span, index) => {
    const attributes = attributesFrom(span);
    const expectedTime = (BigInt(wallRows[index].at.unixMs) * 1000000n).toString();
    assert.equal(span.startTimeUnixNano, expectedTime);
    assert.equal(span.endTimeUnixNano, expectedTime);
    assert.equal(attributes['harbor.at.unix_ms'].intValue, String(wallRows[index].at.unixMs));
    assert.equal(Object.hasOwn(attributes, 'harbor.at.second'), false);
    assert.equal(Object.hasOwn(attributes, 'harbor.scenario.id'), false);
    assert.equal(Object.hasOwn(attributes, 'harbor.scenario.step'), false);
  });
});

test('keeps zero timestamps for mixed clocks while exposing wall unixMs', () => {
  const rows = structuredClone(records);
  rows[0].scenario = null;
  rows[0].at = { second: null, clock: 'wall', unixMs: 1704164645123 };
  const spans = spansFrom(recordsToOtlp(rechain(rows)));

  spans.forEach((span) => {
    assert.equal(span.startTimeUnixNano, '0');
    assert.equal(span.endTimeUnixNano, '0');
  });
  const firstAttributes = attributesFrom(spans[0]);
  assert.equal(firstAttributes['harbor.at.unix_ms'].intValue, '1704164645123');
  assert.equal(Object.hasOwn(firstAttributes, 'harbor.scenario.id'), false);
  assert.equal(Object.hasOwn(attributesFrom(spans[1]), 'harbor.at.unix_ms'), false);
});

test('explicit start-time overrides wall-clock timestamps with ordered offsets', () => {
  const wallText = wallClockRecordsText();
  const wallRows = wallText.trimEnd().split('\n').map((line) => JSON.parse(line));
  const base = '123456';
  const spans = spansFrom(recordsToOtlp(wallText, { startTimeUnixNano: base }));

  spans.forEach((span, index) => {
    const expectedTime = (BigInt(base) + BigInt(index) * 1000n).toString();
    assert.equal(span.startTimeUnixNano, expectedTime);
    assert.equal(span.endTimeUnixNano, expectedTime);
    assert.equal(
      attributesFrom(span)['harbor.at.unix_ms'].intValue,
      String(wallRows[index].at.unixMs),
    );
  });
});

test('uses the explicit nanosecond base to preserve span order', () => {
  const startTimeUnixNano = '1704164645123456789';
  const spans = spansFrom(recordsToOtlp(recordsText, { head, startTimeUnixNano }));

  spans.forEach((span, index) => {
    const expectedTime = (BigInt(startTimeUnixNano) + BigInt(index) * 1000n).toString();
    assert.equal(span.startTimeUnixNano, expectedTime);
    assert.equal(span.endTimeUnixNano, expectedTime);
  });
});

test('rejects negative and out-of-range OTLP start times', () => {
  assert.throws(
    () => recordsToOtlp(recordsText, { head, startTimeUnixNano: '-1' }),
    /startTimeUnixNano must be a decimal string/,
  );

  const maxUint64 = (1n << 64n) - 1n;
  const maxBase = maxUint64 - BigInt(records.length - 1) * 1000n;
  const atLimit = spansFrom(recordsToOtlp(recordsText, {
    head,
    startTimeUnixNano: maxBase.toString(),
  }));
  assert.equal(atLimit.at(-1).endTimeUnixNano, maxUint64.toString());
  assert.throws(
    () => recordsToOtlp(recordsText, {
      head,
      startTimeUnixNano: (maxBase + 1n).toString(),
    }),
    { message: 'startTimeUnixNano out of range' },
  );
});

test('refuses tampered records and an incorrect trusted head', () => {
  const tampered = structuredClone(records);
  tampered[0].action.amountMinor += 1;
  assert.throws(
    () => recordsToOtlp(toJsonl(tampered)),
    /records failed verification: actionHash does not match action/,
  );
  assert.throws(
    () => recordsToOtlp(recordsText, { head: `sha256:${'0'.repeat(64)}` }),
    /records failed verification: final recordHash does not match expected head/,
  );
});

test('exports signer IDs and explicit verification state for signed records', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const signed = recordsFromResults(results, gateId, { privateKey });
  const signedHead = signed.trimEnd().split('\n').at(-1);
  const finalRecord = JSON.parse(signedHead);
  const unverifiedAttributes = attributesFrom(
    spansFrom(recordsToOtlp(signed))[0],
  );
  const exported = recordsToOtlp(signed, { publicKey, head: finalRecord.recordHash });
  const signedSpans = spansFrom(exported);
  const attributes = attributesFrom(signedSpans[0]);
  const expectedKeyId = `sha256:${createHash('sha256')
    .update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex')}`;

  assert.equal(unverifiedAttributes['harbor.signature.key_id'].stringValue, expectedKeyId);
  assert.equal(unverifiedAttributes['harbor.signature.verified'].boolValue, false);
  assert.equal(attributes['harbor.signature.key_id'].stringValue, expectedKeyId);
  for (const span of signedSpans) {
    assert.equal(attributesFrom(span)['harbor.signature.verified'].boolValue, true);
  }

  const unsignedAttributes = attributesFrom(spansFrom(recordsToOtlp(recordsText, { head }))[0]);
  assert.equal(Object.hasOwn(unsignedAttributes, 'harbor.signature.key_id'), false);
  assert.equal(Object.hasOwn(unsignedAttributes, 'harbor.signature.verified'), false);

  const wrongKey = generateKeyPairSync('ed25519').publicKey;
  assert.throws(
    () => recordsToOtlp(signed, { publicKey: wrongKey }),
    /records failed verification: keyId does not match public key/,
  );
});

test('does not emit action amount, currency, or target attributes', () => {
  const exported = recordsToOtlp(recordsText, { head });
  for (const span of spansFrom(exported)) {
    assert.ok(span.attributes.every(({ key }) => !/(amount|currency|target)/i.test(key)));
  }
});

test('CLI writes OTLP JSON, rejects overwrites, and fails on tampered records', () => {
  const directory = mkdtempSync(join(tmpdir(), 'harbor-otel-cli-'));
  try {
    const inputPath = join(directory, 'records.jsonl');
    const outputPath = join(directory, 'otlp.json');
    writeFileSync(inputPath, recordsText);

    const converted = runCli(
      directory,
      'otel',
      inputPath,
      '--head',
      head,
      '--service-name',
      'otel-test',
      '--output',
      outputPath,
    );
    assert.equal(converted.status, 0, converted.stderr);
    const outputText = readFileSync(outputPath, 'utf8');
    assert.equal(outputText, `${JSON.stringify(JSON.parse(outputText), null, 2)}\n`);
    const fileExport = JSON.parse(outputText);
    assert.equal(
      attributesFrom({ attributes: fileExport.resourceSpans[0].resource.attributes })['service.name'].stringValue,
      'otel-test',
    );

    const startTime = '2024-01-02T03:04:05.123456789Z';
    const timedOutputPath = join(directory, 'timed-otlp.json');
    const timed = runCli(
      directory,
      'otel',
      inputPath,
      '--head',
      head,
      '--start-time',
      startTime,
      '--output',
      timedOutputPath,
    );
    assert.equal(timed.status, 0, timed.stderr);
    const timedSpans = spansFrom(JSON.parse(readFileSync(timedOutputPath, 'utf8')));
    timedSpans.forEach((span, index) => {
      const expectedTime = (1704164645123456789n + BigInt(index) * 1000n).toString();
      assert.equal(span.startTimeUnixNano, expectedTime);
      assert.equal(span.endTimeUnixNano, expectedTime);
    });

    for (const [index, [startTime, baseTime]] of [
      ['2026-01-02T03:04Z', 1767323040000000000n],
      ['2026-01-02T03:04+05:30', 1767303240000000000n],
    ].entries()) {
      const minuteOutputPath = join(directory, `minute-${index}.json`);
      const minutePrecision = runCli(
        directory,
        'otel',
        inputPath,
        '--start-time',
        startTime,
        '--output',
        minuteOutputPath,
      );
      assert.equal(minutePrecision.status, 0, minutePrecision.stderr);
      const minuteSpans = spansFrom(JSON.parse(readFileSync(minuteOutputPath, 'utf8')));
      minuteSpans.forEach((span, spanIndex) => {
        const expectedTime = (baseTime + BigInt(spanIndex) * 1000n).toString();
        assert.equal(span.startTimeUnixNano, expectedTime);
        assert.equal(span.endTimeUnixNano, expectedTime);
      });
    }

    const invalidStartTime = runCli(
      directory,
      'otel',
      inputPath,
      '--start-time',
      '2024-02-30T03:04:05Z',
    );
    assert.equal(invalidStartTime.status, 2);
    assert.match(invalidStartTime.stderr, /--start-time must be a valid ISO-8601 date/);

    const preEpochStartTime = runCli(
      directory,
      'otel',
      inputPath,
      '--start-time',
      '1969-12-31T23:59:59Z',
    );
    assert.equal(preEpochStartTime.status, 2);

    const wrongHead = runCli(
      directory,
      'otel',
      inputPath,
      '--head',
      `sha256:${'0'.repeat(64)}`,
    );
    assert.equal(wrongHead.status, 2);
    assert.match(
      wrongHead.stderr,
      /records failed verification: final recordHash does not match expected head/,
    );

    const inputCollision = runCli(directory, 'otel', inputPath, '--output', inputPath);
    assert.equal(inputCollision.status, 2);
    assert.equal(inputCollision.stderr.trim(), '--output must not overwrite an input file');
    assert.equal(readFileSync(inputPath, 'utf8'), recordsText);

    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const signedPath = join(directory, 'signed.jsonl');
    const publicKeyPath = join(directory, 'public.pem');
    const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
    writeFileSync(signedPath, recordsFromResults(results, gateId, { privateKey }));
    writeFileSync(publicKeyPath, publicKeyPem);
    const keyCollision = runCli(
      directory,
      'otel',
      signedPath,
      '--public-key',
      publicKeyPath,
      '--output',
      publicKeyPath,
    );
    assert.equal(keyCollision.status, 2);
    assert.equal(keyCollision.stderr.trim(), '--output must not overwrite an input file');
    assert.equal(readFileSync(publicKeyPath, 'utf8'), publicKeyPem);

    const tamperedPath = join(directory, 'tampered.jsonl');
    const tamperedOutput = join(directory, 'tampered-otlp.json');
    const tampered = structuredClone(records);
    tampered[0].action.amountMinor += 1;
    writeFileSync(tamperedPath, toJsonl(tampered));
    const rejected = runCli(directory, 'otel', tamperedPath, '--output', tamperedOutput);
    assert.equal(rejected.status, 2);
    assert.match(rejected.stderr, /records failed verification: actionHash does not match action/);
    assert.equal(existsSync(tamperedOutput), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
