export const REPLAY_STEPS = [
  {
    step: 1,
    phase: 'create-and-fund',
    title: 'Owner creates and funds vault',
    actor: 'Owner (CIP-30)',
    surface: 'Console /v2/vaults:create',
    status: 'confirmed',
    confidence: 'confirmed',
    chainPoint: { slot: '41000', block: '1111111111111111111111111111111111111111111111111111111111111111' },
    txId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    principalLovelace: '100000000',
    reserveLovelace: '5000000',
    spentLovelace: '0',
    remainingGrantLovelace: '0',
    feeLovelace: '0',
    networkFeeLovelace: '260000',
    collateralLovelace: '5000000',
    delivery: 'none',
    errorCode: null,
    canonicalDigest: null,
    summary: 'Vault created with marker 575032, 100.000000 ADA principal, and 5.000000 ADA min-ADA reserve.',
  },
  {
    step: 2,
    phase: 'grant-policy',
    title: 'Owner grants restricted agent policy',
    actor: 'Owner (CIP-30)',
    surface: 'Console /v2/policies',
    status: 'confirmed',
    confidence: 'confirmed',
    chainPoint: { slot: '41200', block: '2222222222222222222222222222222222222222222222222222222222222222' },
    txId: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    principalLovelace: '100000000',
    reserveLovelace: '5000000',
    spentLovelace: '0',
    remainingGrantLovelace: '25000000',
    feeLovelace: '0',
    networkFeeLovelace: '235000',
    collateralLovelace: '5000000',
    delivery: 'none',
    errorCode: null,
    canonicalDigest: null,
    summary: 'Grant active on chain: 25 ADA lifetime cap, 5 ADA single cap, 25 bps opt-in fee, approved merchant.',
  },
  {
    step: 3,
    phase: 'preview-intent',
    title: 'Agent previews x402 payment',
    actor: 'Agent SDK / MCP (wallet.preview)',
    surface: 'SDK / stdio MCP / remote /v2/mcp',
    status: 'validated',
    confidence: 'confirmed',
    chainPoint: { slot: '41200', block: '2222222222222222222222222222222222222222222222222222222222222222' },
    txId: null,
    principalLovelace: '100000000',
    reserveLovelace: '5000000',
    spentLovelace: '0',
    remainingGrantLovelace: '25000000',
    feeLovelace: '5000',
    networkFeeLovelace: '220000',
    collateralLovelace: '5000000',
    delivery: 'none',
    errorCode: null,
    canonicalDigest: '3333333333333333333333333333333333333333333333333333333333333333',
    summary: 'Preview returns RFC 8785 digest and exact debit 2.005000 ADA (2000000 q + 5000 fee) within caps.',
  },
  {
    step: 4,
    phase: 'pay-and-deliver',
    title: 'Agent executes payment and receives resource',
    actor: 'Agent SDK / MCP (wallet.pay -> status -> receipt)',
    surface: 'Gateway -> Engine -> x402 Merchant',
    status: 'confirmed',
    confidence: 'confirmed',
    chainPoint: { slot: '42000', block: '4444444444444444444444444444444444444444444444444444444444444444' },
    txId: 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
    principalLovelace: '97995000',
    reserveLovelace: '5000000',
    spentLovelace: '2005000',
    remainingGrantLovelace: '22995000',
    feeLovelace: '5000',
    networkFeeLovelace: '220000',
    collateralLovelace: '5000000',
    delivery: 'delivered',
    errorCode: null,
    canonicalDigest: '3333333333333333333333333333333333333333333333333333333333333333',
    summary: 'Operation progresses pending -> confirmed at 3 canonical blocks; receipt records exact fees and delivery.',
  },
  {
    step: 5,
    phase: 'policy-denial',
    title: 'Over-cap request rejected by policy',
    actor: 'Agent SDK / MCP (wallet.preview)',
    surface: 'Policy evaluator / Aiken validator',
    status: 'rejected',
    confidence: 'confirmed',
    chainPoint: { slot: '42000', block: '4444444444444444444444444444444444444444444444444444444444444444' },
    txId: null,
    principalLovelace: '97995000',
    reserveLovelace: '5000000',
    spentLovelace: '2005000',
    remainingGrantLovelace: '22995000',
    feeLovelace: '15000',
    networkFeeLovelace: '0',
    collateralLovelace: '0',
    delivery: 'none',
    errorCode: 'POLICY',
    canonicalDigest: null,
    summary: 'Request for 6.000000 ADA exceeds 5.000000 ADA single cap; rejected with 422 POLICY, state unchanged.',
  },
  {
    step: 6,
    phase: 'gateway-off-recovery',
    title: 'Owner revokes grant and exits without gateway',
    actor: 'Owner (Local Recovery CLI)',
    surface: 'warppact-v2 recovery-plan -> CIP-30 / cardano-cli',
    status: 'confirmed',
    confidence: 'confirmed',
    chainPoint: { slot: '42500', block: '5555555555555555555555555555555555555555555555555555555555555555' },
    txId: 'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
    principalLovelace: '0',
    reserveLovelace: '0',
    spentLovelace: '2005000',
    remainingGrantLovelace: '0',
    feeLovelace: '0',
    networkFeeLovelace: '240000',
    collateralLovelace: '5000000',
    delivery: 'none',
    errorCode: null,
    canonicalDigest: null,
    summary: 'Owner executes gateway-off Close envelope (gatewayRequired=false), burning marker 575032 and returning 97.995000 ADA principal plus 5.000000 ADA reserve.',
  },
];

