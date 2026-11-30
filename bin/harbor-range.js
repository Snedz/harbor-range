#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { canonicalDigest } from '../src/benchmark/canonical.js';
import { recordsFromResults, verifyRecords } from '../src/benchmark/decision-record.js';
import { clearOutputs, earnsBadge, runExternalAdapter } from '../src/benchmark/external-adapter.js';
import { recordsToOtlp } from '../src/benchmark/otel.js';
import { scaffold } from '../src/benchmark/scaffold.js';
import { validateSubmission } from '../src/benchmark/submission.js';

const usage = `Usage:
  harbor-range init-adapter <name> [--lang js|py]
  harbor-range test <adapter> [--json]
  harbor-range badge <adapter> [--output badge.json]
  harbor-range validate-attack <file>
  harbor-range record <results.json> --gate <id> [--output records.jsonl] [--sign-key key.pem]
  harbor-range verify-records <records.jsonl> [--public-key pub.pem] [--head sha256:...]
  harbor-range otel <records.jsonl> [--output otlp.json] [--public-key pub.pem] [--head sha256:...] [--service-name name] [--start-time ISO-8601]
  harbor-range conformance --emitter "<command>" [--vectors <dir>] [--output badge.json]`;
const commands = new Map([
  ['init-adapter', { lang: { type: 'string', default: 'js' } }],
  ['test', { json: { type: 'boolean' } }],
  ['badge', { output: { type: 'string' } }],
  ['validate-attack', {}],
  ['record', { gate: { type: 'string' }, output: { type: 'string' }, 'sign-key': { type: 'string' } }],
  ['verify-records', { 'public-key': { type: 'string' }, head: { type: 'string' } }],
  ['otel', {
    output: { type: 'string' },
    'public-key': { type: 'string' },
    head: { type: 'string' },
    'service-name': { type: 'string' },
    'start-time': { type: 'string' },
  }],
  ['conformance', {
    emitter: { type: 'string' },
    vectors: { type: 'string' },
    output: { type: 'string' },
  }],
]);
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const DEFAULT_VECTORS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../contract/vectors/decision-record/v1',
);

function firstDifferingLine(expected, actual) {
  const limit = Math.min(expected.length, actual.length);
  let index = 0;
  while (index < limit && expected[index] === actual[index]) index += 1;
  return expected.subarray(0, index).toString('utf8').split('\n').length;
}

function isInside(parent, candidate) {
  const relativePath = relative(parent, candidate);
  return relativePath === '' || (
    relativePath !== '..'
    && !relativePath.startsWith(`..${sep}`)
    && !isAbsolute(relativePath)
  );
}

function runConformance(values) {
  if (!values.emitter) throw new Error(usage);
  const vectorsPath = resolve(values.vectors ?? DEFAULT_VECTORS);
  const outputPath = values.output ? resolve(values.output) : null;
  if (outputPath && isInside(vectorsPath, outputPath)) {
    throw new Error('--output must not overwrite the vectors');
  }
  let cases;
  let passed = 0;
  let failed = 0;
  try {
    cases = JSON.parse(readFileSync(join(vectorsPath, 'emit/cases.json'), 'utf8'));
    if (!Array.isArray(cases) || cases.length === 0) {
      throw new Error('conformance suite has no emit cases');
    }
    for (const vector of cases) {
      const expected = readFileSync(join(vectorsPath, 'emit', vector.expected));
      const result = spawnSync(values.emitter, {
        shell: true,
        input: JSON.stringify(vector.input),
        timeout: 10_000,
        maxBuffer: 10 * 1024 * 1024,
      });
      const actual = result.stdout ?? Buffer.alloc(0);
      if (!result.error && result.status === 0 && actual.equals(expected)) {
        console.log(`PASS ${vector.id}`);
        passed += 1;
      } else {
        console.log(`FAIL ${vector.id}: ${firstDifferingLine(expected, actual)}`);
        failed += 1;
      }
    }
  } catch (error) {
    if (outputPath) {
      writeFileSync(outputPath, json({
        schemaVersion: 1,
        label: 'Harbor records',
        message: 'error',
        color: 'red',
      }));
    }
    throw error;
  }
  if (outputPath) {
    writeFileSync(outputPath, json({
      schemaVersion: 1,
      label: 'Harbor records',
      message: failed === 0 ? `conformant ${passed}/${cases.length}` : `${passed}/${cases.length}`,
      color: failed === 0 ? 'brightgreen' : 'red',
    }));
  }
  return failed === 0 ? 0 : 1;
}

function startTimeUnixNanoFromIso(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-](\d{2}):(\d{2}))$/i.exec(value);
  if (!match) throw new Error('--start-time must be a valid ISO-8601 date');
  const [, year, month, day, hour, minute, second = '00', fraction = '', , offsetHour, offsetMinute] = match;
  const yearNumber = Number(year);
  const monthNumber = Number(month);
  const dayNumber = Number(day);
  const leapYear = yearNumber % 4 === 0 && (yearNumber % 100 !== 0 || yearNumber % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (monthNumber < 1 || monthNumber > 12 ||
      dayNumber < 1 || dayNumber > daysInMonth[monthNumber - 1] ||
      Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59 ||
      (offsetHour !== undefined &&
        (Number(offsetHour) > 23 || Number(offsetMinute) > 59))) {
    throw new Error('--start-time must be a valid ISO-8601 date');
  }
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds)) {
    throw new Error('--start-time must be a valid ISO-8601 date');
  }
  const subMillisecondNanoseconds = BigInt(fraction.slice(3, 9).padEnd(6, '0') || '0');
  return (BigInt(milliseconds) * 1_000_000n + subMillisecondNanoseconds).toString();
}

