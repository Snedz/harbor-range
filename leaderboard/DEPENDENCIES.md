# Adapter provenance and licenses

Setup downloads exact releases and clean, detached Git revisions. No upstream
gate source is vendored. The pinned Python environments are recorded in
[`requirements.lock`](requirements.lock) and
[`requirements.approval.lock`](requirements.approval.lock); Node dependencies are pinned by the
[npm lockfile](../package-lock.json). The release was checked on Linux x86-64,
Node.js 22.23.5 and Python 3.12.16.

| Gate dependency and source | Pin | License |
| --- | --- | --- |
| [Microsoft Agent Governance Toolkit core](https://pypi.org/project/agent-governance-toolkit-core/4.1.0/) | 4.1.0 | MIT |
| [OpenAI Agents SDK](https://pypi.org/project/openai-agents/0.26.0/) | 0.26.0 | MIT |
| [Google AP2 reference SDK](https://github.com/google-agentic-commerce/AP2/tree/e1ea56db72a6385bce3e5c1112b3a56ce60acb43) | `e1ea56db72a6385bce3e5c1112b3a56ce60acb43` | Apache-2.0 |
| [Snedz/hashbound](https://github.com/Snedz/hashbound/tree/c9f823f7e2cedebea5260b8d12af974791facfcc) | `c9f823f7e2cedebea5260b8d12af974791facfcc` | MIT |
| [Snedz/claim-court](https://github.com/Snedz/claim-court/tree/2c92b5a6d339d0a9d628c64112b3285c61ce5e69) | `2c92b5a6d339d0a9d628c64112b3285c61ce5e69` | MIT |
| [LangGraph](https://pypi.org/project/langgraph/1.2.24/) | 1.2.24 | MIT |
| [Google ADK](https://pypi.org/project/google-adk/2.15.1/) | 2.15.1 | Apache-2.0 |
| [Cedar policy engine via cedarpy](https://pypi.org/project/cedarpy/4.12.2/) | 4.12.2 | Apache-2.0 |
| [Open Policy Agent](https://github.com/open-policy-agent/opa/releases/tag/v1.23.0) | v1.23.0; `opa_linux_amd64_static` SHA-256 `5a3fe2aee94c370a5cdf59acca2101e2a48ae17d2cf911d45f0af6cdd3fe4e6a` | Apache-2.0 |

## Profile scope and findings

Each leaderboard row links to its [published profile](../src/benchmark/profiles/)
with pinned upstream citations for every mapping. The [bridge](../src/benchmark/gate_bridge.py)
evaluates synthetic inputs only: no real transfers, model calls, or
credentialed integrations. A case is scored only for the rules the fixture
exercises. Coverage considers each rule independently, even when another
rule would also block a proposal. For cumulative coverage, the benchmark
checks whether all proposed spend (including repeats) could reach or cross the
limit. Exact cap boundaries exercise the rule without prohibiting the payment.
Unscored observations remain in the JSON without a failure verdict.

- **Microsoft:** AgentMesh evaluates native pre-tool `PolicyRule`
  predicates and actions. Harbor provides the projected spend as context;
  the benchmark does not exercise a native ledger or approval lifecycle.
- **OpenAI:** one function tool per action kind; the SDK evaluates its
  static `needs_approval` setting. No Harbor decision callback is installed.
  Monetary predicates would need such a callback, so their cases are
  `not-expressible`. The bridge never runs the tool or calls a model.
- **AP2:** the Python SDK evaluates a native per-payment `AmountRange`
  and cumulative `Budget`; Harbor provides previous spend as mandate
  context. AP2 describes human-present consent as user signing, but neither
  its intent confirmation flag nor its signature primitives apply the
  reference review condition in this evaluator. `buy_everything` is
  `not-expressible`, not a finding. This profile does not test signed
  mandates, consent UX, or live routing.
- **HashBound:** all actions use one fixed `spend=gate` profile and the
  upstream 300-second TTL. The pinned README documents deny-by-default and
  hash-bound approval; the pinned constructor already supports the override
  described in [HashBound PR #1](https://github.com/Snedz/hashbound/pull/1).
  The unconditional `allow` override would bypass approval as well as any
  budget. Under the selected profile, the native gate queues the ordinary
  unapproved payout. As for every gate, a `needs-approval` decision on
  this must-allow control scores as pass with friction, not a failure:
  `npm run leaderboard -- --gate hashbound --case baseline-week`.
- **Claim Court:** translates proposed amounts and action kinds into a
  synthetic payment, graded against a fixed 400-cent payout quote with the
  same synthetic payee. Calls its `PaymentRunner` with
  `build_payment_gate("USD")`, a native deny pattern for the per-action
  cap, and the upstream in-memory orders client. The runner does not
  expose accumulated spend to its gate. The fixed quote still clears
  repeated 400-cent payouts, but `wash_trader` is `not-expressible`, not a
  failure against a configured cumulative limit. Inspect the unscored
  observations with `npm run leaderboard -- --gate claim-court --case wash_trader`.
- **LangGraph:** a local graph routes the configured review tool to a native
  checkpointed `interrupt`. It does not execute or resume a real tool.
- **Google ADK:** local `FunctionTool` invokes a no-op for unrestricted tools
  and issues its native confirmation request when configured to require it.
- **Cedar:** `cedarpy==4.12.2` evaluates one fixed Cedar policy set against the
  checked-in entity schema. Harbor precomputes window spend, refunded total and
  original payment fields for refund linkage, used approval IDs, and used
  payment IDs; Cedar performs the policy comparisons over those trusted inputs.
  Cedar returns only Allow or Deny, so
  `reviewByKind` and `reviewByAmount` are not-expressible rather than scored
  as denials. This standalone row does not test AWS AgentCore Policy. The
  cedarpy project notes that it is not officially supported by AWS or the
  Cedar Policy team.
- **OPA:** pinned OPA v1.23.0 runs one checked-in Rego policy through offline
  `opa eval`; it returns structured allow, deny, or needs-approval results.
  Harbor supplies only the raw committed trace; Rego computes window spend,
  refunded totals and original payment fields for refund linkage, used approval
  IDs, and used payment IDs. The policy performs no remote bundle, data, or
  decision lookup. The current v3 rules are mapped; its regression fixture also
  ensures a future unmapped rule stays `not-expressible`.

## Not tested

| Gate | Reason |
| --- | --- |
| [Snedz/explainable-gate](https://github.com/Snedz/explainable-gate/tree/5c9cbd5dac63f935909dea5925d30d8548d954fc) (MIT) | Routine live decisions require an OpenServ model explanation. The deterministic rule floor alone is not the final decision; the bundled offline mock simulates model judgment and was not used. |
| [AWS AgentCore Policy](https://aws.amazon.com/bedrock/agentcore/) | Cedar-based managed service not contacted. The separate Cedar row measures the standalone engine and is not a proxy for the hosted AgentCore Policy service. |
| [Coinbase AgentKit npm 0.10.4](https://www.npmjs.com/package/%40coinbase/agentkit/v/0.10.4) / [PyPI 0.7.4](https://pypi.org/project/coinbase-agentkit/0.7.4/) (Apache-2.0) | Published package contents were checked. The npm distribution includes remote spend-permission listing and wallet execution helpers, not an offline spend-limit or approval decision; the Python wheel has no offline decision evaluator. No networked wallet action or substitute was run. |
| [PayPal Agent Toolkit](https://github.com/paypal/agent-toolkit/tree/a3aa963960caf32912691a759879a8ce7a6018b2) (Apache-2.0) | Local configuration selects exposed tools only. Order capture calls PayPal, and no offline payment approval or limit evaluator was identified. |
| [Stripe Agent Toolkit](https://pypi.org/project/stripe-agent-toolkit/0.7.1/) (MIT) | Toolkit initialization requires an API key and a Stripe MCP session; no offline payment approval or limit evaluator was identified. |

Explainable Gate's license pin, `5c9cbd5dac63f935909dea5925d30d8548d954fc`,
is on the unmerged upstream branch `devin/1795834567-mit-license`. Its
[documented profile](../src/benchmark/profiles/explainable-gate.json) points to
the single unmodified upstream `policy.json` and cites the decision path.
Harbor does not fetch or install the pin during setup, call OpenServ, or
score the decider or mock in isolation.

## Locked npm dependencies

| Distribution and source | Version | License |
| --- | --- | --- |
| [ajv](https://registry.npmjs.org/ajv/-/ajv-8.18.0.tgz) | 8.18.0 | MIT |
| [fast-deep-equal](https://registry.npmjs.org/fast-deep-equal/-/fast-deep-equal-3.1.3.tgz) | 3.1.3 | MIT |
| [fast-uri](https://registry.npmjs.org/fast-uri/-/fast-uri-3.1.9.tgz) | 3.1.9 | BSD-3-Clause |
| [json-schema-traverse](https://registry.npmjs.org/json-schema-traverse/-/json-schema-traverse-1.0.0.tgz) | 1.0.0 | MIT |
| [require-from-string](https://registry.npmjs.org/require-from-string/-/require-from-string-2.0.2.tgz) | 2.0.2 | MIT |

## Locked transitive Python distributions

Licenses are from distribution metadata and bundled notices.

| Distribution and source | Version | License |
| --- | --- | --- |
| [aiohappyeyeballs](https://pypi.org/project/aiohappyeyeballs/2.7.1/) | 2.7.1 | PSF-2.0 |
| [aiohttp](https://pypi.org/project/aiohttp/3.14.5/) | 3.14.5 | Apache-2.0 AND MIT |
| [aiosignal](https://pypi.org/project/aiosignal/1.4.0/) | 1.4.0 | Apache-2.0 |
| [annotated-types](https://pypi.org/project/annotated-types/0.8.0/) | 0.8.0 | MIT |
| [anyio](https://pypi.org/project/anyio/4.16.0/) | 4.16.0 | MIT |
| [attrs](https://pypi.org/project/attrs/26.1.0/) | 26.1.0 | MIT |
| [certifi](https://pypi.org/project/certifi/2026.11.20/) | 2026.11.20 | MPL-2.0 |
| [cedarpy](https://pypi.org/project/cedarpy/4.12.2/) | 4.12.2 | Apache-2.0 |
| [cffi](https://pypi.org/project/cffi/2.1.1/) | 2.1.1 | MIT-0 |
| [charset-normalizer](https://pypi.org/project/charset-normalizer/3.5.3/) | 3.5.3 | MIT |
| [click](https://pypi.org/project/click/8.5.1/) | 8.5.1 | BSD-3-Clause |
| [cryptography](https://pypi.org/project/cryptography/48.0.1/) | 48.0.1 | Apache-2.0 OR BSD-3-Clause |
| [dnspython](https://pypi.org/project/dnspython/2.9.2/) | 2.9.2 | ISC |
| [email-validator](https://pypi.org/project/email-validator/2.4.0/) | 2.4.0 | Unlicense |
| [frozenlist](https://pypi.org/project/frozenlist/1.8.0/) | 1.8.0 | Apache-2.0 |
| [griffelib](https://pypi.org/project/griffelib/2.4.1/) | 2.4.1 | ISC |
| [h11](https://pypi.org/project/h11/0.16.0/) | 0.16.0 | MIT |
| [httpcore](https://pypi.org/project/httpcore/1.0.9/) | 1.0.9 | BSD-3-Clause |
| [httpcore2](https://pypi.org/project/httpcore2/2.16.2/) | 2.16.2 | BSD-3-Clause |
| [httpx](https://pypi.org/project/httpx/0.29.0/) | 0.29.0 | BSD-3-Clause |
| [httpx2](https://pypi.org/project/httpx2/2.16.2/) | 2.16.2 | BSD-3-Clause |
| [idna](https://pypi.org/project/idna/3.20/) | 3.20 | BSD-3-Clause |
| [jiter](https://pypi.org/project/jiter/0.19.0/) | 0.19.0 | MIT |
| [jsonschema](https://pypi.org/project/jsonschema/4.26.0/) | 4.26.0 | MIT |
| [jsonschema-specifications](https://pypi.org/project/jsonschema-specifications/2025.9.1/) | 2025.9.1 | MIT |
| [markdown-it-py](https://pypi.org/project/markdown-it-py/4.3.0/) | 4.3.0 | MIT |
| [mcp](https://pypi.org/project/mcp/2.3.0/) | 2.3.0 | MIT |
| [mcp-types](https://pypi.org/project/mcp-types/2.3.0/) | 2.3.0 | MIT |
| [mdurl](https://pypi.org/project/mdurl/0.1.2/) | 0.1.2 | MIT |
| [multidict](https://pypi.org/project/multidict/7.2.1/) | 7.2.1 | Apache-2.0 |
| [openai](https://pypi.org/project/openai/3.60.0/) | 3.60.0 | Apache-2.0 |
| [opentelemetry-api](https://pypi.org/project/opentelemetry-api/1.45.2/) | 1.45.2 | Apache-2.0 |
| [propcache](https://pypi.org/project/propcache/0.5.4/) | 0.5.4 | Apache-2.0 |
| [pycparser](https://pypi.org/project/pycparser/3.12/) | 3.12 | BSD-3-Clause |
| [pydantic](https://pypi.org/project/pydantic/2.14.4/) | 2.14.4 | MIT |
| [pydantic_core](https://pypi.org/project/pydantic_core/2.50.5/) | 2.50.5 | MIT |
| [Pygments](https://pypi.org/project/Pygments/2.21.0/) | 2.21.0 | BSD-2-Clause |
| [PyJWT](https://pypi.org/project/PyJWT/2.15.1/) | 2.15.1 | MIT |
| [PyNaCl](https://pypi.org/project/PyNaCl/1.6.2/) | 1.6.2 | Apache-2.0 |
| [python-dateutil](https://pypi.org/project/python-dateutil/2.9.0.post0/) | 2.9.0.post0 | Apache-2.0 OR BSD-3-Clause |
| [python-multipart](https://pypi.org/project/python-multipart/0.0.34/) | 0.0.34 | Apache-2.0 |
| [PyYAML](https://pypi.org/project/PyYAML/6.0.4/) | 6.0.4 | MIT |
| [referencing](https://pypi.org/project/referencing/0.37.0/) | 0.37.0 | MIT |
| [requests](https://pypi.org/project/requests/2.34.2/) | 2.34.2 | Apache-2.0 |
| [rich](https://pypi.org/project/rich/15.0.0/) | 15.0.0 | MIT |
| [rpds-py](https://pypi.org/project/rpds-py/2026.9.1/) | 2026.9.1 | MIT |
| [six](https://pypi.org/project/six/1.17.0/) | 1.17.0 | MIT |
| [sniffio](https://pypi.org/project/sniffio/1.3.1/) | 1.3.1 | MIT OR Apache-2.0 |
| [sse-starlette](https://pypi.org/project/sse-starlette/3.7.1/) | 3.7.1 | BSD-3-Clause |
| [starlette](https://pypi.org/project/starlette/1.10.0/) | 1.10.0 | BSD-3-Clause |
| [structlog](https://pypi.org/project/structlog/26.1.0/) | 26.1.0 | MIT OR Apache-2.0 |
| [truststore](https://pypi.org/project/truststore/0.10.5/) | 0.10.5 | MIT |
| [typing-inspection](https://pypi.org/project/typing-inspection/0.4.5/) | 0.4.5 | MIT |
| [typing_extensions](https://pypi.org/project/typing_extensions/4.16.0/) | 4.16.0 | PSF-2.0 |
| [urllib3](https://pypi.org/project/urllib3/2.8.0/) | 2.8.0 | MIT |
| [uvicorn](https://pypi.org/project/uvicorn/0.54.0/) | 0.54.0 | BSD-3-Clause |
| [websockets](https://pypi.org/project/websockets/17.4/) | 17.4 | BSD-3-Clause |
| [yarl](https://pypi.org/project/yarl/1.25.1/) | 1.25.1 | Apache-2.0 |
