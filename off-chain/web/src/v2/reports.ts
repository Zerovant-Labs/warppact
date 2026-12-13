import type { Read, Receipt } from '@warppact/contracts-v2';

export type Confidence = Read['confidence'] | 'unobserved';

export type ReportProvenance = {
  readonly network: string;
  readonly genesis: string;
  readonly org: string;
  readonly account: string;
  readonly confidence: Confidence;
};

export type JournalExportRow = {
  readonly receiptId: string;
  readonly opId: string;
  readonly tx: string;
  readonly assetPolicy: string;
  readonly assetName: string;
  readonly q: string;
  readonly fee: string;
  readonly networkFee: string;
  readonly collateralLoss: string;
  readonly pointSlot: string;
  readonly pointBlock: string;
  readonly merchant: string;
  readonly delivery: Receipt['delivery'];
  readonly provenance: ReportProvenance;
};

export const JOURNAL_CSV_HEADERS = [
  'receipt_id',
  'op_id',
  'tx',
  'asset_policy',
  'asset_name',
  'q',
  'fee',
  'network_fee',
  'collateral_loss',
  'point_slot',
  'point_block',
  'merchant',
  'delivery',
  'provenance_network',
  'provenance_genesis',
  'provenance_org',
  'provenance_account',
  'provenance_confidence',
] as const;

export function receiptToExportRow(
  receipt: Receipt,
  provenance: ReportProvenance,
): JournalExportRow {
  return {
    receiptId: receipt.id,
    opId: receipt.op,
    tx: receipt.tx,
    assetPolicy: receipt.asset.policy,
    assetName: receipt.asset.name,
    q: receipt.q,
    fee: receipt.fee,
    networkFee: receipt.networkFee,
    collateralLoss: receipt.collateralLoss,
    pointSlot: receipt.point ? receipt.point.slot : 'unconfirmed',
    pointBlock: receipt.point ? receipt.point.block : 'unconfirmed',
    merchant: receipt.merchant,
    delivery: receipt.delivery,
    provenance,
  };
}

function escapeCsvCell(raw: string): string {
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function exportJournalCsv(rows: readonly JournalExportRow[]): string {
  const lines: string[] = [JOURNAL_CSV_HEADERS.join(',')];
  for (const row of rows) {
    const cells = [
      row.receiptId,
      row.opId,
      row.tx,
      row.assetPolicy,
      row.assetName,
      row.q,
      row.fee,
      row.networkFee,
      row.collateralLoss,
      row.pointSlot,
      row.pointBlock,
      row.merchant,
      row.delivery,
      row.provenance.network,
      row.provenance.genesis,
      row.provenance.org,
      row.provenance.account,
      row.provenance.confidence,
    ];
    lines.push(cells.map(escapeCsvCell).join(','));
  }
  return lines.join('\n') + '\n';
}

export function exportJournalJson(rows: readonly JournalExportRow[]): string {
  return JSON.stringify(
    {
      schemaVersion: '2',
      requiredFields: [...JOURNAL_CSV_HEADERS],
      count: rows.length,
      items: rows,
    },
    null,
    2,
  );
}