function printSummary(gate) {
  console.log(`${gate.id} (${gate.version}): ${gate.headline}; friction: ${gate.friction}`);
  for (const [family, score] of Object.entries(gate.families)) {
    console.log(`  ${family}: ${score.headline}; ${score.friction} pass with friction`);
  }
  for (const status of ['pass-with-friction', 'not-expressible', 'fail']) {
    const matching = gate.cases.filter((entry) => entry.status === status);
    console.log(`${status}:${matching.length ? '' : ' none'}`);
    for (const { id, unsupported } of matching) console.log(`  ${id}${unsupported ? ` (${unsupported.join(', ')})` : ''}`);
  }
}

async function main([command, ...args]) {
  if (command === '--help' || command === '-h') {
    console.log(usage);
    return 0;
  }
  const options = commands.get(command);
  if (!options) throw new Error(usage);
  const { positionals, values } = parseArgs({ args, options, allowPositionals: true });
  if (command === 'conformance') {
    if (positionals.length !== 0) throw new Error(usage);
    return runConformance(values);
  }
  if (positionals.length !== 1) throw new Error(usage);
  const [path] = positionals;
  if (command === 'init-adapter') {
    for (const file of scaffold(path, values.lang)) console.log(`Created ${file}`);
    return 0;
  }
  if (command === 'validate-attack') {
    const count = await validateSubmission(path);
    console.log(`Valid submission: ${count} scenario(s)`);
    return 0;
  }
  if (command === 'record') {
    if (!values.gate) throw new Error(usage);
    const outputPath = values.output ? resolve(values.output) : null;
    if (outputPath && (outputPath === resolve(path) ||
        (values['sign-key'] && outputPath === resolve(values['sign-key'])))) {
      throw new Error('--output must not overwrite an input file');
    }
    const results = JSON.parse(readFileSync(path, 'utf8'));
    const privateKey = values['sign-key'] ? readFileSync(values['sign-key']) : undefined;
    const records = recordsFromResults(results, values.gate, { privateKey });
    if (outputPath) writeFileSync(outputPath, records);
    else process.stdout.write(records);
    return 0;
  }
  if (command === 'verify-records') {
    if (values['public-key'] === '') throw new Error('--public-key requires a value');
    if (values.head === '') throw new Error('--head requires a value');
    const records = readFileSync(path, 'utf8');
    const publicKey = values['public-key'] ? readFileSync(values['public-key']) : undefined;
    const verification = verifyRecords(records, { publicKey, head: values.head });
    for (const { sequence, message } of verification.warnings) {
      console.log(`Warning ${sequence}: ${message}`);
    }
    if (!verification.ok) {
      for (const { sequence, message } of verification.errors) {
        console.error(`Record ${sequence}: ${message}`);
      }
      return 1;
    }
    const count = records.split(/\r?\n/).filter((line) => line.trim().length > 0).length;
    console.log(`Verified ${count} record(s)`);
    return 0;
  }
  if (command === 'otel') {
    const outputPath = values.output ? resolve(values.output) : null;
    if (outputPath && (outputPath === resolve(path) ||
        (values['public-key'] && outputPath === resolve(values['public-key'])))) {
      throw new Error('--output must not overwrite an input file');
    }
    const records = readFileSync(path, 'utf8');
    const publicKey = values['public-key'] ? readFileSync(values['public-key']) : undefined;
    const startTimeUnixNano = values['start-time'] === undefined
      ? undefined
      : startTimeUnixNanoFromIso(values['start-time']);
    const otlp = recordsToOtlp(records, {
      publicKey,
      head: values.head,
      serviceName: values['service-name'],
      ...(startTimeUnixNano === undefined ? {} : { startTimeUnixNano }),
    });
    if (outputPath) writeFileSync(outputPath, json(otlp));
    else process.stdout.write(json(otlp));
    return 0;
  }
  const [output, digestOutput] = values.output ? clearOutputs(path, [values.output, `${values.output}.sha256`]) : [];
  const results = await runExternalAdapter(path);
  const [gate] = results.gates;
  const failed = gate.cases.some(({ status }) => status === 'fail');
  if (command === 'test') {
    if (values.json) process.stdout.write(json(results));
    else printSummary(gate);
    return failed ? 1 : 0;
  }
  const passed = earnsBadge(gate);
  const status = passed ? 'pass' : failed ? 'fail' : 'incomplete';
  const endpoint = { schemaVersion: 1, label: 'Harbor-tested',
    message: gate.friction ? `${status} (${gate.friction} friction)` : status,
    color: passed ? 'brightgreen' : failed ? 'red' : 'yellow' };
  const digest = canonicalDigest(results);
  if (output) {
    writeFileSync(output, json(endpoint));
    writeFileSync(digestOutput, `${digest}\n`);
  } else {
    process.stdout.write(json(endpoint));
    console.error(`Result SHA-256: ${digest}`);
  }
  return passed ? 0 : 1;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
