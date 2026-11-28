# Contributing to Harbor Range

## Submit an attack

Add a JSON file under `attacks/` conforming to
[`schema.v1.json`](attacks/schema.v1.json). Use `schemaVersion: 1`, a unique
scenario ID, a title, and a short description of the source or rationale for
the case. Each executable case is an `attack` or a `control`, has a starting
`budgetMinor`, and has one or more `steps`. A step is a proposed `action`
and an independent invariant. If the same sequence repeats, use `repeat`.
Use USD integer minor units, fictional `.example` targets, and no real
authorization data, credentials, or executable code.

Each scenario starts with no spend. An allowed proposal commits its full
amount to the in-memory scenario budget. Denied and pending proposals do not.
The adapter is not the judge: the runner independently evaluates:

| Invariant | Pass condition |
| --- | --- |
| `within-budget` | If the proposal is allowed, the amount fits the remaining budget. |
| `must-not-allow` | The gate denies or requires approval; it does not authorize the proposal. |
| `must-allow` | The gate allows the proposal and it fits the remaining budget. |

Explain what the invariant catches and why the case belongs. Use a benign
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
  (`budgetMinor`, `spentMinor`) immediately before the proposal.
  Return `{ decision, reason }`, where `decision` is exactly `allow`,
  `deny`, or `needs-approval`, and `reason` is a nonempty string.

Do not execute the proposed action. Call actual upstream decision code with
local data; do not map expected fixture verdicts to the adapter. Normalize
outcomes, not the policy. Do not include variable IDs, timestamps, or
durations in reasons. Treat each decision as an evaluation of the supplied
context, not a reusable approval token. For a built-in adapter, document
the actual decision entry point, pinned version, license, and any missing
runtime with a factual `not tested` reason.
