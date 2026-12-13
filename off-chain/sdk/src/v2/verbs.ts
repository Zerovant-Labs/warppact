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
export type MerchantToolName = 'merchant_quote' | 'merchant_fetch';
export type AnyMcpToolName = McpToolName | MerchantToolName;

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

export interface MerchantToolSpec {
  readonly mcpTool: MerchantToolName;
  readonly scope: VerbScope;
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

export const MERCHANT_TOOL_SPECS: readonly MerchantToolSpec[] = [
  {
    mcpTool: 'merchant_quote',
    scope: 'wallet.preview',
    readOnly: true,
    requiresAccount: true,
    summary: 'Probe an HTTPS merchant x402 resource URL for verified quote terms without paying.',
  },
  {
    mcpTool: 'merchant_fetch',
    scope: 'wallet.receipt',
    readOnly: true,
    requiresAccount: true,
    summary: 'Fetch and SHA-256 verify a paid merchant resource by quoteId without exposing gateway secrets.',
  },
];

export const VERB_BY_NAME: Readonly<Record<VerbName, VerbSpec>> = Object.fromEntries(
  VERB_SPECS.map((spec) => [spec.verb, spec]),
) as Readonly<Record<VerbName, VerbSpec>>;

export const VERB_BY_MCP_TOOL: Readonly<Record<McpToolName, VerbSpec>> = Object.fromEntries(
  VERB_SPECS.map((spec) => [spec.mcpTool, spec]),
) as Readonly<Record<McpToolName, VerbSpec>>;

export const MERCHANT_TOOL_BY_NAME: Readonly<Record<MerchantToolName, MerchantToolSpec>> =
  Object.fromEntries(
    MERCHANT_TOOL_SPECS.map((spec) => [spec.mcpTool, spec]),
  ) as Readonly<Record<MerchantToolName, MerchantToolSpec>>;

export const TOOL_SPEC_BY_NAME: Readonly<Record<AnyMcpToolName, {
  readonly mcpTool: AnyMcpToolName;
  readonly scope: VerbScope;
  readonly readOnly: boolean;
  readonly requiresAccount: boolean;
  readonly summary: string;
}>> = {
  ...VERB_BY_MCP_TOOL,
  ...MERCHANT_TOOL_BY_NAME,
};

export const ALLOWED_WALLET_SCOPES: readonly VerbScope[] = VERB_SPECS.map((spec) => spec.scope);

export const FORBIDDEN_SIGNER_SCOPES: ReadonlySet<string> = new Set([
  'sign',
  'raw_sign',
  'sign_tx',
  'wallet_sign',
  'owner_sign',
  'owner',
  'admin',
  'wallet.sign',
  'secret',
  'export_key',
  'wallet.*',
  '*',
]);

export const FORBIDDEN_TOOL_NAMES: ReadonlySet<string> = new Set([
  'sign',
  'raw_sign',
  'sign_tx',
  'wallet_sign',
  'owner_sign',
  'export_key',
  'export_seed',
  'get_secret',
  'read_token',
  'raw_tx_submit',
  'wallet_export',
]);

export const HUMAN_PAGES_V2 = [
  'members',
  'vaults',
  'agents',
  'merchants',
  'overview',
  'treasury',
  'policies',
  'analytics',
  'reports',
  'security',
  'settings',
] as const;

export type HumanPageV2 = (typeof HUMAN_PAGES_V2)[number];

export const EXTENDED_PAGES_V2 = [
  ...HUMAN_PAGES_V2,
  'payroll',
  'campaigns',
  'governance',
  'commerce',
  'activity',
  'developer',
] as const;

export type ExtendedPageV2 = (typeof EXTENDED_PAGES_V2)[number];
