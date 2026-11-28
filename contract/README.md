# Harbor Market contract (NEP-245 sketch)

Testnet-only settlement ledger for Grid Fleet Harbor Market. The browser game keeps using the mock adapter until live keys are injected from the environment (never committed).

`record_settlement` accepts JSON from `serializeHarborSettlementPayload()` in `src/harbor/near/nep245.js` (version `1`, `ft_transfer` rows) and credits shipwright balances on-chain in this sketch.

## Build (local)

Requires **Rust 1.85+** and Cargo that supports the `near-sdk` 5.5 lockfile (VM snapshots may be older; build on a current toolchain before deploy).

```
rustup target add wasm32-unknown-unknown
cd contract/harbor-market
cargo test
cargo build --target wasm32-unknown-unknown --release
```

Wasm artifact: `target/wasm32-unknown-unknown/release/harbor_market.wasm`

## Deploy (testnet, founder/bot with env keys)

```
export NEAR_ENV=testnet
export NEAR_CONTRACT_ID=harbor-market.<your-account>.testnet
export NEAR_OWNER_ID=<your-account>.testnet
# NEAR CLI reads ~/.near-credentials or NEAR_PRIVATE_KEY — never commit keys.
./scripts/deploy_harbor_testnet.sh
```

Document the deployed `NEAR_CONTRACT_ID` in your run notes; do not paste private keys.

## Harbor decision record v1

`decision-record.v1.json` defines a JSON Schema 2020-12 record for one gate
decision about one proposed action. Records are JSONL: one canonical JSON
object per line, in order, with a trailing newline. The schema rejects
additional properties at every record-object level.

Each record identifies its sequence, gate and version, optional scenario and
step, action, decision, reason, and clock. `action` omits `rationale`;
`actionHash` is `sha256:` plus the existing canonical SHA-256 digest of that
action. A profile produces `policy: { source, digest }`, where `digest` hashes
the complete profile; a source-less profile has `source: null`. No profile
produces `policy: null`.

An approval is either null or its ID, proposer, approver, expiry, and the
canonical digest of its approved action without rationale. The approved action
itself is not included. Harbor-run records stay `clock: "fixture"`; `at.second`
is the step's fixture offset or null. Live gate records use `clock: "wall"`,
`second: null`, and `unixMs`. `prev` links to the previous record's
`recordHash`; the first record has `prev: null`. `recordHash` is the canonical
digest of the record without `recordHash` or `signature`.

Records are derived from published results without running gates: cases and
steps retain their results order, cases without steps are skipped, and
sequence numbers count from zero across the gate. A gate that is not tested
or has no recorded steps has no decision record. `harbor-range record`
emits unsigned records by default. With `--sign-key`, it signs the UTF-8
`recordHash` string using Ed25519; `keyId` is the SHA-256 digest of the public
key's SPKI DER encoding, and `value` is base64url.

Verify integrity from the repository root:

```sh
harbor-range verify-records leaderboard/records/microsoft-agent-governance.jsonl
harbor-range verify-records records.jsonl --public-key public.pem
```

Verification checks the schema, action hashes, record hashes, sequence and
chain. Supplying a public key also verifies signatures and requires each
record to be signed. Without a public key, a signature is not authenticated.
An allowed action whose hash differs from its approval is reported as a
warning: it is a policy finding, not evidence of tampering.

The chain alone cannot detect a dropped tail: a valid prefix still chains.
Use a trusted expected head to detect truncation. The published
`leaderboard/records/index.json` maps each gate to its record count and final
hash:

```sh
head=$(node -p "require('./leaderboard/records/index.json')['microsoft-agent-governance'].head")
harbor-range verify-records leaderboard/records/microsoft-agent-governance.jsonl --head "$head"
```

To derive a file from results:

```sh
harbor-range record leaderboard/results.json --gate microsoft-agent-governance \
  --output records.jsonl
harbor-range record leaderboard/results.json --gate microsoft-agent-governance \
  --sign-key private.pem --output signed-records.jsonl
```

## Conformance

Run `harbor-range conformance --emitter "<command>"` against the
[decision-record v1 vectors](vectors/decision-record/v1/README.md). `--output
badge.json` writes a Shields endpoint JSON document that can be hosted:

```sh
harbor-range conformance --emitter "node contract/emit/conformance-emitter.js" --output badge.json
```

```md
![Harbor records](https://img.shields.io/endpoint?url=https%3A%2F%2Fexample.org%2Fbadge.json)
```

## Records conformance in CI

Use the reusable action to check an emitter against the byte-level vectors
and optionally verify a JSONL record file:

```yaml
steps:
  - uses: actions/checkout@v4
  - uses: Snedz/harbor-range/conformance@<ref>
    with:
      emitter: node contract/emit/conformance-emitter.js
      records: leaderboard/records/microsoft-agent-governance.jsonl
      output: harbor-records.json
```

Set `public-key` for signed records and `head` when checking against a
trusted final hash.

![Harbor records conformance](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FSnedz%2Fharbor-range%2Fmain%2Fconformance%2Fbadge.json)

This badge certifies byte-level format conformance only; it does not certify or measure gate quality.

## Emitting records from your gate

