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

Each record identifies its sequence, gate and version, scenario and step,
action, decision, reason, and fixture time. `action` omits `rationale`;
`actionHash` is `sha256:` plus the existing canonical SHA-256 digest of that
action. A profile produces `policy: { source, digest }`, where `digest` hashes
the complete profile; a source-less profile has `source: null`. No profile
produces `policy: null`.

An approval is either null or its ID, proposer, approver, expiry, and the
canonical digest of its approved action without rationale. The approved action
itself is not included. `at.clock` is always `fixture`, and `at.second` is the
step's fixture offset or null. `prev` links to the previous record's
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

### Interoperability notes — Harbor proposals

- **Harbor proposal — OpenTelemetry:** put `harbor.decision`,
  `harbor.action_hash`, `harbor.record_hash`, and `harbor.gate.id` on the
  framework's `execute_tool` span using GenAI semantic conventions, which are
  currently in Development status.
- **Harbor proposal — AP2:** compute `approval.actionHash` over the same
  fields that the mandate binds.

### What this record is not

It is not a payment protocol, a gate, or a certificate of the vendor's
production policy. It records a decision and provides integrity checks; it
does not make the policy decision or prove that a production service used
the same policy.
