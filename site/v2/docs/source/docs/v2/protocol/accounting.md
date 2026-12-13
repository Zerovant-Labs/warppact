# Financial semantics

Source authority: [policy evaluator](../../../on-chain/lib/v2/policy/evaluator.ts), [settlement accounting](../../../off-chain/engine/src/v2/settlement/accounting.ts), [core identity/value checks](../../../on-chain/lib/v2/core/identity.ak). Wire schemas are necessary shape checks; validators and builders enforce additional semantic bounds.

## Units and identities

All financial wire values are canonical non-negative decimal strings in `0..9223372036854775807`. Positive payments exclude zero. Parse to `bigint`; never use `Number`, floating-point ADA or JSON numeric quantities. One ADA is 1,000,000 lovelace. Native token values are raw quantities; display decimals are registry metadata and do not change ledger units. Asset identity is policy ID plus asset name hex, not symbol. ADA uses empty policy and name.

Network in API paths is the 32-byte genesis hash, not the word `preprod`. Preprod genesis is `162d29c4e1cf6b8a84f2d692e67a3ac6bc7851bc3e6e4afe64d15778bed8bd86`. Devnet is a separate ledger and evidence scope. Mainnet is unsupported.

## Value conservation

For each asset `a`, datum balance is `(principal[a], accrued[a])`. The vault UTxO must equal exactly:

```text
one instance marker NFT
+ reserve lovelace
+ sum over assets (principal[a] + accrued[a]) units of a
```

An ADA balance entry is required. Reserve covers minimum-output ADA and remains outside purchase principal. It cannot be silently consumed as an agent fee budget. Extra native assets or a wrong marker invalidate account authenticity.

For merchant amount `q` and configured basis points `bps`:

```text
protocolFee = floor(q * bps / 10000)   where 0 <= bps <= 100
commercialDebit = q + protocolFee
principal' = principal - commercialDebit
accrued' = accrued + protocolFee
merchant receives q
applicable spent counters += commercialDebit
applicable use counters += 1
```

Example: `q = "2000000"`, `bps = "25"` gives fee `"5000"` and debit `"2005000"`. A per-payment cap of `"2000000"` rejects this payment. The fee stays inside the continuing vault as accrued value until Sweep/Close; the vault loses only the merchant output quantity on this transition.

## External costs

Network fee, native-token payout minimum ADA attachment and collateral come from external fee/collateral inputs. Policy combines the applicable vault/grant/merchant ceilings; reserve and principal cannot become an unbounded operational pool. Attachment is not native-token quantity or protocol fee. Collateral is exposure, not a normal successful transaction charge. Receipt `collateralLoss` is distinct from reserved collateral. Reserve increases must be explicit and supplied externally.

`Sweep` releases accrued fees to the immutable fee destination subject to per-asset thresholds. `Close` burns the marker, pays owner principal and reserve through the first sorted owner's enterprise-address path, and sends accrued fees to the fee destination; it does not return fee accrual as owner principal. Read the transaction payout breakdown before signing.

## Administrative and internal transfers

`Fund`, `Withdraw` and `Allocate` change principal without applying delegated purchase counters or the commercial protocol fee. `Allocate(q)` reduces source principal by `q`, binds the destination datum hash and records paired treasury-transfer legs. It is an internal transfer for consolidated reporting. Funding a lock or pool moves free value into restricted/locked value; it is not a merchant purchase. Claims/redemptions later leave the locked destination under its validator.

Do not count the same allocation at the central treasury and child as free assets twice. Track protocol fees, network fees, beneficiary payments, collateral loss, reserve and internal transfers separately, per asset. No automatic conversion between token quantities exists.

## Counters and time

Counters key by `(scope,id,asset,kind)`: vault `0`, grant `1`, merchant `2`; lifetime `0`, day `1`, week `2`, month `3`, custom `4`. Each stores period index, spent debit and use count. Configuration preserves historical counters and grant IDs/tombstones; top-up does not reset them. A new explicitly owner-authorized grant is not a way to erase vault-wide lifetime history.

Finite ledger validity intervals determine authorization. Payments must fit a single allowed period/hour span and last at most 120 seconds. UTC days, Monday weeks and calendar months are not rolling averages. Custom periods use configured anchors/lengths. Future expiry in UI is not effective revocation; only confirmed state determines it.

## Pending and reconciliation

Pending reservations are off-chain holds on available principal, not ledger balances or additional granted authority. Gateway statuses are `requested`, `validated`, `constructed`, `signed`, `submitted`, `pending`, `confirmed`, `rejected`, `failed`, `reconciliation-required`. Delivery is independently `none`, `waiting`, `delivered`, `disputed`.

The persisted operation key is scoped to caller/vault context and binds canonical intent/digest. Exact replay returns the operation; changed content conflicts. An unknown outcome requires transaction observation and input/validity reconciliation before any new commercial intent. A restart must recover signed attempts and reservations before allowing execution. Confirmations can roll back; keep prior delivered receipts and mark disputes rather than erase history.
