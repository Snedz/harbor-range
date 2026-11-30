# Leaderboard methodology

Harbor configured each gate; results measure the gate under the published profile, not the vendor's production policy.

## Profiles

The [v3 scenario catalogue](../attacks/harbor-v3.json) declares the reference
policy, synthetic proposals, and rule family. The [profiles](../src/benchmark/profiles/)
map exercised rules to an exact upstream revision or release, with a citation
and any input restrictions. The bridge translates fixture inputs and invokes
native decision code. A gate uses one published mapping and fixed profile
settings across scenarios; a mapping may translate that scenario's
reference policy into native parameters, but must not select a different
profile to improve an individual score. Harbor can supply trusted inputs such as prior spend
or a fixture clock; it does not score a Harbor callback that implements the
rule as if the vendor had implemented it. The judge evaluates the result
independently. No payment or tool side effect is performed.

## Reference baselines

These engines run a policy Harbor wrote in their native language, with trusted inputs Harbor computes. They show the reference policy can be enforced by a general-purpose engine. They are not ranked with agent gates and do not show that the engine ships these defenses.

## Scores

- **Pass / fail:** all exercised rules are expressible; native decisions satisfy
  or violate the reference invariants. Denial of a must-allow proposal remains
  a failure.
- **Pass with friction (`pass-with-friction`):** an otherwise passing must-allow
  control receives `needs-approval` instead of `allow` on at least one must-allow
  step. That is a hold, not a denial or a real execution. The runner simulates
  granting approval in the fixture ledger so later steps still exercise the
  intended setup. Evidence keeps the actual `needs-approval` decision and
  records `simulatedApproval: true`; this does not test the gate's approval flow.
  The control counts as a pass and once in the **Friction** column and its
  family's count, regardless of how many steps ask for approval. Holds on
  attack steps or on steps where policy requires a block do not commit or
  count as friction.
- **Not-expressible:** at least one exercised rule has no faithful native
  mapping for this profile and these inputs. This case is outside the score
  denominator, even if another rule would block the proposal. A native approval
  hold on a must-allow proposal does not by itself make the control unexpressible.
- **Not-tested:** the pinned gate was not run, for example because it needs
  credentials or no reusable implementation was available.

Both the headline and the family scores use the same expressible-only
denominator. Repeat fixtures execute sequentially; a duplicate-payment case
does not establish concurrent-worker safety.

## Submit a profile correction

Open a PR against Harbor Range with the profile and any necessary adapter
changes. Cite the pinned native entry point, explain the fixture-to-gate
mapping and its limits, and include the version and license. Add a deterministic
regression test for changed behavior and regenerate both leaderboard artifacts.
Run `npm test`, `npm run verify`, and the documented leaderboard setup, then
include a focused reproduction such as
`npm run leaderboard -- --gate google-ap2 --case iron_flooder` in the PR.
