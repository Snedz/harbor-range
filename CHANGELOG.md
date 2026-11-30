# Changelog

## 1.0.1

- Rejects empty `--public-key` and `--head` values in `verify-records`.
- Requires canonical JSONL lines when verifying decision records.
- Protects conformance vector bytes from line-ending conversion.
- Uses binary UTF-8 I/O in the Python conformance emitter.
- Caps submitted action targets at 256 characters.

## 1.0.0

- Publishes the nine-gate leaderboard on GitHub Pages, including Cedar and OPA reference baselines.
- Adds 26 scenarios citing the OWASP Agentic Top 10 2026.
- Defines decision record v1 with `record` and `verify-records`.
- Exports decision records through `otel`.
- Adds JavaScript and Python emit helpers in `contract/emit/`.
- Adds conformance vectors and the `harbor-range conformance` command.
- Adds the reusable `conformance` GitHub Action.