export function formatLovelaceAda(lovelaceStr) {
  const n = BigInt(lovelaceStr);
  const whole = n / 1000000n;
  const frac = (n % 1000000n).toString().padStart(6, '0');
  return `${whole}.${frac} ADA (${n} lovelace)`;
}

let index = 0;

function statBox(label, value) {
  const box = document.createElement('div');
  box.className = 'stat-box';
  const lbl = document.createElement('span');
  lbl.className = 'stat-label';
  lbl.textContent = label;
  const val = document.createElement('span');
  val.className = 'stat-value';
  val.textContent = value;
  box.append(lbl, val);
  return box;
}

function renderStep() {
  const stage = document.getElementById('replay-stage');
  if (!stage) return;
  const item = REPLAY_STEPS[index];
  stage.replaceChildren();

  const badge = document.createElement('span');
  badge.className = item.status === 'rejected' ? 'badge error' : item.status === 'confirmed' ? 'badge ok' : 'badge warn';
  badge.textContent = `READ-ONLY PREPROD REPLAY | Step ${item.step} of ${REPLAY_STEPS.length} | ${item.status}`;

  const heading = document.createElement('h3');
  heading.textContent = item.title;

  const meta = document.createElement('p');
  meta.className = 'muted';
  meta.textContent = `Actor: ${item.actor} | Surface: ${item.surface}`;

  const summary = document.createElement('p');
  summary.textContent = item.summary;

  const stats = document.createElement('div');
  stats.className = 'stats-grid';
  stats.append(
    statBox('Confirmed Principal', formatLovelaceAda(item.principalLovelace)),
    statBox('Vault Reserve', formatLovelaceAda(item.reserveLovelace)),
    statBox('Grant Remaining', formatLovelaceAda(item.remainingGrantLovelace)),
    statBox('Delivery / Error', item.errorCode ? `${item.delivery} (${item.errorCode})` : item.delivery),
    statBox('Chain Point Slot', `${item.chainPoint.slot} (${item.confidence})`),
    statBox('Est. Network / Fee', `${item.networkFeeLovelace} / ${item.feeLovelace} lovelace`),
  );

  const frameLabel = document.createElement('p');
  frameLabel.className = 'muted';
  frameLabel.textContent = 'Sanitized trace frame (zero signing keys or live network sockets):';

  const frame = document.createElement('pre');
  frame.textContent = JSON.stringify(item, null, 2);

  stage.append(badge, heading, meta, summary, stats, frameLabel, frame);

  const prevBtn = document.getElementById('replay-prev');
  const nextBtn = document.getElementById('replay-next');
  if (prevBtn instanceof HTMLButtonElement) prevBtn.disabled = index === 0;
  if (nextBtn instanceof HTMLButtonElement) nextBtn.disabled = index === REPLAY_STEPS.length - 1;

  document.querySelectorAll('.step-btn').forEach((btn) => {
    const stepVal = Number(btn.getAttribute('data-step'));
    const active = stepVal === index + 1;
    btn.setAttribute('aria-pressed', String(active));
  });
}

if (typeof document !== 'undefined') {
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
    document.querySelectorAll('.step-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const stepVal = Number(btn.getAttribute('data-step'));
        if (Number.isInteger(stepVal) && stepVal >= 1 && stepVal <= REPLAY_STEPS.length) {
          index = stepVal - 1;
          renderStep();
        }
      });
    });
    renderStep();
  });
}
