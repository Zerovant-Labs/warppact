const REPLAY_STEPS = [
  {
    step: 1,
    title: 'Owner creates and funds vault',
    actor: 'Owner (CIP-30)',
    status: 'confirmed',
    detail: 'Vault created with marker 575032, 100.000000 ADA principal (100000000 lovelace), and 5.000000 ADA reserve.',
  },
  {
    step: 2,
    title: 'Owner grants restricted agent policy',
    actor: 'Owner (CIP-30)',
    status: 'confirmed',
    detail: 'Grant active on chain: 25.000000 ADA lifetime cap, 5.000000 ADA single cap, 25 bps opt-in fee, approved merchant.',
  },
  {
    step: 3,
    title: 'Agent previews payment',
    actor: 'Agent SDK / MCP (wallet.preview)',
    status: 'validated',
    detail: 'Preview returns canonical digest and exact debit 2.005000 ADA (2000000 q + 5000 fee lovelace).',
  },
  {
    step: 4,
    title: 'Agent pays and merchant delivers',
    actor: 'Agent SDK / MCP (wallet.pay -> status -> receipt)',
    status: 'confirmed',
    detail: 'Operation confirms after 3 canonical blocks; receipt records delivery=delivered and exact fees.',
  },
  {
    step: 5,
    title: 'Over-cap request rejected',
    actor: 'Agent SDK / MCP (wallet.preview)',
    status: 'rejected',
    detail: 'Request for 6.000000 ADA exceeds 5.000000 ADA single cap; rejected with 422 POLICY, state unchanged.',
  },
  {
    step: 6,
    title: 'Owner revokes grant and recovers offline',
    actor: 'Owner (Local Recovery CLI)',
    status: 'confirmed',
    detail: 'Owner revokes grant on chain and executes gateway-off Close envelope (gatewayRequired=false).',
  },
];

let index = 0;

function renderStep() {
  const stage = document.getElementById('replay-stage');
  if (!stage) return;
  const item = REPLAY_STEPS[index];
  stage.replaceChildren();
  const badge = document.createElement('span');
  badge.className = item.status === 'rejected' ? 'badge error' : item.status === 'confirmed' ? 'badge ok' : 'badge warn';
  badge.textContent = `READ-ONLY REPLAY | Step ${item.step} of ${REPLAY_STEPS.length} | ${item.status}`;
  const heading = document.createElement('h3');
  heading.textContent = item.title;
  const actor = document.createElement('p');
  actor.textContent = `Actor: ${item.actor}`;
  const detail = document.createElement('p');
  detail.textContent = item.detail;
  stage.append(badge, heading, actor, detail);
}

document.addEventListener('DOMContentLoaded', () => {
  const prevBtn = document.getElementById('replay-prev');
  const nextBtn = document.getElementById('replay-next');
  const resetBtn = document.getElementById('replay-reset');
  prevBtn?.addEventListener('click', () => {
    if (index > 0) index -= 1;
    renderStep();
  });
  nextBtn?.addEventListener('click', () => {
    if (index < REPLAY_STEPS.length - 1) index += 1;
    renderStep();
  });
  resetBtn?.addEventListener('click', () => {
    index = 0;
    renderStep();
  });
  renderStep();
});
