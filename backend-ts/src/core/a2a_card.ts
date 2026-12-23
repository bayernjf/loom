const CARD_VERSION = '0.1.0';

const SKILLS = [
  {
    id: 'generate-content',
    name: 'Plan content generation',
    description:
      'Plan a segment-12 content generation run: advisory plan only, no chain mutation, no LLM token spend, human gates untouched.',
    tags: ['chain-seg12', 'plan-only', 'human-gate'],
  },
  {
    id: 'compliance-check',
    name: 'Plan compliance cleaning',
    description:
      'Plan a segment-11 compliance cleaning pass: advisory plan only, no chain mutation, results never bypass manual gates.',
    tags: ['chain-seg11', 'plan-only', 'advisory'],
  },
  {
    id: 'effect-backfill',
    name: 'Plan effect feedback backfill',
    description:
      'Plan a segment-13 effect backfill through the Q128 customer channel semantics: advisory plan only, no records written.',
    tags: ['chain-seg13', 'plan-only', 'effect-loop'],
  },
];

const HANDSHAKE = {
  version: '1',
  registeredTo: 'zeus',
  domain: 'content-production',
  dataDomains: ['enterprise'],
  dataPolicy: 'read-task-scope',
  reportBack: true,
  escalationPolicy: 'auto',
  sla: { ackSeconds: 10 },
  notes:
    'Plan-mode executor: every skill returns an advisory plan artifact and never touches the 13-segment chain, spends tokens, or bypasses a human gate. Task execution is JSON-RPC at POST /api/a2a/tasks protected by a Q88 agent API key. Task storage is in-memory per process.',
};

export function buildAgentCard(publicBaseUrl: string) {
  const base = publicBaseUrl.trim().replace(/\/+$/, '');
  return {
    name: 'loom',
    description:
      'Private-domain content production whitelist platform (CHAIN_13). Executor skills are plan-only: candidates and plans, human gates decide.',
    url: `${base}/api/a2a/tasks`,
    version: CARD_VERSION,
    capabilities: { streaming: true, pushNotifications: false, stateTransitionHistory: true },
    defaultInputModes: ['application/json'],
    defaultOutputModes: ['application/json'],
    skills: SKILLS,
    authentication: { schemes: ['bearer'] },
    preferredTransport: 'JSONRPC',
    'x-zeus-handshake': HANDSHAKE,
  };
}
