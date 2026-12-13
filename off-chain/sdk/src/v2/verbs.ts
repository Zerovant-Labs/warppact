export type VerbName =
  | 'select'
  | 'balance'
  | 'permissions'
  | 'preview'
  | 'pay'
  | 'status'
  | 'receipt';

export type VerbScope = `wallet.${VerbName}`;
export type McpToolName = `wallet_${VerbName}`;

export interface VerbSpec {
  readonly verb: VerbName;
  readonly sdkMethod: VerbName;
  readonly cliVerb: VerbName;
  readonly mcpTool: McpToolName;
  readonly scope: VerbScope;
  readonly httpMethod: 'GET' | 'POST';
  readonly readOnly: boolean;
  readonly requiresAccount: boolean;
  readonly summary: string;
}

export const VERB_SPECS: readonly VerbSpec[] = [
  {
    verb: 'select',
    sdkMethod: 'select',
    cliVerb: 'select',
    mcpTool: 'wallet_select',
    scope: 'wallet.select',
    httpMethod: 'GET',
    readOnly: true,
    requiresAccount: false,
    summary: 'List allowed vault manifests for the organization scope.',
  },
  {
    verb: 'balance',
    sdkMethod: 'balance',
    cliVerb: 'balance',
    mcpTool: 'wallet_balance',
    scope: 'wallet.balance',
    httpMethod: 'GET',
    readOnly: true,
    requiresAccount: true,
    summary: 'Read confirmed state plus available and reserved balances per asset.',
  },
  {
    verb: 'permissions',
    sdkMethod: 'permissions',
    cliVerb: 'permissions',
    mcpTool: 'wallet_permissions',
    scope: 'wallet.permissions',
    httpMethod: 'GET',
    readOnly: true,
    requiresAccount: true,
    summary: 'Read active delegate grant and policy rules for the bound vault.',
  },
  {
    verb: 'preview',
    sdkMethod: 'preview',
    cliVerb: 'preview',
    mcpTool: 'wallet_preview',
    scope: 'wallet.preview',
    httpMethod: 'POST',
    readOnly: true,
    requiresAccount: true,
    summary: 'Compute canonical fee, reserve, collateral bounds, and digest without paying.',
  },
  {
    verb: 'pay',
    sdkMethod: 'pay',
    cliVerb: 'pay',
    mcpTool: 'wallet_pay',
    scope: 'wallet.pay',
    httpMethod: 'POST',
    readOnly: false,
    requiresAccount: true,
    summary: 'Submit an intent and digest to execute a policy-constrained payment.',
  },
  {
    verb: 'status',
    sdkMethod: 'status',
    cliVerb: 'status',
    mcpTool: 'wallet_status',
    scope: 'wallet.status',
    httpMethod: 'GET',
    readOnly: true,
    requiresAccount: true,
    summary: 'Read current status and delivery state of an operation by UUID.',
  },
  {
    verb: 'receipt',
    sdkMethod: 'receipt',
    cliVerb: 'receipt',
    mcpTool: 'wallet_receipt',
    scope: 'wallet.receipt',
    httpMethod: 'GET',
    readOnly: true,
    requiresAccount: true,
    summary: 'Read confirmed payment receipt and any untrusted delivered resource.',
  },
];

export const VERB_BY_NAME: Readonly<Record<VerbName, VerbSpec>> = Object.fromEntries(
  VERB_SPECS.map((spec) => [spec.verb, spec]),
) as Readonly<Record<VerbName, VerbSpec>>;

export const VERB_BY_MCP_TOOL: Readonly<Record<McpToolName, VerbSpec>> = Object.fromEntries(
  VERB_SPECS.map((spec) => [spec.mcpTool, spec]),
) as Readonly<Record<McpToolName, VerbSpec>>;

export const ALLOWED_WALLET_SCOPES: readonly VerbScope[] = VERB_SPECS.map((spec) => spec.scope);
