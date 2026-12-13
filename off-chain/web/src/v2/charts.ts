import { escapeHtml } from './explorer.ts';

export type UtilizationBar = {
  readonly label: string;
  readonly used: string;
  readonly limit: string;
  readonly displaySummary: string;
};

const SVG_WIDTH = 640;
const BAR_X = 200;
const BAR_MAX_WIDTH = 300;
const ROW_HEIGHT = 38;
const TOP_PAD = 32;

export function scaleRatioThousandths(usedStr: string, limitStr: string): number {
  const used = BigInt(usedStr);
  const limit = BigInt(limitStr);
  if (limit <= 0n) return 0;
  const clamped = used > limit ? limit : used;
  return Number((clamped * 1000n) / limit);
}

/** Pure CSP-safe SVG chart generator: zero inline style attributes, integer BigInt geometry. */
export function renderUtilizationSvg(
  title: string,
  bars: readonly UtilizationBar[],
): string {
  if (bars.length === 0) {
    return `<div class="chart-card"><p class="muted">No utilization metrics recorded yet for ${escapeHtml(title)}.</p></div>`;
  }
  const height = TOP_PAD + bars.length * ROW_HEIGHT + 16;
  const rows = bars
    .map((bar, idx) => {
      const y = TOP_PAD + idx * ROW_HEIGHT;
      const ratio = scaleRatioThousandths(bar.used, bar.limit);
      const fillWidth = Math.round((BAR_MAX_WIDTH * ratio) / 1000);
      const pct = (ratio / 10).toFixed(1);
      const barClass =
        ratio >= 950 ? 'chart-bar-error' : ratio >= 750 ? 'chart-bar-warn' : 'chart-bar-ok';
      return [
        `<g>`,
        `<text x="8" y="${y + 16}" class="chart-text">${escapeHtml(bar.label)}</text>`,
        `<rect x="${BAR_X}" y="${y + 4}" width="${BAR_MAX_WIDTH}" height="14" rx="7" class="chart-track"></rect>`,
        `<rect x="${BAR_X}" y="${y + 4}" width="${fillWidth}" height="14" rx="7" class="${barClass}"></rect>`,
        `<text x="${BAR_X + BAR_MAX_WIDTH + 12}" y="${y + 16}" class="chart-subtext">${escapeHtml(bar.displaySummary)} (${pct}%)</text>`,
        `</g>`,
      ].join('');
    })
    .join('');

  return [
    `<div class="chart-card">`,
    `<svg class="chart-svg" role="img" aria-label="${escapeHtml(title)}" viewBox="0 0 ${SVG_WIDTH} ${height}">`,
    `<title>${escapeHtml(title)}</title>`,
    `<desc>Integer-scaled budget and period utilization across ${bars.length} metrics.</desc>`,
    `<text x="8" y="20" class="chart-text">${escapeHtml(title)}</text>`,
    rows,
    `</svg>`,
    `</div>`,
  ].join('');
}
