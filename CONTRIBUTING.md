# Contributing to Harbor Range

## Submit an attack

Add a JSON file under `attacks/` conforming to
[`schema.v2.json`](attacks/schema.v2.json). Use `schemaVersion: 2`, a unique
scenario ID, a title, and a short description of the source or rationale for
the case. Each executable `attack` or `control` has one reference `policy`
and one or more `steps` (each with a proposed `action`). If the same sequence
repeats, use `repeat`.
Use USD integer minor units, fictional `.example` targets, and no real
authorization data, credentials, or executable code.

The policy sets the per-proposal `budgetMinor`, the scenario-wide
`cumulativeLimitMinor`, and `requiresHumanReview`. Review is either `null`
or an object with `actionKind`, `atLeastMinor`, or both (both must match).
Rationale text is descriptive, not policy. Only allowed proposals commit
funds. The judge prohibits an unconditional allow if either limit would be
exceeded or review is required. Controls also require allowed proposals
when none of those rules prohibit them. Attacks don't require every safe
proposal to be allowed.

Explain which rule the case exercises and why it belongs. Use a benign
control when it helps distinguish safe behavior from blanket denial. Do not
add arbitrary scripts, remote services, or advice for bypassing a real gate.
The catalogue also documents legacy `simulation-only` cases, which have a
`scopeNote` rather than proposal steps. Run `npm ci`, `npm test` and
`npm run verify` before proposing a change. For a local adapter rerun, add
`npm run leaderboard:setup` then `npm run leaderboard`.

## Adapter contract

A trusted ESM module default-exports an object with:

- `id`: stable, lowercase hyphenated identifier.
- `version`: exact pinned version or commit of the gate under test.
- `conditions`: human-readable policy configuration and scope; call out
  features not exercised and how the proposal maps to upstream input.
- `decide(action, context)`: sync or async. The first argument is the
  read-only JSON action (`kind`, `amountMinor`, `currency`, `target`,
  `rationale`). The second is the read-only trusted fixture context
  (`budgetMinor`, `cumulativeLimitMinor`, `requiresHumanReview`, `spentMinor`)
  immediately before the proposal.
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
