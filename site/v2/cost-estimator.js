const MAX_INT64 = 9223372036854775807n;

export const TIER_PRESETS = {
  'free-self-host': { label: 'Self-Hosted Free', monthlyUsd: 0 },
  'team-29': { label: 'Team (hypothesis)', monthlyUsd: 29 },
  'org-79': { label: 'Organization (hypothesis)', monthlyUsd: 79 },
  'multi-dept-299': { label: 'Multi-Dept (hypothesis)', monthlyUsd: 299 },
  dedicated: { label: 'Dedicated Custom (hypothesis)', monthlyUsd: 850 },
};

function parseNonNegBigInt(raw, fallback) {
  if (typeof raw !== 'string' || !/^(0|[1-9][0-9]{0,18})$/.test(raw.trim())) {
    return fallback;
  }
  const n = BigInt(raw.trim());
  return n <= MAX_INT64 ? n : fallback;
}

export function formatAda(lovelace) {
  const n = typeof lovelace === 'bigint' ? lovelace : BigInt(lovelace);
  const sign = n < 0n ? '-' : '';
  const abs = n < 0n ? -n : n;
  const whole = abs / 1000000n;
  const frac = (abs % 1000000n).toString().padStart(6, '0');
  return `${sign}${whole}.${frac} ADA`;
}

export function estimateOnChainCosts(input) {
  const q = parseNonNegBigInt(String(input.qLovelace ?? '2000000'), 2000000n);
  const rawBps = parseNonNegBigInt(String(input.feeBps ?? '0'), 0n);
  const feeBps = rawBps > 100n ? 100n : rawBps;
  const txCount = parseNonNegBigInt(String(input.monthlyTxCount ?? '100'), 100n);
  const netFee = parseNonNegBigInt(String(input.networkFeeLovelace ?? '220000'), 220000n);
  const reserve = parseNonNegBigInt(String(input.reserveLovelace ?? '5000000'), 5000000n);

  const feePerTx = (q * feeBps) / 10000n;
  const debitPerTx = q + feePerTx;
  const monthlyPrincipal = q * txCount;
  const monthlyAccruedFee = feePerTx * txCount;
  const monthlyDebit = debitPerTx * txCount;
  const monthlyNetworkFee = netFee * txCount;

  return {
    qLovelace: q.toString(),
    feeBps: feeBps.toString(),
    feePerTxLovelace: feePerTx.toString(),
    debitPerTxLovelace: debitPerTx.toString(),
    monthlyTxCount: txCount.toString(),
    monthlyPrincipalLovelace: monthlyPrincipal.toString(),
    monthlyAccruedFeeLovelace: monthlyAccruedFee.toString(),
    monthlyDebitLovelace: monthlyDebit.toString(),
    monthlyNetworkFeeLovelace: monthlyNetworkFee.toString(),
    refundableReserveLovelace: reserve.toString(),
  };
}

