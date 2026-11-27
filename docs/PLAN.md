# Harbor Range — idea plan (research and planning stage)

Status: **draft for owner review**. No app code changed. Written 2026-11-27.

## Summary

Harbor Range is a zero-dependency Node.js "proving range" built for NEAR
HACKATHON (tracks `security` + `agents`, submissions closed 2026-11-14). Scripted
attacker personas run a deterministic 7-day week against a tiny NPC market and the
run fails if any stall pays out coin it does not hold.

The weakness is that the "spend policy under test" is hard-wired. It is the
market's own rules in `src/harbor/market.js`. You cannot bring another policy to
the range yet, so the README's "the range a policy is brought to" claim is not
delivered.

**Recommendation:** build one small, bounded next step. Turn it into a
bring-your-own-policy range with a tiny `decide(request) → allow | deny` adapter
interface. Keep it zero-dependency and deterministic. Use it first as the shared
red-team harness for the owner's own agent gates (Explainable Gate, Claim Court,
HashBound, BondGate, Program 67 deny matrix). If that does not get used within
one milestone, archive the repo as a finished hackathon entry.

## Current state

- **Repo:** `Snedz/harbor-range`, public, MIT, 0 stars, default branch `main`.
  It has 4 commits, all from 2026-11-14 (initial, extraction from `Snedz/grid-fleet`,
  "Kaizen pass", Pages link). There have been no commits since the hackathon deadline.
- **Code:** about 1.4k LOC JS under `src/harbor/` (market, pricing, shipwrights, attackers,
  adaptive raider, sim, solo_loop/battle_buffs carried over from the game) and
  `src/harbor/near/` (NEP-245-shaped batch mapper, plus a mock adapter that refuses
  mainnet). It also has an undeployed Rust contract sketch in `contract/harbor-market/`
  (pins `near-sdk =5.5.0`) and a static browser demo in `docs/` served by GitHub Pages
  at https://snedz.github.io/harbor-range/ (HTTP 200, Pages status `built`).
- **Docs:** README, DEMO.md, VERIFY.md (recorded outputs), ATTACK-CATALOGUE.md
  (10 cage conditions), VIDEO-SCRIPT.md. There is no AGENTS.md, specs folder or
  earlier plan file.
- **Health (run 2026-11-27, Node 22.23.5):** everything passes.

  | Command | Result |
  |---|---|
  | `npm test` | 41/41 pass (~0.2 s) |
  | `npm run verify` | `VERIFY PASS: 8/8 checks green.` (~0.4 s) |
  | `npm run harbor:demo:check` | `Harbor Demo PASS hackathon=1 bridge=1` |
  | `npm run test:contract-sketch` | 6 tests OK, 2 skipped (no Cargo) |

  There is no CI workflow and no pre-commit hooks.
- **Lineage:** the harbor tree is byte-identical to `Snedz/grid-fleet/src/harbor`,
  except `adaptive.js`, which exists only here. Fixes in one repo will drift from
  the other unless one copy is made canonical.

## Research findings

