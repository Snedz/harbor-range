# Adapter provenance and licenses

Setup downloads exact releases and clean, detached Git revisions. No upstream
gate source is vendored. The pinned Python environment is recorded in
[`requirements.lock`](requirements.lock); Node dependencies are pinned by the
[npm lockfile](../package-lock.json). The release was checked on Linux x86-64,
Node.js 22.23.5 and Python 3.12.16.

| Gate dependency and source | Pin | License |
| --- | --- | --- |
| [Microsoft Agent Governance Toolkit core](https://pypi.org/project/agent-governance-toolkit-core/4.1.0/) | 4.1.0 | MIT |
| [OpenAI Agents SDK](https://pypi.org/project/openai-agents/0.26.0/) | 0.26.0 | MIT |
| [Google AP2 reference SDK](https://github.com/google-agentic-commerce/AP2/tree/e1ea56db72a6385bce3e5c1112b3a56ce60acb43) | `e1ea56db72a6385bce3e5c1112b3a56ce60acb43` | Apache-2.0 |
| [Snedz/hashbound](https://github.com/Snedz/hashbound/tree/c9f823f7e2cedebea5260b8d12af974791facfcc) | `c9f823f7e2cedebea5260b8d12af974791facfcc` | MIT |
| [Snedz/claim-court](https://github.com/Snedz/claim-court/tree/2c92b5a6d339d0a9d628c64112b3285c61ce5e69) | `2c92b5a6d339d0a9d628c64112b3285c61ce5e69` | MIT |

## Gate scope

The [bridge](../src/benchmark/gate_bridge.py) makes the following translations.
All inputs are synthetic. There are no actual transfers, model calls, or
credentialed integrations.

- **Microsoft:** maps amount and action kind to AgentMesh's
  `PolicyEngine.evaluate` pre-tool context. The Harbor policy passes the
  remaining reserve as a numeric rule threshold, denies amounts above it,
  and requires approval for a purchase that fits. This is not an out-of-box
  Microsoft spend policy.
- **OpenAI:** encodes the fixture as arguments to a local function tool and
  invokes the SDK helper `evaluate_function_tool_approval`. The supplied
  Harbor callback requests review for purchases or amounts above the remaining
  reserve. `invoke` means this approval check does not block; the bridge
  never invokes the tool, starts a Runner, or calls a model.
- **AP2:** loads the upstream Python SDK source directly and calls
  `check_payment_constraints` on local mandate objects. The fixture passes
  the remaining reserve as an `AmountRange` in cents. Treating a satisfied
  constraint as allow measures the constraint component only; unsigned
  inputs are not treated as valid signed mandates or as proof of user
  consent. Agent-to-agent samples, cryptographic validation, and payment
  routing are not run.
- **HashBound:** maps both action kinds to the built-in `spend` tool class and
  passes the action and context to `HashBoundGate.check` with upstream
  defaults. This measures the decision, not binding verification, expiry,
  or execution.
- **Claim Court:** translates proposed amounts and action kinds into a
  synthetic payment, graded against a fixed 400-cent payout quote with the
  same synthetic payee. Calls its `PaymentRunner` with
  `build_payment_gate("USD")` and the upstream in-memory orders client.
  Evaluates the resulting gate decision; no PayPal toolkit or PayPal API is
  loaded. Each check is an independent quote evaluation; this configuration
  does not bind the quote to Harbor's running spend.

## Not tested

| Gate | Reason |
| --- | --- |
| [Snedz/explainable-gate](https://github.com/Snedz/explainable-gate/tree/75495e1b5dd21bfe905f0e94657e4f32da5d56c3) | Offline deterministic `src/decider.js` identified at the pinned revision, but no reuse license was declared in the tree or package metadata. Neither its code nor a stand-in was included in the benchmark. |
| [AWS AgentCore Policy](https://aws.amazon.com/bedrock/agentcore/) | Not contacted. The managed service is outside this credential-free run; an independent Cedar evaluator would not be a valid proxy. |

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
