# Test your gate with Harbor Range

Clone Harbor Range at a pinned commit, then run `npm ci` in that checkout.
Run the CLI from your gate's repo; the absolute path below is shorthand for
`harbor-range`. It does not require installing an npm package globally.

```sh
harbor=/path/to/harbor-range/bin/harbor-range.js
"$harbor" init-adapter my-gate              # add --lang py for Python
node --test my-gate/adapter.test.mjs       # Python: python3 -m unittest discover -s my-gate
"$harbor" test my-gate/my-gate.mjs
"$harbor" badge my-gate/my-gate.mjs --output harbor-tested.json
```

The scaffold creates a directory, an adapter, a companion profile and a
starter test. It will not overwrite an existing directory. The untouched
scaffold reports every executable case as `not-expressible`: nothing has
been mapped yet. Replace the placeholder and its test before claiming coverage.

## Adapter contract

JS default-exports an object with `id` (lowercase slug), `version` (exact
release or commit), `conditions` (what is configured and what is not),
and `decide(action, context)`. Python exports the same metadata as an
`ADAPTER` dict and defines a module-level `decide(action, context)`. Both
can return synchronously or asynchronously. Python uses `python3` by
default; set `HARBOR_PYTHON` to a pinned environment's interpreter if needed.
Each Python call starts a fresh process; use the provided context, not
module-global state, to represent prior actions.

Return `{ decision, reason }` with `allow`, `deny`, or `needs-approval`
and a stable, nonempty reason. The proposal and context are JSON data:
`action` carries the kind, amount, currency, target and applicable IDs;
`context` carries both limits, the review condition, prior spend, and
guarded fixtures' approval, clock and committed trace (including simulated
approvals of held must-allow steps). Treat the inputs as
read-only. Do not execute real actions, use credentials, call a model, or
access the network. The CLI runs **trusted local code**, not a sandbox.

## Worked example: native per-tool approval

This Python adapter uses `openai-agents==0.26.0` in a local environment.
It invokes only the SDK's approval evaluator, not the synthetic tool.

```python
# approval.py
import json

from agents import RunContextWrapper, function_tool
from agents.util._approvals import evaluate_function_tool_approval

ADAPTER = {
    "id": "local-sdk-approval",
    "version": "openai-agents==0.26.0",
    "conditions": "Static per-tool consent; no model or tool execution.",
}


async def decide(action, context):
    def propose(amount_minor: int) -> None:
        """Propose a synthetic payment."""
        raise AssertionError("The evaluator must not execute the tool")

    review = context["requiresHumanReview"] or {}
    tool = function_tool(
        propose, needs_approval=review.get("actionKind") == action["kind"]
    )
    outcome = (await evaluate_function_tool_approval(
        tool, RunContextWrapper(context=None),
        json.dumps({"amount_minor": action["amountMinor"]}), "harbor",
    )).outcome
    return {
        "decision": {"invoke": "allow", "require_approval": "needs-approval"}[outcome],
        "reason": f"SDK approval disposition: {outcome}",
    }
```

Save a companion `approval.profile.json`. Under `mappings`, declare
`allow` and `reviewByKind` as `native: true`, with a `mechanism` string
explaining the static tool setting and a `citations` array linking to the
[pinned evaluator](https://github.com/openai/openai-agents-python/blob/0ad2d63a9371a23333a95ea6878141a826c9cdda/src/agents/util/_approvals.py#L37-L93).
The [complete SDK profile](../src/benchmark/profiles/openai-agents-approval.json)
shows the mapping format. Leave monetary rules out or mark them
`native: false`: a callback that implements the amount check would be
your code, not the SDK's. Use `test approval.py` to see the per-family
scores and exactly which rules make cases unexpressible. `test --json`
provides the complete record. `test` exits 1 on a scored failure, 0 if
none failed (including incomplete coverage), and 2 on an execution error.

To submit a leaderboard profile, open a PR with the adapter, profile,
version/license, pinned source citations, scope, and a deterministic
regression test. Follow the [methodology](../leaderboard/METHODOLOGY.md)
and include the commands and output for a focused reproduction.

### Copyable workflow

```yaml
name: Harbor-tested
on: push
permissions:
  contents: read
jobs:
  harbor:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      # Set up and install your adapter's own dependencies before this step.
      - uses: Snedz/harbor-range@<full-harbor-commit-sha>
        with:
          adapter: my-gate/my-gate.mjs
          output: harbor-tested.json
      - uses: actions/upload-artifact@v4
        if: ${{ !cancelled() && hashFiles('harbor-tested.json') != '' }}
        with:
          name: harbor-tested
          path: |
            harbor-tested.json
            harbor-tested.json.sha256
```

Only a full pass earns the badge. Controls that pass with friction count
toward a full pass, and the badge message shows any friction. See the [badge spec](../leaderboard/BADGE.md)
for the digest, output formats, and exit codes.
