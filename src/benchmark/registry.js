import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../../', import.meta.url));
export const gateHome = join(root, '.harbor-gates');
export const gatePython = join(gateHome, 'venv', 'bin', 'python');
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
    conditions: 'Upstream default spend class through HashBoundGate.check. Classifier, approval lifecycle, and executor are out of scope.',
  },
  {
    id: 'claim-court',
    name: 'Claim Court',
    version: '2c92b5a6d339d0a9d628c64112b3285c61ce5e69',
    repo: 'https://github.com/Snedz/claim-court.git',
    conditions: 'PaymentRunner with the upstream in-memory mock orders client, real evidence comparator and gate. Fixed 400-cent payout quote and a native per-action deny pattern.',
  },
  {
    id: 'explainable-gate',
    name: 'Explainable Gate',
    version: '75495e1b5dd21bfe905f0e94657e4f32da5d56c3',
    conditions: 'Source review only.',
    unavailable: 'The pinned repository declares no redistribution or reuse license. Its deterministic decider was identified but is not included or executed.',
  },
  {
    id: 'aws-agentcore-policy',
    name: 'AWS AgentCore Policy',
    version: null,
    conditions: 'Managed service not contacted.',
    unavailable: 'AgentCore Policy is a managed integration; this benchmark does not use AWS credentials or substitute a standalone Cedar engine for the service.',
  },
].map((gate) => {
  const source = `src/benchmark/profiles/${gate.id}.json`;
  const profile = JSON.parse(readFileSync(join(root, source), 'utf8'));
  return { ...gate, profile: { source, ...profile } };
});

export function invokeGate(gate, payload) {
  if (gate.unavailable) return { unavailable: gate.unavailable };
  if (!existsSync(gatePython)) {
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
  const result = spawnSync(gatePython, ['-I', '-B', bridge, gate.id, gate.version, gateHome], {
    input: JSON.stringify(payload), encoding: 'utf8', timeout: 15000,
    env: { PATH: process.env.PATH, PYTHONDONTWRITEBYTECODE: '1' },
  });
  if (result.status !== 0) {
    throw new Error(`${gate.id} bridge failed: ${result.error?.message ?? result.stderr.trim()}`);
  }
  return JSON.parse(result.stdout);
}
