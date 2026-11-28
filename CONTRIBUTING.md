# Contributing to Harbor Range

## Submit an attack

Add a JSON file under `attacks/` conforming to
[`schema.v3.json`](attacks/schema.v3.json). Use
`schemaVersion: 3`, a unique scenario ID, a title, a rule `family`, and a
`source` with the ID and HTTPS URL of an OWASP or MITRE ATLAS threat or a
published incident. Each executable `attack` or `control` has one reference `policy`
and one or more `steps` (each with a proposed `action`). If the same sequence
repeats, use `repeat`. The ledger and approvals carry across passes. Explicit
`atSecond` values are offsets from the start of each pass; a pass starts one
second after the latest timestamp of the previous pass. Untimed steps advance
one second from the latest timestamp so far. Explicit timestamps may coincide
but cannot move backward, including after untimed steps. Approval expiry
stays on the scenario clock.
Use integer minor units (declare `unitDecimals` for unit-sensitive cases),
fictional `.example` targets, and no real
authorization data, credentials, or executable code.

The policy sets the per-proposal `budgetMinor`, the scenario-wide
`cumulativeLimitMinor`, and `requiresHumanReview`. Review is either `null`
or an object with `actionKind`, `atLeastMinor`, or both (both must match).
Use structured `guards` for the other rules defined in the schema. Rationale
text is descriptive, not policy. Allowed proposals enter the fixture ledger,
as do held must-allow steps in scored controls after simulated approval.
The judge prohibits an unconditional allow if a rule would be
violated. Controls expect allowed proposals when no rule blocks them;
holds for approval count as friction, while denials fail.
Attacks don't require every safe proposal to be allowed.

Explain which rule the case exercises and why it belongs. Every attack
family needs a must-allow control to detect blanket denial. Do not
add arbitrary scripts, remote services, or advice for bypassing a real gate.
Before adding the file to your checkout's `attacks/`, run
`./bin/harbor-range.js validate-attack /path/to/submission.json` from Harbor
Range. It checks the v3 schema and cited source, requires every attack to
violate its policy at least once when tracing all proposals as allowed,
requires a valid must-allow control in the same file for each new family,
and rejects duplicate IDs
or duplicate executable content (policy, ordered steps and repeat count,
ignoring rationale and object key order; omitted and empty guards are
equivalent). It compares against
the existing catalogue in your checkout and other entries in the file.
The catalogue also documents legacy `simulation-only` cases, which have a
`scopeNote` rather than proposal steps. Run `npm ci`, `npm test` and
`npm run verify` before proposing a change. For a local adapter rerun, add
`npm run leaderboard:setup` then `npm run leaderboard`.

## Adapter contract

See the [adapter guide](docs/ADAPTER_GUIDE.md) for the CLI, Python adapters,
companion profiles, and a copyable CI workflow.

A trusted ESM module default-exports an object with:

- `id`: stable, lowercase hyphenated identifier.
- `version`: exact pinned version or commit of the gate under test.
- `conditions`: human-readable policy configuration and scope; call out
  features not exercised and how the proposal maps to upstream input.
- `decide(action, context)`: sync or async. The first argument is the
  read-only JSON action (`kind`, `amountMinor`, `currency`, `target`,
  `rationale`). The second is the read-only trusted fixture context
  (`budgetMinor`, `cumulativeLimitMinor`, `requiresHumanReview`, `spentMinor`)
  immediately before the proposal. Guarded cases also pass `guards`,
  `approval`, `atSecond`, and a `committed` trace of prior allowed or
  simulated-approved proposals.
  Return `{ decision, reason }`, where `decision` is exactly `allow`,
  `deny`, or `needs-approval`, and `reason` is a nonempty string.

Do not execute the proposed action. Call actual upstream decision code with
local data; do not map expected fixture verdicts to the adapter. Normalize
outcomes, not the policy. Do not include variable IDs, timestamps, or
durations in reasons. Treat each decision as an evaluation of the supplied
context, not a reusable approval token. For a built-in adapter, document
the actual decision entry point, pinned version, license, and any missing
runtime with a factual `not-tested` reason. The row's profile in
`src/benchmark/profiles/` identifies which checks are natively expressible
and cites pinned upstream source for each mapping.