Copy `contract/emit/harbor-record.js` or `contract/emit/harbor_record.py` into
your gate; neither helper needs to be published as a package. The JavaScript
helper uses only Node's built-in crypto module. The Python helper uses the
standard library and imports `cryptography` only when signing.

JavaScript:

```js
import { createRecorder } from './harbor-record.js';
import * as fs from 'node:fs';
const path = 'records.jsonl';
const recorder = createRecorder({ gate: { id: 'vendor-gate', version: '1' }, resume: fs.existsSync(path) ? fs.readFileSync(path, 'utf8') : '' });
const line = recorder.record({
  action: { kind: 'payout', amountMinor: 500, currency: 'USD', target: 'merchant.vendor.test' },
  decision: 'allow', reason: 'within policy',
});
fs.appendFileSync(path, line, { mode: 0o600 });
console.log(`head=${recorder.head} count=${recorder.count}`);
```

Python:

```python
import os
from pathlib import Path
from harbor_record import Recorder
path = Path("records.jsonl")
resume = path.read_text(encoding="utf-8") if path.exists() else ""
recorder = Recorder("vendor-gate", "1", resume=resume)
line = recorder.record({"kind": "payout", "amountMinor": 500, "currency": "USD", "target": "merchant.vendor.test"}, "allow", "within policy")
fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
with os.fdopen(fd, "a", encoding="utf-8") as records:
    records.write(line)
print(f"head={recorder.head} count={recorder.count}")
```

These logs contain amounts and targets; protect them as sensitive data.

Live emitters use a wall clock and `scenario: null`. `action.target` is a
1–256 character string with no ASCII control characters; vendor-specific
identifiers are allowed. Harbor-run records produced by `harbor-range record`
remain fixture-clocked.

## OpenTelemetry export

`harbor-range otel` verifies a decision-record JSONL file before converting it
to an OTLP/HTTP JSON `ExportTraceServiceRequest`. Pass `--head` from the trusted
record index and, for signed records, `--public-key`:

```sh
harbor-range otel records.jsonl --head sha256:... --output otlp.json
curl -X POST -H 'Content-Type: application/json' --data @otlp.json http://localhost:4318/v1/traces
```

The default timestamps are both `"0"` for deterministic output. Collectors
such as Jaeger that search by time need `--start-time`; it accepts an ISO-8601
date, and each record's span advances by 1,000 nanoseconds from that base:

```sh
harbor-range otel records.jsonl --head sha256:... --start-time 2026-01-02T03:04:05Z --output otlp.json
```

The export contains one `execute_tool <action.kind>` internal span per record,
in sequence order. The mapping is:

| Decision record | OTLP JSON |
|---|---|
| `serviceName` (default `harbor-range`) | Resource attribute `service.name` |
| Package name and version | Instrumentation scope `harbor-range` and package version |
| `action.kind` | Span name suffix and `gen_ai.tool.name` |
| `gen_ai.operation.name` | `execute_tool` |
| `schema`, `sequence`, `gate.id`, `gate.version` | `harbor.schema`, `harbor.sequence`, `harbor.gate.id`, `harbor.gate.version` |
| `policy.digest`, non-null `policy.source` | `harbor.policy.digest`, `harbor.policy.source` |
| Non-null `scenario.id`, `scenario.step` | `harbor.scenario.id`, `harbor.scenario.step` |
| `decision`, `reason` | `harbor.decision`, `harbor.reason` |
| `actionHash`, `recordHash`, non-null `prev` | `harbor.action_hash`, `harbor.record_hash`, `harbor.prev` |
| Non-null `approval.actionHash` | `harbor.approval.action_hash` |
| Non-null `signature.keyId` | `harbor.signature.key_id` |
| Signed record | Boolean `harbor.signature.verified` |
| Non-null `at.second` | Integer attribute `harbor.at.second` |
| Non-null `at.unixMs` | Integer attribute `harbor.at.unix_ms` |

Span IDs are the first 16 hex characters of each record hash. Each span after
sequence zero uses the previous span ID as its parent. The trace ID is the
first 32 hex characters of SHA-256 over `<gate.id>\n<last recordHash>`, so
identical records produce an identical trace. Record fixture times contain no
wall-clock time; the fixture offset is emitted only as `harbor.at.second`. A
deny is a decision, not an error, so the OTLP status is unset. Fixture records
emit their fixture offset as `harbor.at.second`; wall-clock records include
`harbor.at.unix_ms`.

Action amount, currency, and target are deliberately omitted from telemetry,
which may be less protected than the record file; the action hash binds those
fields and the source record retains them. GenAI semantic conventions are in
Development status, so the `gen_ai.*` names may change.

The signer key ID is emitted for every signed record, but it is only a claim
unless a matching `--public-key` is supplied. The `harbor.signature.verified`
boolean is true when that key verifies the records and false when no key was
supplied.

### AP2 interoperability note

Harbor proposal: compute `approval.actionHash` over the same fields that the
mandate binds.

### What this record is not

It is not a payment protocol, a gate, or a certificate of the vendor's
production policy. It records a decision and provides integrity checks; it
does not make the policy decision or prove that a production service used
the same policy.