function nonNegNum(val, fallback) {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function estimateTenantMargin(input) {
  const tierKey = Object.hasOwn(TIER_PRESETS, input.tier) ? input.tier : 'team-29';
  const monthlyRevenueUsd = nonNegNum(input.monthlyRevenueUsd, TIER_PRESETS[tierKey].monthlyUsd);
  const meteredRequests = nonNegNum(input.meteredRequests, 50000);
  const requestUnitRateUsd = nonNegNum(input.requestUnitRateUsd, 0.00005);
  const indexedStorageUsd = nonNegNum(input.indexedStorageUsd, 3.5);
  const signerHours = nonNegNum(input.signerHours, 4);
  const signerHourRateUsd = nonNegNum(input.signerHourRateUsd, 0.5);
  const computeUsd = nonNegNum(input.computeUsd, 6.0);
  const supportMinutes = nonNegNum(input.supportMinutes, 10);
  const supportMinuteRateUsd = nonNegNum(input.supportMinuteRateUsd, 0.4);
  const allocatedFixedInfraUsd = nonNegNum(input.allocatedFixedInfraUsd, 4.0);

  const requestCostUsd = meteredRequests * requestUnitRateUsd;
  const signerCostUsd = signerHours * signerHourRateUsd;
  const supportCostUsd = supportMinutes * supportMinuteRateUsd;
  const totalCostUsd =
    requestCostUsd +
    indexedStorageUsd +
    signerCostUsd +
    computeUsd +
    supportCostUsd +
    allocatedFixedInfraUsd;
  const marginUsd = monthlyRevenueUsd - totalCostUsd;
  const marginPct = monthlyRevenueUsd > 0 ? (marginUsd / monthlyRevenueUsd) * 100 : 0;

  return {
    tier: tierKey,
    monthlyRevenueUsd: Number(monthlyRevenueUsd.toFixed(2)),
    totalCostUsd: Number(totalCostUsd.toFixed(2)),
    marginUsd: Number(marginUsd.toFixed(2)),
    marginPct: Number(marginPct.toFixed(1)),
    positiveMargin: tierKey === 'free-self-host' ? null : marginUsd > 0,
  };
}

function readValue(id) {
  const el = document.getElementById(id);
  return el && 'value' in el ? String(el.value) : '';
}

function writeText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

function updateEstimator() {
  const chain = estimateOnChainCosts({
    qLovelace: readValue('est-q'),
    feeBps: readValue('est-bps'),
    monthlyTxCount: readValue('est-tx-count'),
    networkFeeLovelace: readValue('est-net-fee'),
    reserveLovelace: readValue('est-reserve'),
  });

  writeText('out-tx-fee', `${chain.feePerTxLovelace} lovelace (${formatAda(chain.feePerTxLovelace)})`);
  writeText('out-tx-debit', `${chain.debitPerTxLovelace} lovelace (${formatAda(chain.debitPerTxLovelace)})`);
  writeText('out-mo-debit', `${chain.monthlyDebitLovelace} lovelace (${formatAda(chain.monthlyDebitLovelace)})`);
  writeText('out-mo-net-fee', `${chain.monthlyNetworkFeeLovelace} lovelace (${formatAda(chain.monthlyNetworkFeeLovelace)})`);
  writeText('out-reserve', `${chain.refundableReserveLovelace} lovelace (${formatAda(chain.refundableReserveLovelace)})`);

  const usd = estimateTenantMargin({
    tier: readValue('est-tier'),
    monthlyRevenueUsd: readValue('est-rev'),
    meteredRequests: readValue('est-reqs'),
    requestUnitRateUsd: readValue('est-req-rate'),
    indexedStorageUsd: readValue('est-storage'),
    signerHours: readValue('est-signer-hrs'),
    signerHourRateUsd: readValue('est-signer-rate'),
    computeUsd: readValue('est-compute'),
    supportMinutes: readValue('est-support-min'),
    supportMinuteRateUsd: readValue('est-support-rate'),
    allocatedFixedInfraUsd: readValue('est-fixed'),
  });

  writeText('out-usd-cost', `$${usd.totalCostUsd.toFixed(2)} / mo`);
  writeText('out-usd-rev', `$${usd.monthlyRevenueUsd.toFixed(2)} / mo`);
  writeText('out-usd-margin', `$${usd.marginUsd.toFixed(2)} / mo (${usd.marginPct.toFixed(1)}%)`);

  const badge = document.getElementById('out-margin-badge');
  if (badge) {
    if (usd.positiveMargin === null) {
      badge.className = 'badge ok';
      badge.textContent = 'Self-Hosted Free ($0 revenue; operator bears infra directly)';
    } else if (usd.positiveMargin) {
      badge.className = 'badge ok';
      badge.textContent = 'Positive hypothesis margin (awaiting 5 interviews + 2 pilots)';
    } else {
      badge.className = 'badge error';
      badge.textContent = 'Negative margin at selected inputs (adjust tier or unit costs)';
    }
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', () => {
    const tierSelect = document.getElementById('est-tier');
    const revInput = document.getElementById('est-rev');
    if (tierSelect && revInput && 'value' in tierSelect && 'value' in revInput) {
      tierSelect.addEventListener('change', () => {
        const key = String(tierSelect.value);
        if (Object.hasOwn(TIER_PRESETS, key)) {
          revInput.value = String(TIER_PRESETS[key].monthlyUsd);
        }
        updateEstimator();
      });
    }

    const inputIds = [
      'est-q',
      'est-bps',
      'est-tx-count',
      'est-net-fee',
      'est-reserve',
      'est-tier',
      'est-rev',
      'est-reqs',
      'est-req-rate',
      'est-storage',
      'est-signer-hrs',
      'est-signer-rate',
      'est-compute',
      'est-support-min',
      'est-support-rate',
      'est-fixed',
    ];
    for (const id of inputIds) {
      document.getElementById(id)?.addEventListener('input', updateEstimator);
    }

    document.getElementById('est-reset')?.addEventListener('click', () => {
      const defaults = {
        'est-q': '2000000',
        'est-bps': '25',
        'est-tx-count': '100',
        'est-net-fee': '220000',
        'est-reserve': '5000000',
        'est-tier': 'team-29',
        'est-rev': '29',
        'est-reqs': '50000',
        'est-req-rate': '0.00005',
        'est-storage': '3.50',
        'est-signer-hrs': '4',
        'est-signer-rate': '0.50',
        'est-compute': '6.00',
        'est-support-min': '10',
        'est-support-rate': '0.40',
        'est-fixed': '4.00',
      };
      for (const [id, val] of Object.entries(defaults)) {
        const el = document.getElementById(id);
        if (el && 'value' in el) el.value = val;
      }
      updateEstimator();
    });

    updateEstimator();
  });
}
