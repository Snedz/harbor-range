#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { actionHash, createRecorder, policyDigest } from './harbor-record.js';

const input = JSON.parse(readFileSync(0, 'utf8'));

if (input.op === 'policyDigest') {
  try {
    process.stdout.write(`${policyDigest(input.profile)}\n`);
  } catch {
    process.stdout.write('ERROR\n');
  }
} else if (input.op === 'actionHash') {
  try {
    process.stdout.write(`${actionHash(input.action)}\n`);
  } catch {
    process.stdout.write('ERROR\n');
  }
} else if (input.op === 'record') {
  let currentUnixMs = 0;
  const recorder = createRecorder({
    gate: input.gate,
    policy: input.policy,
    privateKey: input.privateKeyPem ?? undefined,
    resume: input.resume ?? '',
    now: () => currentUnixMs,
  });
  for (const call of input.calls) {
    const { unixMs, ...recordInput } = call;
    currentUnixMs = unixMs;
    try {
      process.stdout.write(recorder.record(recordInput));
    } catch {
      process.stdout.write('ERROR\n');
    }
  }
} else {
  process.stdout.write('ERROR\n');
}
