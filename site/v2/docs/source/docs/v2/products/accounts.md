# Smart accounts and multi-asset vaults

A smart account is an independently parameterized script instance. A vault holds its singleton marker and a bounded inline state with owners, recovery configuration, balances, settings, grants and counters. One business can register several vaults without sharing authority or a global mutable treasury UTxO.

Core parameters bind the genesis digest, seed output reference and initial owner hash. `account` is the resulting 28-byte script hash, serialized as 56 lowercase hex characters. The marker asset name is `575032` (`WP2`); V0.1 marker `5750` is incompatible. Compiled registry hashes are unapplied artifacts, not every deployed vault address.

## Assets and value

V2 bounds each vault to two balance entries. An asset is `{policy,name}` using exact policy ID and asset-name bytes; ADA is `{policy:"",name:""}`. Quantities are integer base units, never ticker names or floating-point amounts. Native tokens still need separate ADA reserve and payout minimum ADA. There is no verified live USDM deployment in the release evidence.

Principal is available commercial value; accrued protocol fees and ADA reserve are separate. A browser balance must carry observation confidence and chain point. Off-chain reservations cannot create ledger funds. [Accounting](../protocol/accounting.md) defines the exact payment debit.

## Owner lifecycle

1. Build and sign `Create`, consuming the unique seed and minting one marker.
2. `Fund` adds asset principal and optional ADA reserve without resetting spend counters.
3. `Configure` installs validated settings/grants or pauses/revokes authority; owner signatures and Guard validation are required.
4. `Withdraw` returns principal to the defined owner payout path. `Sweep` releases accrued fees to the configured fee destination.
5. `Close` burns the marker, returns principal/reserve and settles accrued fees. Pending recovery restricts allowed actions.

Owner threshold membership is bounded to five unique keys. Rotation and delayed recovery are distinct owner/control operations, not agent capabilities. [Recovery](../operations/recovery.md) covers lost infrastructure and key prerequisites.

Registration through `vaults.register` only creates an organization record. It does not create or fund a chain vault. The console has live builder wiring for core owner actions, with local browser tests; the release records do not establish a separate live Preprod CIP-30 browser lifecycle.

Source: [Core types](../../../on-chain/lib/v2/core/types.ak), [transaction builder](../../../on-chain/lib/v2/core/tx-builder.ts), [shared schemas](../../../shared/v2/index.ts), [release evidence](../../../release/v2/preprod-evidence-v2.json).