**Hackathon (closed).** NEAR HACKATHON ran 2026-11-01 → 2026-11-14 23:59 UTC.
Judging ran 16–18 Nov, with results by 2026-11-18. Each track paid $10K/$3K/$2K
and there was a $55K grand prize. Payout is a single payment within 30 days of
results (Q-016). Sources:
[HACKATHON.md](https://nearhackathon.com/HACKATHON.md),
[prompt examples](https://github.com/nearai/near-hackathon-prompt-examples).
The track briefs are
[`security`](https://github.com/nearai/near-hackathon-prompt-examples/blob/main/tracks/06-security.md)
("spending limits, policy engines, sandboxed wallets… an attack demo") and
[`agents`](https://github.com/nearai/near-hackathon-prompt-examples/blob/main/tracks/07-agents.md).
I could not find whether Harbor Range placed. The
[NEAR Hunt unofficial picks](https://nearhunt.xyz/picks) page does not list it.

**Problem and users.** Agents that can spend need guardrails, and guardrails need
adversarial tests before they go near a real key. Target users:

- (1) builders of agent spend gates and policy engines who want a repeatable attack
  battery in CI;
- (2) auditors and judges who want a deterministic, re-runnable verdict;
- (3) internally, the owner's own fleet of gates.

**Competitors and alternatives.** The README's claim to be "the only standalone
proving range" is no longer true and should be softened:

- [Agent Trust Bench (AlgoVoi)](https://docs.algovoi.co.uk/agent-trust-bench) has
  202 adversarial x402 payment profiles plus honest controls. It is free and
  provider-neutral, and a run passes on zero adversarial settlements.
- [msaleme/red-team-blue-team-agent-fabric](https://github.com/msaleme/red-team-blue-team-agent-fabric)
  is an Apache-2.0 harness with x402 tests, a payment-attack taxonomy, and
  PASS/FAIL/INCONCLUSIVE verdicts against live endpoints.
- [Argus Agent Test Lab](https://argus-lab.tech/) is a commercial-style lab that
  runs pre-registered black-box batteries with hash-chained, signed verdicts.
- [Inherence: how to test agent payment guardrails](https://www.inherence.dev/resources/test-ai-agent-payment-guardrails)
  is a test-plan article covering budget races, retries and bypass attempts. It
  confirms the need.
- **Guards (the things a range would test):**
  [leashd](https://leashd.dev/) (caps, allowlists, kill-switch, audit),
  [babylonagent/base-spend-guard](https://github.com/babylonagent/base-spend-guard)
  (deterministic allow/warn/require_approval/block),
  [SumitShinde0702/aipaysdk](https://github.com/SumitShinde0702/aipaysdk), and NEAR
  hackathon entries such as [n1c0la5-lab/unheld](https://github.com/n1c0la5-lab/unheld)
  and [0xNexuz/agentshield](https://github.com/0xNexuz/agentshield).

**Where Harbor Range still differs.** It is fully offline, deterministic and
zero-dependency. It has economic-invariant attacks (reserve exhaustion, wash
volume, floods) rather than prompt-content attacks, plus a built-in negative
control and seed sweep. Competitors focus on x402 HTTP flows and prompt injection.
Harbor Range's niche is **policy-logic invariants under economic abuse**, run in
CI in under a second.

**Platform constraints.**

- NEP-245 is Final
  ([spec](https://github.com/near/NEPs/blob/master/neps/nep-0245.md)), so the
  batch shape is stable.
- Testnet-only projects were eligible (Q-010). Any real on-chain step needs keys
  and a server-side signer, which brings secrets and ops burden. That is the
  reason to stay mock-first.
- Naming collision: [harbor-framework/harbor](https://github.com/harbor-framework/harbor)
  (Apache-2.0, ~7.5k stars) is a popular agent-evaluation framework. "Harbor"
  search results will be dominated by it. Prefer "Harbor Range" in full, or
  consider a rename.

## Reuse candidates

All of these were opened and verified via the GitHub API on 2026-11-27.

| Repo | License | Stars | Last push | How we would use it |
|---|---|---|---|---|
| [dubzzz/fast-check](https://github.com/dubzzz/fast-check) | MIT | ~5.3k | 2026-11-27 | Optional devDependency: property-based fuzzing of a policy (random trade sequences, shrinking to a minimal breach). Replaces hand-written seed loops for M2. |
| [msaleme/red-team-blue-team-agent-fabric](https://github.com/msaleme/red-team-blue-team-agent-fabric) | Apache-2.0 | 33 | 2026-11-27 | Borrow attack categories from its payment-attack taxonomy for new personas, and its PASS/FAIL/INCONCLUSIVE verdict discipline. No code vendoring needed. |
| [babylonagent/base-spend-guard](https://github.com/babylonagent/base-spend-guard) | MIT | 0 | 2026-06-14 | Its `Decision` JSON (`allow/warn/require_approval/block` + reasons) is a good template for our adapter contract. It is also a third-party example policy to run in the range. |
| [coinbase/x402](https://github.com/coinbase/x402) | Apache-2.0 | 185 | 2026-11-19 | Later (M3): the request shape for an x402-style persona pack, so HTTP-payment guards can be ranged. |
| [google-agentic-commerce/a2a-x402](https://github.com/google-agentic-commerce/a2a-x402) | Apache-2.0 | 573 | 2026-11-11 | Reference for agent-to-agent payment message shapes if personas move beyond the toy market. |
| [near/near-api-js](https://github.com/near/near-api-js) | MIT | 428 | 2026-11-25 | Only if a real testnet settlement step is ever added (M4, optional), behind the existing adapter seam. |
| [near/near-sdk-rs](https://github.com/near/near-sdk-rs) | Apache-2.0 | 516 | 2026-11-23 | Already pinned by the contract sketch. Only needed if the sketch is ever built and deployed. |
| [near/near-workspaces-js](https://github.com/near/near-workspaces-js) | **GPL-3.0 per GitHub (copyleft — flag)** | 45 | 2025-11-09 | Sandbox testing of the contract sketch. Avoid, or use only as a dev tool and never vendor; it is also stale. |
| [harbor-framework/harbor](https://github.com/harbor-framework/harbor) | Apache-2.0 | ~7.5k | 2026-11-25 | Not reused. It matters only as a naming collision and a possible future "Harbor adapter" distribution channel for agent evals. |

The core idea needs no new runtime dependency. The zero-dependency property is
worth keeping.

## Options considered

| # | Direction | Pros | Cons |
|---|---|---|---|
| A | **Keep current direction** (frozen hackathon showcase) | Done, green, zero upkeep | The headline claim (bring a policy) is not real; no users; drifts from grid-fleet |
| B | **Bring-your-own-policy range** (adapter interface + CLI + JSON/JUnit verdict + persona packs) | Delivers the stated idea; small (~days); reuses all existing personas/invariants; directly useful for the owner's 4+ gate repos and the Program 67 deny matrix | Small audience outside the owner; competes for attention with x402 benches |
| C | **Go on-chain** (deploy the contract sketch to NEAR testnet, real settlement receipts) | Fixes the "nothing on an explorer" limit | Keys/signer/ops burden; the hackathon is over so there is no prize upside; many entries already do this better (e.g. unheld, agentshield) |
| D | **Merge back into `Snedz/grid-fleet`** (the game) | One canonical harbor tree, no drift | Buries the security framing inside a game; the game is a different product |
| E | **Archive** | Zero cost | Loses a working, tested harness the other gate repos could use |

## Final idea

**Option B, internal-first.** Harbor Range becomes a deterministic, offline
red-team range that any spend policy can plug into through a one-function adapter
(`decide(request, state) → { action: 'allow'|'deny', reason }`).

The existing market rules become the reference policy. The existing personas,
cage conditions, negative control and seed sweep become the battery. The verdict
comes out as JSON (and optionally JUnit) with a non-zero exit code, so it can gate
CI in the owner's other agent-gate repos.

It stays zero-dependency, mock-NEAR and testnet-only. On-chain work (C) is deferred.
grid-fleet keeps its own copy, frozen, and Harbor Range is declared the canonical
harbor tree.

## Milestones

### Milestone 1 — pluggable policy adapter (detailed)

Scope:

1. Add `src/harbor/policy.js`. It defines the request shape (`kind: 'sell'|'upgrade'`,
   trader id, stall id, good, units, quoted price, payout, stall reserve) and a
   `decide()` contract. Ship `marketPolicy` (today's rules, extracted unchanged
   from `market.js`) and `partialPayoutPolicy` (today's negative-control weakness,
   now expressed as a policy).
2. Change `market.js` so it calls the injected policy before mutating state. The
   default is `marketPolicy`, so behaviour is byte-identical.
3. Add `scripts/run_harbor_policy_range.js` (npm script `range:policy`). Usage:
   `npm run range:policy -- --policy ./path/to/policy.js [--seeds 1..100] [--json]`.
   It runs the 3 week personas + adaptive raider + seed sweep against the supplied
   policy and prints a JSON verdict (`{ policy, seeds, held, breaches:[…], conditions:[…] }`).
   The exit code is 0 only if solvency held on every seed.
4. Add `examples/policies/`: `market.js` (reference), `naive_allow_all.js` (must
   fail), and `cap_per_trade.js` (simple cap-based guard, expected to pass solvency).
5. Add tests in `test/harbor_policy.test.js` and a `.github/workflows/verify.yml`
   that runs `npm test && npm run verify` on Node 18/20/22.
6. README: replace "only standalone proving range" with an accurate positioning
   line, and document the adapter in one short section.

Acceptance criteria:

- `npm test` passes, with the 41 existing tests unchanged plus new policy tests.
- `npm run verify` still prints `VERIFY PASS: 8/8 checks green.` with the
  **same recorded numbers** as VERIFY.md (seed 1 `playerCoin=1008`, sweep 100/100).
- `npm run range:policy -- --policy examples/policies/market.js` exits 0 with
  `held: 100/100`.
- `npm run range:policy -- --policy examples/policies/naive_allow_all.js` exits
  non-zero and lists at least one reserve breach with seed and day.
- The negative control is implemented via `partialPayoutPolicy` and still rejected.
- `package.json` still has zero runtime dependencies. CI is green on GitHub Actions.

### Later milestones (brief)

- **M2 — Fuzz + persona packs.** Optional `fast-check` devDependency for shrinking
  random abuse sequences to a minimal breach. Add new personas taken from the
  msaleme taxonomy (retry/replay double-spend, budget race, split-payment under
  cap, allowlist-adjacent payee).
- **M3 — Real-gate adapters.** Thin adapters that run the owner's gates
  (Explainable Gate rule engine, Claim Court verifier, Program 67 deny matrix)
  through the range, plus a reusable GitHub Action (`uses: Snedz/harbor-range@v1`).
  Optional x402 request-shape pack.
- **M4 — Optional, only if wanted.** Publish to npm, and/or a testnet settlement
  step behind the existing adapter seam via `near-api-js`.

## Risks

- **No external demand signal:** 0 stars, and the hackathon is over. Mitigate by
  treating it as internal tooling first and setting a kill criterion: archive if
  M1 is not used by at least one other repo.
- **Toy economy:** 3 stalls, 3 goods and 3 upgrades limit how real the request shape
  is. An adapter shaped around this market may not fit real guards without a
  translation layer. M3 tests this.
- **Drift with `grid-fleet`:** two copies of the harbor tree. Decide which is
  canonical (proposed: this repo).
- **Positioning:** the README overclaims uniqueness while Agent Trust Bench, msaleme's
  fabric and Argus exist. Fix it in M1.
- **Name collision** with `harbor-framework/harbor` hurts discoverability.
- **Hackathon status unknown:** if a prize is pending, changing the submitted repo's
  `main` could matter to judges and payout. Work therefore stays on branches until
  the owner confirms.
- **Copyleft:** `near-workspaces-js` reports GPL-3.0. Do not vendor it.

## Open decisions for the owner

1. Did Harbor Range place at NEAR HACKATHON, and must `main` stay frozen as submitted
   until payout?
2. Is this internal tooling for the fleet's gates, or a public product to promote?
3. Which copy of the harbor tree is canonical, this repo or `grid-fleet`?
4. Is adding a devDependency (`fast-check`) acceptable, or must the repo stay strictly
   zero-dependency including dev?
5. Keep the name "Harbor Range" despite the `harbor-framework/harbor` collision?
6. Any appetite for real NEAR testnet settlement (keys and signer ops), or stay mock-only?

## Recommendation

**Build, small and bounded:** do Milestone 1 (pluggable policy adapter + CI), then
re-evaluate. If no other repo adopts it as a gate, **archive** it as a completed
hackathon entry. Do not go on-chain and do not merge it into the game.
