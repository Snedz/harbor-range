# Harbor-tested badge specification, v1

**Harbor-tested** means a named gate version and configuration passed every
executable case in a named Harbor Range catalogue. It is a reproducible
test result, not a security certification, endorsement, or vendor-wide
claim. Simulation-only cases are not part of this check. Partial runs,
`not-tested` gates, and runs with any `fail` or `not-expressible` case
do not earn a badge. Leaderboard headline scores exclude unexpressible
cases; the badge is intentionally stricter and requires full coverage.

In CI, clone Harbor Range at a fixed commit, install its JS lockfile, and
point it at your gate's trusted [adapter](../CONTRIBUTING.md#adapter-contract).
The CLI imports and executes that local code: do not supply an untrusted
module or expose secrets/internet access to untrusted pull requests.

```sh
# Run inside the pinned Harbor Range checkout. Paths are examples.
npm ci
npm run harbor:gate:check -- ../your-gate/harbor-adapter.mjs --output harbor-tested.json
```

Setup for Harbor Range's built-in adapters is not needed. Exit **0** means
the entire executable catalogue passed, **1** means a fixture invariant
failed, and **2** means the check could not run. On 0/1 the CLI writes
results JSON to the output path (or stdout when omitted), including
`badge.status`, the catalogue SHA-256, tested version and conditions, and
each case's evidence. The CLI removes any previous output at the specified
path before executing the adapter, so a check that cannot run does not
leave a stale passing result.

### GitHub Action

Use the reusable action at an immutable Harbor commit. The caller installs
its own adapter dependencies as needed. `adapter` is a required path to a
trusted ESM adapter, relative to the caller checkout. `output` is the JSON
path relative to the caller checkout (default: `harbor-tested.json`); its
parent directory must already exist. A nonpassing check fails the action.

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
      - uses: Snedz/harbor-range@<full-harbor-commit-sha>
        with:
          adapter: test/harbor-adapter.mjs
          output: harbor-tested.json
      - uses: actions/upload-artifact@v4
        if: ${{ !cancelled() && hashFiles('harbor-tested.json') != '' }}
        with:
          name: harbor-tested
          path: harbor-tested.json
```

Link any displayed badge to that exact result artifact and identify the
Harbor Range source commit and the gate version next to it. Use the text
`Harbor-tested: pass` (or an equivalent badge image with that alt text);
do not reuse it after changing the gate version, policy, or catalogue.
