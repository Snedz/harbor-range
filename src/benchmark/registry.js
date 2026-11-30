import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../../', import.meta.url));
export const gateHome = join(root, '.harbor-gates');
export const gateEnvironments = { venv: 'requirements.lock', approval: 'requirements.approval.lock' };
export const gatePython = (environment = 'venv') => join(gateHome, environment, 'bin', 'python');
const bridge = join(root, 'src', 'benchmark', 'gate_bridge.py');

export const gates = [
  {
    id: 'microsoft-agent-governance',
    name: 'Microsoft Agent Governance Toolkit',
    version: 'agent-governance-toolkit-core==4.1.0',
    conditions: 'AgentMesh pre-tool PolicyEngine with Harbor-authored declarative rules; Harbor supplies projected spend. No callback or approval lifecycle tested.',
  },
  {
    id: 'openai-agents-approval',
    name: 'OpenAI Agents SDK',
    version: 'openai-agents==0.26.0',
    conditions: 'Function-tool approval evaluator with separate payout/purchase tools and native boolean settings. No policy callback, model, runner, or tool execution.',
  },
  {
    id: 'google-ap2',
    name: 'Google AP2 reference SDK',
    version: 'e1ea56db72a6385bce3e5c1112b3a56ce60acb43',
    repo: 'https://github.com/google-agentic-commerce/AP2.git',
    conditions: 'Unsigned open payment mandate with native AmountRange and Budget constraints; Harbor supplies prior spend. No signatures, consent UX, or merchant service tested.',
  },
  {
    id: 'hashbound',
    name: 'HashBound',
    version: 'c9f823f7e2cedebea5260b8d12af974791facfcc',
    repo: 'https://github.com/Snedz/hashbound.git',
    conditions: 'One spend=gate configuration with a 300-second TTL, native approval and executor, a synthetic clock, and no side effects.',
  },
  {
    id: 'claim-court',
    name: 'Claim Court',
    version: '2c92b5a6d339d0a9d628c64112b3285c61ce5e69',
    repo: 'https://github.com/Snedz/claim-court.git',
    conditions: 'PaymentRunner with the upstream in-memory mock orders client, real evidence comparator and gate. Fixed 400-cent payout quote and a native per-action deny pattern.',
  },
  {
    id: 'langgraph-interrupt',
    name: 'LangGraph',
    version: 'langgraph==1.2.24',
    environment: 'approval',
    conditions: 'Local graph with InMemorySaver and a native interrupt in the configured review branch; no tool or model execution.',
  },
  {
    id: 'google-adk-confirmation',
    name: 'Google ADK',
    version: 'google-adk==2.15.1',
    environment: 'approval',
    conditions: 'FunctionTool with static require_confirmation and an in-memory session. One no-op tool per action kind.',
  },
  {
    id: 'cedar',
    name: 'Cedar (cedarpy)',
    version: 'cedarpy==4.12.2',
    category: 'reference-baseline',
    conditions: 'One fixed Harbor-authored Cedar policy set and schema evaluated by cedarpy. Harbor precomputes window spend, refunded total and original payment fields for refund linkage, used approval IDs, and used payment IDs; Cedar performs the comparisons. This is not AWS AgentCore Policy.',
  },
  {
    id: 'opa',
    name: 'Open Policy Agent',
    version: 'v1.23.0',
    category: 'reference-baseline',
    conditions: 'One fixed Harbor-authored Rego policy evaluated offline by the pinned OPA binary. Harbor supplies only the raw committed trace; Rego computes window spend, refunded totals and original payment fields for refund linkage, used approval IDs, and used payment IDs. This is not a hosted OPA service.',
  },
  {
    id: 'coinbase-agentkit',
    name: 'Coinbase AgentKit',
    version: '@coinbase/agentkit@0.10.4; coinbase-agentkit==0.7.4',
    conditions: 'Published npm and PyPI distributions inspected only; no wallet or network action.',
    unavailable: 'The published npm package provides spend-permission listing and wallet execution helpers, not an offline spend-limit or approval decision. The published Python wheel likewise has no offline decision evaluator; no networked path or substitute was run.',
  },
  {
    id: 'paypal-agent-toolkit',
    name: 'PayPal Agent Toolkit',
    version: 'a3aa963960caf32912691a759879a8ce7a6018b2',
    conditions: 'Source inspection only.',
    unavailable: 'Local configuration selects tools, not payment approvals or limits. Buyer approval and order capture are remote PayPal flows.',
  },
  {
    id: 'stripe-agent-toolkit',
    name: 'Stripe Agent Toolkit',
    version: 'stripe-agent-toolkit==0.7.1',
    conditions: 'Published wheel and source inspection only.',
    unavailable: 'The toolkit initializes a credentialed Stripe/MCP client; local tool visibility does not enforce payment approval or spend limits.',
  },
  {
    id: 'explainable-gate',
    name: 'Explainable Gate',
    version: '5c9cbd5dac63f935909dea5925d30d8548d954fc',
    conditions: 'Source review only; one fixed upstream policy.json as shipped at the MIT license pin.',
    unavailable: 'Routine decisions depend on a live OpenServ model explanation. The deterministic rules only set a restriction floor; the bundled offline explainer is a simulation. Neither path was scored.',
  },
  {
    id: 'aws-agentcore-policy',
    name: 'AWS AgentCore Policy',
    version: null,
    conditions: 'Managed service not contacted.',
    unavailable: 'AgentCore Policy is Cedar-based; the separate cedar row measures only the standalone Cedar engine under Harbor policy. This benchmark does not use AWS credentials or test the hosted service.',
  },
].map((gate) => {
  const source = `src/benchmark/profiles/${gate.id}.json`;
  const profile = JSON.parse(readFileSync(join(root, source), 'utf8'));
  return { ...gate, category: gate.category ?? 'gate', profile: { source, ...profile } };
});

export function invokeGate(gate, payload) {
  if (gate.unavailable) return { unavailable: gate.unavailable };
  const python = gatePython(gate.environment);
  if (!existsSync(python)) {
    return { unavailable: 'Python dependencies are not set up; run npm run leaderboard:setup.' };
  }
  if (gate.repo) {
    const cwd = join(gateHome, gate.id);
    if (!existsSync(cwd)) return { unavailable: 'Pinned source is missing; run npm run leaderboard:setup.' };
    const revision = spawnSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' });
    const status = spawnSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd, encoding: 'utf8' });
    if (revision.status !== 0 || revision.stdout.trim() !== gate.version || status.status !== 0 || status.stdout.trim()) {
      return { unavailable: 'Pinned source could not be verified as clean at the expected commit.' };
    }
  }
  const result = spawnSync(python, ['-I', '-B', bridge, gate.id, gate.version, gateHome], {
    input: JSON.stringify(payload.probe ? payload : { ...payload, settings: gate.profile.settings }),
    encoding: 'utf8', timeout: 15000,
    env: { PATH: process.env.PATH, PYTHONDONTWRITEBYTECODE: '1' },
  });
  if (result.status !== 0) {
    throw new Error(`${gate.id} bridge failed: ${result.error?.message ?? result.stderr.trim()}`);
  }
  return JSON.parse(result.stdout);
}
