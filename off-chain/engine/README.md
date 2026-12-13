> Current V2 documentation: [platform guides](../../docs/v2/index.md), [API](../../docs/v2/api/reference.md) and [verification limits](../../docs/v2/gaps.md). The V0.1 material below is retained for historical context.

# WarpPact wallet engine

Owner E02, WP-PLAN-R2. E02-T01 implements `createWalletEngine({provider, signer, descriptors, clock})` as the canonical `WalletPort`. It reads marker-bearing account outputs, decodes V1 typed Plutus Data, calculates integer principal and remaining authority, and produces direct or supplied-quote previews. Account reads report `reserved: null`: gateway reservations are outside this chain view.

`AccountProvider` extends the shared provider health port with `snapshot(descriptor)`. Its snapshot must be a coherent, complete account query at `point`; `canonical` reports whether that point belongs to the canonical branch, and each output's `depth` counts inclusion as one. Noncanonical reads are stale, depth below two is pending, and both disable previews. Transport failures and malformed container responses fail closed. No provider credentials or raw exceptions are returned.

Descriptors are trusted operator inputs at this stage, validated structurally and matched to the provider's network/genesis, exact marker and enterprise script address. This does **not** reproduce a script hash from a real blueprint. Script derivation, actual chain adapters, protocol-parameter/minimum-output checks, unsigned builders and witness validation remain T02/G1 integration work. `decodeDatum` consumes the canonical V1 `Data` shape; raw ledger CBOR decoding is an adapter responsibility.

The signer port is narrow (`DelegateSigner` is the canonical `authorizePay` signature), injected separately from the provider, and may be null. T01 never calls it: transaction methods refuse with `PROVIDER_UNAVAILABLE` until T02 supplies verified construction/body checks. `buildPay` already rereads the account and refuses expired or changed-input previews. `startLive` also remains unavailable. No fixture is imported by production code, no transaction is broadcast, and no real-chain result is claimed.

Preview `feeUpper=2000000` and `collateralUpper=5000000` are external operating limits in lovelace, not cost estimates or principal deductions. Actual fees, collateral return, reserve sizing, validity intervals and merchant minimum output require T02 and later live acceptance. Quote expiry and mandate expiry bound the preview; quote authenticity/resource routing belongs to commerce.

Run `node --test verification/E02/E02-T01.test.mjs` from the root. It compiles the shared contracts and engine, then executes deterministic F0 vectors through injected test ports. The synthetic script-address vector was derived from F0's dummy hash with installed Mesh core-cst 2.0.1 `scriptHashToBech32(hash, undefined, 0)`; it is never a deployment address. Browser exports remain limited to the existing safe canonical helpers.

Sources: canonical [financial protocol](../../planning/04-FINANCIAL-PROTOCOL.md), [V1 contracts](../../planning/05-INTERFACES.md), and [Node 22 assertions](https://nodejs.org/docs/latest-v22.x/api/assert.html). Context7 served Node 22 current docs and Mesh v2.0.0 (nearest indexed release); the address helper was additionally inspected/executed in installed 2.0.1. No dependency or shared schema changed.

Status note: the paragraphs above describe the E02-T01 state. E02-T02 (builders, owner witness assembly, recovery, observation) is recorded in [`planning/progress/E02.md`](../../planning/progress/E02.md). E02 tests consume the published G1 `blueprint/warppact-v1.json` pinned to SHA-256 `ed71b822…baae`. Identity is derived only through pinned Aiken 1.1.24 `blueprint apply`; Mesh `applyParamsToScript` yields different hashes. The applied script is attached inline in V1 and reference inputs are refused.

## E02-P delegate signer backend: integration requirements

Implemented in `src/signer.ts` and verified with synthetic keys after explicit A3 approval. Live account creation, policy grant, real-key use and payment submission retain A4–A7 approvals. The V1 interface is the existing `authorizePay` contract.

**Placement.** E02 implements `createDelegateSigner(config)` in `off-chain/engine/src/signer.ts`, an E02-owned registry path, and exports it from the engine entry point. It returns E04's `SignerBackend`, which is `Pick<WalletPort,'authorizePay'>` and resolves to the V1 `SignedAttempt` `{txId, signedCborHex, inputRef, validToSlot}`.

**Wiring, owned by E04-T02:**
- The signer process runs `startSignerWorker({socketPath: WP_SIGNER_SOCKET, secret, accounts, backend: createDelegateSigner(...)})` as its own OS user.
- The gateway runs `createEngineRuntime({..., signer: createSignerClient({socketPath, secret}), delegateFunds: {feeRefs, collateralRef}})`.
- The IPC secret and the pool references reach both processes out of band, never through an agent route.

**Configuration** (signer process only):
- `delegateKey`: the file bytes that E04's merged `prepareSignerEnvironment('signer', layout)` returns. That preflight has already read `WP_DELEGATE_KEY_FILE` and refused a wrong owner, any group or other permission bit, a non-regular file, a symbolic link, a replaceable parent directory, an empty file and inherited variables. The backend parses those bytes and never reads the path again.
  - Format: a cardano-cli TextEnvelope of type `PaymentSigningKeyShelley_ed25519`, whose `cborHex` is `5820` followed by a 32-byte seed.
  - Refuse to start unless blake2b-224 of the derived verification key equals each configured account's delegate key hash. A parse failure reports only that the format is unsupported, never file content.
  - Neither the key nor its path ever appears in output, errors, logs or the agent context.
- `accounts`: per account ID, the script hash and enterprise script address, delegate key hash, granted merchant address and policy expiry. They come from the deployment manifest descriptor and the owner's Set grant. This is the same set as the worker's `accounts`.
- `pool`: the same `feeRefs` and `collateralRef` as the gateway's `delegateFunds`. The operator funds the pool with at most 10 ADA in total and no automatic refill.
- `era` (zero time, zero slot, slot length) and `clock`.
- The concrete `accounts` object is keyed by account ID, with values `{scriptHash, scriptAddress, delegateKeyHash, payTo, expiryMs}`. `pool` is `{feeRefs, collateralRef}`. Configuration is copied and validated at construction. `clock` returns wall time in integer milliseconds. Production callers omit `monotonicClock`, which defaults to `process.hrtime.bigint()` converted to milliseconds. Synthetic tests inject it. `clockSkewMarginMs` defaults to `"30000"` and is bounded to `(0, 120000]`.
- The returned backend exposes `quarantineEnded: Promise<void>` for E04's fixed startup/end log lines. The fixed 241-second quarantine uses monotonic elapsed time and resolves through its timer even without a signing request. A timer cannot shorten the quarantine when wall time changes.
- Live wiring must perform the mandatory operator time-sync check before starting the privileged process. The provider-free backend receives verified key bytes through E04's preflight. E04-T02 owns process wiring and request-time chain skew checks.

**Checks before signing.** These use only the draft and preview bytes, with no provider. Any failure refuses with `SIGN_DENIED`, or `STALE_STATE` for expiry.
1. **Request:** draft and preview parse; the account is configured; `draft.inputRef` equals `preview.stateRef`; the preview has not expired; the asset is `lovelace`.
2. **Body identity:** blake2b-256 of `bodyCborHex` is the transaction ID, and `unsignedTxCborHex` embeds that body unchanged. The phase-2 valid flag is set and there are no vkey witnesses.
3. **Witness set:** only `plutus_v3_scripts` and `redeemers`, with exactly one V3 script whose hash is the account's script hash.
4. **Body fields:** exactly `inputs`, `outputs`, `fee`, `ttl`, `validity_start_interval`, `script_data_hash`, `collateral`, `collateral_return`, `total_collateral` and `required_signers`. A `network_id`, if present, must match. No mint, certificates, withdrawals, reference inputs, votes, proposals, donation, treasury value or auxiliary data.
5. **Inputs:** the state reference plus a non-empty subset of `pool.feeRefs`. Collateral is exactly `[pool.collateralRef]` and is not also a normal input.
6. **Required signers:** exactly the delegate key hash.
7. **Redeemer:** exactly one Spend redeemer, at the state input's sorted position. Its data is V1 `actionData({kind:'Pay',amount})`; for 3 ADA that is the G1 vector `d87b811a002dc6c0`.
8. **Outputs:**
   - Output 0 is the account script address holding lovelace plus exactly one marker (policy H, name `5750`), with an inline datum and no script.
   - Output 1 is the preview's `payTo` holding exactly `preview.amount`, with no assets, datum or script.
   - At most one more output, ADA-only, to the delegate enterprise address.
   - Nothing else.
9. **Costs:** `fee` ≤ min(2 ADA, `preview.feeUpper`). `total_collateral` ≤ min(5 ADA, `preview.collateralUpper`). The collateral return goes to the delegate enterprise address and is ADA-only.
10. **Validity:** `ttl` equals `draft.validToSlot`, and its slot time is no later than the preview expiry or the granted policy expiry.

**Left to the ledger, not the signer:**
- The successor datum transition and principal, enforced by the validator.
- Input values and minimum UTxO, enforced by the ledger.

Because outputs are restricted (checks 5 and 8) and the ledger balances value, the delegate pool can lose at most the fee, or the collateral if phase 2 fails. That bound needs no provider.

**Signing:**
- Ed25519 over the 32-byte body hash.
- Add exactly one vkey witness, leaving the body bytes, script and redeemers byte-identical.
- Return `{txId, signedCborHex, inputRef: draft.inputRef, validToSlot: draft.validToSlot}`.

The worker re-checks `inputRef` and `validToSlot`, and the engine's `authorizePay` re-verifies the signed bytes. The signer also refuses to equivocate, as described in "Signer equivocation guard" below.

**Executable reference:**
- `payDraftFacts` in `verification/E02/fixtures.mjs` decodes these facts from a draft alone.
- The preparation cases in `verification/E02/E02-P.test.mjs` assert them on a synthetic unsigned draft, evaluated by Aiken against the published script.

**Implementation evidence and remaining live seam:**
1. Synthetic-key cases check signing, byte preservation, financial refusals, per-input conflict handling, separate accounts, timing boundaries and safe errors.
2. A scoped loopback worker/client round trip uses a generated test key and the normal engine entry points.
3. The real seam remains gated on the independently approved account, Set grant, DR-5 and real-key/submission authorizations. Unit tests create no live evidence.

The pinned Node 22.22.0 APIs supply Ed25519 signing and monotonic timing. Existing `assemble` verifies the signature and proves byte preservation. Installed Mesh 2.0.1 CBOR APIs are checked against their source/types. [Node Ed25519 signing](https://nodejs.org/download/release/v22.22.0/docs/api/crypto.html#cryptosignalgorithm-data-key-callback), [Node monotonic clock](https://nodejs.org/download/release/v22.22.0/docs/api/process.html#processhrtimebigint), [Mesh transaction APIs](https://github.com/MeshJS/mesh/blob/main/packages/mesh-transaction/README.md)

## macOS A1 provisioning with existing identities

Prepared on macOS 27.3 for the operator's admin terminal. The role names below are new OS service accounts. The owner, delegate and merchant remain the existing E07-D identities. The delegate key moves into signer custody. Stop all processes using that delegate key before the move and keep them stopped. The owner key stays in operator custody.

Commands were checked against this host's `dscl(1)`, `dseditgroup(8)`, `install(1)` and the merged E04 preflight. The standalone preflight bundle built and imported successfully. Privileged provisioning and key transfer have not been executed. Directory-service creation can stop partway. If a command fails, inspect the records and completed paths before resuming at the failed step. The initial absence checks deliberately stop a full replay over existing records.

Run the following blocks in one `/bin/bash` session from the E02 worktree. Choose unused numeric IDs automatically from the local user/group records. Provision during an exclusive administrator window so another administrator cannot allocate the same IDs concurrently. Each account uses the existing `staff` primary group and has a disabled password and login shell. Only the gateway is added to the dedicated IPC group. The signer owns the IPC directory and needs no supplementary IPC membership. Apple's directory-service examples describe these account attributes. [Apple Shell Scripting Primer](https://developer.apple.com/library/archive/documentation/OpenSource/Conceptual/ShellScripting/StartingPoints/StartingPoints.html)

```bash
set -euo pipefail
set +x
cd /Users/integral0830/warppact-work/wt/E02
export WP_SIGNER_USER=warppactsigner
export WP_GATEWAY_USER=warppactgateway
export WP_AGENT_USER=warppactagent
export WP_IPC_GROUP=warppactipc
export WP_E02P_ROOT=/opt/warppact-e02p
export WP_E02P_ALLOCATION=/Users/integral0830/warppact-ops/e02p-allocation.json
export WP_DELEGATE_KEY_FILE="$WP_E02P_ROOT/key/delegate.skey"
WP_SOURCE_NODE="$(command -v node)"
test "$("$WP_SOURCE_NODE" --version)" = v22.22.0
test ! -e "$WP_E02P_ROOT"
test ! -L "$WP_E02P_ROOT"
for role in "$WP_SIGNER_USER" "$WP_GATEWAY_USER" "$WP_AGENT_USER"; do
  if dscl . -read "/Users/$role" >/dev/null 2>&1; then
    echo "Role already exists. Inspect it before resuming." >&2
    exit 1
  fi
done
if dscl . -read "/Groups/$WP_IPC_GROUP" >/dev/null 2>&1; then
  echo "IPC group already exists. Inspect it before resuming." >&2
  exit 1
fi
WP_NEXT_ID="$(
  { dscl . -list /Users UniqueID; dscl . -list /Groups PrimaryGroupID; } |
    awk 'BEGIN {n=500} $2+0>n {n=$2} END {print n+1}'
)"
sudo -v
for role in "$WP_SIGNER_USER" "$WP_GATEWAY_USER" "$WP_AGENT_USER"; do
  sudo dscl . -create "/Users/$role"
  sudo dscl . -create "/Users/$role" UniqueID "$WP_NEXT_ID"
  sudo dscl . -create "/Users/$role" PrimaryGroupID 20
  sudo dscl . -create "/Users/$role" GeneratedUID "$(uuidgen)"
  sudo dscl . -create "/Users/$role" RealName "$role"
  sudo dscl . -create "/Users/$role" NFSHomeDirectory /var/empty
  sudo dscl . -create "/Users/$role" UserShell /usr/bin/false
  sudo dscl . -create "/Users/$role" Password '*'
  sudo dscl . -create "/Users/$role" IsHidden 1
  WP_NEXT_ID=$((WP_NEXT_ID + 1))
done
sudo dseditgroup -o create -i "$WP_NEXT_ID" "$WP_IPC_GROUP"
sudo dseditgroup -o edit -a "$WP_GATEWAY_USER" -t user "$WP_IPC_GROUP"

sudo install -d -o root -g wheel -m 0755 "$WP_E02P_ROOT"
sudo install -d -o root -g wheel -m 0755 "$WP_E02P_ROOT/tools"
sudo install -d -o "$WP_SIGNER_USER" -g "$WP_IPC_GROUP" -m 02750 "$WP_E02P_ROOT/signer"
sudo install -d -o "$WP_SIGNER_USER" -g staff -m 0700 "$WP_E02P_ROOT/key"
sudo install -d -o "$WP_GATEWAY_USER" -g staff -m 0700 "$WP_E02P_ROOT/gateway"
sudo install -d -o "$WP_AGENT_USER" -g staff -m 0700 "$WP_E02P_ROOT/agent"
sudo chmod -N "$WP_E02P_ROOT" "$WP_E02P_ROOT/tools" "$WP_E02P_ROOT/signer" \
  "$WP_E02P_ROOT/key" "$WP_E02P_ROOT/gateway" "$WP_E02P_ROOT/agent"

WP_BUILD_DIR="$(mktemp -d /private/tmp/e02p-a1-tools.XXXXXX)"
node_modules/.bin/esbuild off-chain/gateway/src/signer-ipc.ts \
  --bundle --platform=node --format=esm --outfile="$WP_BUILD_DIR/signer-tools.mjs"
sudo install -o root -g wheel -m 0755 "$WP_SOURCE_NODE" "$WP_E02P_ROOT/tools/node"
sudo install -o root -g wheel -m 0644 "$WP_BUILD_DIR/signer-tools.mjs" "$WP_E02P_ROOT/tools/signer-tools.mjs"
sudo install -o root -g wheel -m 0644 "$WP_E02P_ALLOCATION" "$WP_E02P_ROOT/tools/allocation.json"
export WP_NODE="$WP_E02P_ROOT/tools/node"
sudo -u "$WP_SIGNER_USER" env -i PATH=/usr/bin:/bin \
  "$WP_NODE" --disable-sigusr1 --version
```

The root-owned Node copy removes the signer's dependency on the operator's nvm home. On this host, `otool -L` showed only Apple system libraries for the Node binary. The bundled tool exposes E04's existing `createIpcSecret` and `prepareSignerEnvironment` without requiring access to the operator's checkout. Generate the IPC authentication secret as the signer. It authenticates IPC and creates no blockchain identity.

```bash
sudo -u "$WP_SIGNER_USER" env -i PATH=/usr/bin:/bin \
  "$WP_NODE" --disable-sigusr1 --input-type=module - \
  "$WP_E02P_ROOT/tools/signer-tools.mjs" "$WP_E02P_ROOT/signer/ipc.key" <<'JS'
import {pathToFileURL} from 'node:url';
const {createIpcSecret}=await import(pathToFileURL(process.argv[2]).href);
createIpcSecret(process.argv[3]);
console.log('IPC secret created with the merged E04 implementation');
JS
```

Enter the existing delegate key's local path privately at the prompt. Transfer only that delegate key. The file must already be a regular, single-link file at mode 0600. The move preserves its restrictive mode. The original path disappears on success. This transfers the local copy's custody. The operator must confirm that other copies and previous processes cannot sign concurrently. Run the key self-check immediately after the move. A failed check leaves the key in the protected destination for operator investigation.

```bash
read -r -p 'Existing E07-D delegate key path (local path only): ' WP_EXISTING_DELEGATE_KEY
sudo test -f "$WP_EXISTING_DELEGATE_KEY"
sudo test ! -L "$WP_EXISTING_DELEGATE_KEY"
test "$(sudo stat -f '%Lp' "$WP_EXISTING_DELEGATE_KEY")" = 600
test "$(sudo stat -f '%l' "$WP_EXISTING_DELEGATE_KEY")" = 1
sudo test ! -e "$WP_DELEGATE_KEY_FILE"
sudo test ! -L "$WP_DELEGATE_KEY_FILE"
sudo env -i PATH=/usr/bin:/bin "$WP_NODE" --input-type=module - \
  "$WP_EXISTING_DELEGATE_KEY" "$WP_E02P_ROOT/tools/allocation.json" <<'JS'
import {createPrivateKey,createPublicKey} from 'node:crypto';
import {readFileSync} from 'node:fs';
const e=JSON.parse(readFileSync(process.argv[2],'utf8'));
if(e.type!=='PaymentSigningKeyShelley_ed25519'||!/^5820[0-9a-f]{64}$/.test(e.cborHex??''))throw new Error('Source key format refused');
const key=createPrivateKey({key:Buffer.from('302e020100300506032b657004220420'+e.cborHex.slice(4),'hex'),format:'der',type:'pkcs8'});
const actual='5820'+Buffer.from(createPublicKey(key).export({format:'jwk'}).x,'base64url').toString('hex');
if(actual!==JSON.parse(readFileSync(process.argv[3],'utf8')).delegateVkeyCborHex)throw new Error('Source is not the allocated delegate key');
console.log('Source delegate public identity matched before custody transfer');
JS
sudo mv -n "$WP_EXISTING_DELEGATE_KEY" "$WP_DELEGATE_KEY_FILE"
sudo test ! -e "$WP_EXISTING_DELEGATE_KEY"
sudo chown "$WP_SIGNER_USER":staff "$WP_DELEGATE_KEY_FILE"
sudo chmod -N "$WP_DELEGATE_KEY_FILE"
unset WP_EXISTING_DELEGATE_KEY

sudo -u "$WP_SIGNER_USER" env -i PATH=/usr/bin:/bin \
  "$WP_NODE" --disable-sigusr1 --input-type=module - \
  "$WP_DELEGATE_KEY_FILE" "$WP_E02P_ROOT/tools/allocation.json" <<'JS'
import {createPrivateKey,createPublicKey} from 'node:crypto';
import {readFileSync,lstatSync} from 'node:fs';
const s=lstatSync(process.argv[2]);
if(!s.isFile()||s.nlink!==1||(s.mode&0o777)!==0o600||s.uid!==process.getuid())throw new Error('Key metadata refused');
const e=JSON.parse(readFileSync(process.argv[2],'utf8'));
if(e.type!=='PaymentSigningKeyShelley_ed25519'||!/^5820[0-9a-f]{64}$/.test(e.cborHex??''))throw new Error('Key format refused');
const key=createPrivateKey({key:Buffer.from('302e020100300506032b657004220420'+e.cborHex.slice(4),'hex'),format:'der',type:'pkcs8'});
const actual='5820'+Buffer.from(createPublicKey(key).export({format:'jwk'}).x,'base64url').toString('hex');
const expected=JSON.parse(readFileSync(process.argv[3],'utf8')).delegateVkeyCborHex;
if(actual!==expected)throw new Error('Delegate public identity mismatch');
console.log(JSON.stringify({delegateVkeyCborHex:actual,keySelfCheck:'passed as signer user'}));
JS
```

Collect the public A1 layout evidence. Numeric group checks must show gateway membership and agent exclusion. Directory-service or identity-query errors stop the commands. Inspect `ls -lde` output for unexpected ACL entries on parents, directories and files. The E04 preflight does not detect ACLs.

```bash
id "$WP_SIGNER_USER"
id "$WP_GATEWAY_USER"
id "$WP_AGENT_USER"
WP_IPC_GID="$(dscl . -read "/Groups/$WP_IPC_GROUP" PrimaryGroupID | awk '{print $2}')"
WP_GATEWAY_GROUPS="$(id -G "$WP_GATEWAY_USER")"
WP_AGENT_GROUPS="$(id -G "$WP_AGENT_USER")"
case " $WP_GATEWAY_GROUPS " in
  *" $WP_IPC_GID "*) echo gateway-in-ipc ;;
  *) exit 1 ;;
esac
case " $WP_AGENT_GROUPS " in
  *" $WP_IPC_GID "*) exit 1 ;;
  *) echo agent-outside-ipc ;;
esac
WP_PRIMARY_MEMBERS="$(dscl . -search /Users PrimaryGroupID "$WP_IPC_GID")"
test -z "$WP_PRIMARY_MEMBERS"
sudo stat -f '%Su:%Sg %Mp%Lp %N' "$WP_E02P_ROOT" "$WP_E02P_ROOT/signer" \
  "$WP_E02P_ROOT/signer/ipc.key" "$WP_E02P_ROOT/key" "$WP_DELEGATE_KEY_FILE" \
  "$WP_E02P_ROOT/gateway" "$WP_E02P_ROOT/agent"
sudo ls -lde /opt "$WP_E02P_ROOT" "$WP_E02P_ROOT/signer" \
  "$WP_E02P_ROOT/signer/ipc.key" "$WP_E02P_ROOT/key" "$WP_DELEGATE_KEY_FILE"
sudo -u "$WP_GATEWAY_USER" test -r "$WP_E02P_ROOT/signer/ipc.key"
if sudo -u "$WP_AGENT_USER" test -r "$WP_E02P_ROOT/signer/ipc.key"; then exit 1; fi
if sudo -u "$WP_GATEWAY_USER" test -r "$WP_DELEGATE_KEY_FILE"; then exit 1; fi
if sudo -u "$WP_AGENT_USER" test -r "$WP_DELEGATE_KEY_FILE"; then exit 1; fi
```

Post only the identity-only DR-1 output, layout/membership output and signer-user self-check result for A1 approval. Record the operator's confirmation of exclusive delegate custody. A1 stays pending until the lead approves the complete packet. A2–A5 and the later real-key/Pay checkpoints retain their individual approvals. The signer process starts only after the approved A3 time-sync checks and implementation prerequisites.

## A2 unsigned funding preparation from an operator snapshot

After explicit A1 approval, `verification/E02/prepare-funding.mjs` builds the A2 review artifact from the public allocation and public operator snapshot. It uses the pinned Mesh 2.0.1 offline builder and E07's existing transaction-preview decoder. It reads public files and emits unsigned CBOR plus the complete decoded preview in a new JSON file. The snapshot supplies Preprod genesis data, matching collection tips, owner/delegate UTxOs and protocol parameters. Its owner and delegate addresses must match the allocation, and the delegate pool must be empty before the initial funding draft.

The user approved exactly two separate 5 tADA outputs to the existing delegate enterprise address. Select a single owner funding input while preserving distinct owner collateral and fee-headroom UTxOs of at least 5 tADA each. The draft returns all remaining input value after the pool and bounded fee to the owner. The helper checks output minima, value conservation, required owner signer, signed-size allowance and fee of at most 2 tADA against the decoded CBOR. The owner-funding draft uses a 600-slot validity interval for operator review and transaction-specific authorization.

From the E02 root, using the supplied 2026-12-11 23:19 UTC snapshot, the selected references are the owner change from the earlier funding split, its separate collateral output, and owner change from the accepted account Create. The destination must be a new file in an operator-selected writable directory.

```bash
node verification/E02/prepare-funding.mjs \
  /Users/integral0830/warppact-ops/e02p-allocation.json \
  /Users/integral0830/warppact-ops/a2-preprod-snapshot.json \
  '41eaf9ff13c48ea87cdd8739a256e6b1b92a68f503f665dab325ae84f04320b8#4' \
  '41eaf9ff13c48ea87cdd8739a256e6b1b92a68f503f665dab325ae84f04320b8#2' \
  'cdc2593f8fc5ed8c9dc71cc0ad1db09b8c96ac32ad4c5f91d1fdabc163e40245#1' \
  /private/tmp/e02p-a2-review/funding-review.unsigned.json

node --test verification/E02/prepare-funding.test.mjs
```

The JSON records the source allocation/snapshot hashes, capture time, draft time, chain tip, preserved owner references, planned delegate references, full inputs/outputs, fee, change, required signer, validity bounds, body hash and unsigned CBOR. Current unspent status relies on the supplied snapshot. Before any later signing request, refresh and revalidate the funding input, preserved operating UTxOs, empty delegate pool, protocol parameters and validity interval. Expired bytes require a new unsigned draft and review of its exact transaction identity. A2 approval and each later transaction authorization remain explicit operator decisions. A3 engine integration retains its own checkpoint.

The builder APIs were checked against the installed `node_modules/@meshsdk/transaction/README.md`, TypeScript declarations and the official Mesh source documentation. [Mesh transaction builder](https://github.com/MeshJS/mesh/blob/main/packages/mesh-transaction/README.md)

### A2 operator signing and single submission after transaction-specific authorization

The acting lead approved the allocation and structure. Signing and broadcast each require the later transaction-specific authorization. The following commands are for the human operator after that authorization, bound to the exact body hash in the refreshed review. They have not been executed. If the validity window expires, return for a fresh snapshot, unsigned draft and authorization of its resulting body hash. Keep A3–A5 approvals in place.

Run in the E02 root with the pinned Node version. Set `WP_A2_APPROVED_TXID` only to the body hash explicitly authorized by the lead. The paths below name the refreshed review and its preserved public source snapshot. The owner key remains in operator custody.

```bash
set -euo pipefail
set +x
cd /Users/integral0830/warppact-work/wt/E02
export WP_A2_UNSIGNED=/private/tmp/e02p-a2-review/funding-authorization.unsigned.json
export WP_A2_SNAPSHOT=/private/tmp/e02p-a2-review/a2-refreshed-source.json
export WP_E02P_ALLOCATION=/Users/integral0830/warppact-ops/e02p-allocation.json
read -r -p 'Transaction-specific authorized body hash: ' WP_A2_APPROVED_TXID
export WP_A2_APPROVED_TXID
export WP_A2_SIGNED="/private/tmp/e02p-a2-review/$WP_A2_APPROVED_TXID.signed.cbor"
chmod 0700 /private/tmp/e02p-a2-review
read -r -p 'Existing operator-controlled owner key path: ' WP_OWNER_KEY_FILE
export WP_OWNER_KEY_FILE
read -r -s -p 'Existing Blockfrost Preprod project ID: ' BLOCKFROST_PROJECT_ID
echo
export BLOCKFROST_PROJECT_ID

node --input-type=module - <<'JS'
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {buildFundingDraft} from './verification/E02/prepare-funding.mjs';
import {loadExternalSigningKey,verifyExternalKeyHash,buildPreprodProfile,PREPROD_DEFAULTS} from './release/frontend.mjs';
import {keySigner,signWitnesses,addWitnesses,signedKeyHashes} from '@meshsdk/transaction';
import {deserializeTx,readTransactionItems} from '@meshsdk/core-cst';
const env=process.env,approved=env.WP_A2_APPROVED_TXID;
if(!/^[0-9a-f]{64}$/.test(approved??''))throw new Error('Explicit authorized body hash required');
const draft=JSON.parse(readFileSync(env.WP_A2_UNSIGNED,'utf8'));
const allocationBytes=readFileSync(env.WP_E02P_ALLOCATION),snapshotBytes=readFileSync(env.WP_A2_SNAPSHOT);
const sha=b=>createHash('sha256').update(b).digest('hex');
if(sha(allocationBytes)!==draft.sourceHashes.allocationSha256||sha(snapshotBytes)!==draft.sourceHashes.snapshotSha256)throw new Error('Reviewed public inputs changed');
const rebuilt=await buildFundingDraft({allocation:JSON.parse(allocationBytes),snapshot:JSON.parse(snapshotBytes),
  inputRef:draft.preview.inputs[0].ref,collateralRef:draft.preservedOwnerOutputs[0].ref,
  feeHeadroomRef:draft.preservedOwnerOutputs[1].ref,nowMs:Date.parse(draft.draftedAt)});
if(rebuilt.unsignedTxCborHex!==draft.unsignedTxCborHex||rebuilt.preview.txId!==approved)throw new Error('Unsigned bytes differ from the authorized body');
if(Date.now()<Date.parse(rebuilt.validityTimes.from)||Date.now()+15000>=Date.parse(rebuilt.validityTimes.until))throw new Error('Validity requires refreshed review');
if(!env.BLOCKFROST_PROJECT_ID)throw new Error('Read-only Preprod revalidation credential required');
await buildPreprodProfile({network:'preprod',projectId:env.BLOCKFROST_PROJECT_ID});
const get=async(path,optional=false)=>{
  const response=await fetch(PREPROD_DEFAULTS.providerUrl+path,{method:'GET',redirect:'error',credentials:'omit',
    headers:{project_id:env.BLOCKFROST_PROJECT_ID,accept:'application/json'},signal:AbortSignal.timeout(10000)});
  if(optional&&response.status===404)return null;
  if(response.status!==200)throw new Error('Read-only pre-signing revalidation failed');
  return response.json();
};
const rows=await get('/addresses/'+rebuilt.preview.inputs[0].address+'/utxos?count=100&page=1');
const expected=[{ref:rebuilt.preview.inputs[0].ref,lovelace:rebuilt.preview.inputs[0].value.lovelace},...rebuilt.preservedOwnerOutputs];
for(const item of expected){
  const row=rows.find(r=>r.tx_hash+'#'+r.output_index===item.ref);
  if(!row||row.address!==rebuilt.preview.inputs[0].address||row.amount.length!==1||row.amount[0].unit!=='lovelace'||row.amount[0].quantity!==item.lovelace||
    row.data_hash||row.inline_datum||row.reference_script_hash)throw new Error('Funding or preserved owner UTxO changed before signing');
}
const delegate=await get('/addresses/'+rebuilt.preview.outputs[0].address+'/utxos?count=100&page=1',true);
if(delegate!==null&&(!Array.isArray(delegate)||delegate.length))throw new Error('Delegate state requires reconciliation before signing');
const liveParams=await get('/epochs/latest/parameters');
const source=JSON.parse(snapshotBytes);
for(const field of ['epoch','min_fee_a','min_fee_b','coins_per_utxo_size','max_tx_size','max_val_size']){
  if(String(liveParams[field])!==String(source.protocolParameters[field]))throw new Error('Protocol parameters require refreshed review');
}
const tip=await get('/blocks/latest');
if(BigInt(tip.slot)>=BigInt(rebuilt.preview.validityInterval.invalidHereafter)||Date.now()+15000>=Date.parse(rebuilt.validityTimes.until))throw new Error('Validity requires refreshed review before key loading');
const owner=rebuilt.preview.requiredSigners[0];
const key=loadExternalSigningKey(env.WP_OWNER_KEY_FILE,process.cwd(),owner);
if(verifyExternalKeyHash(key,owner)!==owner)throw new Error('Owner key hash must be verified before signing');
const witness=await signWitnesses(keySigner(key),draft.unsignedTxCborHex);
const signed=await addWitnesses(draft.unsignedTxCborHex,witness);
const hashes=await signedKeyHashes(signed);
const original=readTransactionItems(draft.unsignedTxCborHex),result=readTransactionItems(signed);
if(String(deserializeTx(signed).getId())!==approved||hashes.length!==1||hashes[0]!==owner||
  !Buffer.from(original.top.items[0]).equals(Buffer.from(result.top.items[0])))throw new Error('Signed body or owner witness mismatch');
writeFileSync(env.WP_A2_SIGNED,Buffer.from(signed,'hex'),{flag:'wx',mode:0o600});
console.log(JSON.stringify({txId:approved,signedFile:env.WP_A2_SIGNED,submitted:false}));
JS
```

After the separate submission authorization, use the existing Blockfrost credential privately in the operator shell. The next command verifies network identity, current funding/collateral/headroom UTxOs, an empty delegate address, protocol parameters, signature and remaining validity. It makes one POST. A durable exclusive marker is created before that POST. Any failed or ambiguous result requires read-only reconciliation of the same transaction ID. Preserve the marker and signed bytes. Concurrent or repeated invocations stop on the existing marker.

```bash
node --input-type=module - <<'JS'
import {readFileSync,openSync,writeSync,fsyncSync,closeSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {buildPreprodProfile,PREPROD_DEFAULTS} from './release/frontend.mjs';
import {deserializeTx,transactionPrototypeFromHex} from '@meshsdk/core-cst';
import {signedKeyHashes} from '@meshsdk/transaction';
const env=process.env,approved=env.WP_A2_APPROVED_TXID;
if(!/^[0-9a-f]{64}$/.test(approved??'')||!env.BLOCKFROST_PROJECT_ID)throw new Error('Transaction-specific approval and provider credential required');
const draft=JSON.parse(readFileSync(env.WP_A2_UNSIGNED,'utf8'));
const source=JSON.parse(readFileSync(env.WP_A2_SNAPSHOT,'utf8'));
const signed=readFileSync(env.WP_A2_SIGNED),signedHex=signed.toString('hex');
const keys=await signedKeyHashes(signedHex);
const owner='d565800ae0dac7b5ff425a68a06603c9250395806f03fd60b5e7b09a';
if(String(deserializeTx(signedHex).getId())!==approved||String(deserializeTx(draft.unsignedTxCborHex).getId())!==approved||!deserializeTx(signedHex).isValid()||keys.length!==1||keys[0]!==owner)throw new Error('Signed transaction differs from authorized owner body');
await buildPreprodProfile({network:'preprod',projectId:env.BLOCKFROST_PROJECT_ID});
const get=async(path,optional=false)=>{
  const response=await fetch(PREPROD_DEFAULTS.providerUrl+path,{method:'GET',redirect:'error',credentials:'omit',
    headers:{project_id:env.BLOCKFROST_PROJECT_ID,accept:'application/json'},signal:AbortSignal.timeout(10000)});
  if(optional&&response.status===404)return null;
  if(response.status!==200)throw new Error('Read-only revalidation failed');
  return response.json();
};
const ownerAddress='addr_test1vr2ktqq2urdv0d0lgfdx3grxq0yj2qu4sphs8ltqkhnmpxsk4wyuc';
const delegateAddress='addr_test1vpqtk7lj34cfks93axca6nk5qgngs0rzv238w2c4yj29mysy498h4';
const rows=await get('/addresses/'+ownerAddress+'/utxos?count=100&page=1');
const expected=[{ref:draft.preview.inputs[0].ref,lovelace:'9924827723'},...draft.preservedOwnerOutputs];
for(const item of expected){
  const row=rows.find(r=>r.tx_hash+'#'+r.output_index===item.ref);
  if(!row||row.address!==ownerAddress||row.amount.length!==1||row.amount[0].unit!=='lovelace'||row.amount[0].quantity!==item.lovelace||
    row.data_hash||row.inline_datum||row.reference_script_hash)throw new Error('Funding or preserved owner UTxO changed');
}
const delegate=await get('/addresses/'+delegateAddress+'/utxos?count=100&page=1',true);
if(delegate!==null&&(!Array.isArray(delegate)||delegate.length))throw new Error('Delegate state requires reconciliation');
const params=await get('/epochs/latest/parameters');
for(const field of ['epoch','min_fee_a','min_fee_b','coins_per_utxo_size','max_tx_size','max_val_size']){
  if(String(params[field])!==String(source.protocolParameters[field]))throw new Error('Protocol parameters require refreshed review');
}
if(await get('/txs/'+approved,true)!==null)throw new Error('Transaction already observed. Reconcile without submission');
const tip=await get('/blocks/latest');
if(BigInt(tip.slot)>=BigInt(draft.preview.validityInterval.invalidHereafter)||
  Date.now()<Date.parse(draft.validityTimes.from)||Date.now()+10000>=Date.parse(draft.validityTimes.until))throw new Error('Validity requires refreshed review');
if(signed.length>Number(params.max_tx_size))throw new Error('Signed size exceeds protocol limit');
if(BigInt(transactionPrototypeFromHex(signedHex).body.fee)<BigInt(params.min_fee_a)*BigInt(signed.length)+BigInt(params.min_fee_b))throw new Error('Signed fee is below the current minimum');
const marker=join(dirname(env.WP_A2_UNSIGNED),approved+'.submit-attempt.json');
const fd=openSync(marker,'wx',0o600);
try{writeSync(fd,JSON.stringify({txId:approved,state:'reconciliation_required',attemptedAt:new Date().toISOString()})+'\n');fsyncSync(fd);}finally{closeSync(fd);}
const dir=openSync(dirname(marker),'r');try{fsyncSync(dir);}finally{closeSync(dir);}
const response=await fetch(PREPROD_DEFAULTS.providerUrl+'/tx/submit',{method:'POST',redirect:'error',credentials:'omit',
  headers:{project_id:env.BLOCKFROST_PROJECT_ID,'content-type':'application/cbor'},body:signed,signal:AbortSignal.timeout(15000)});
if(response.status!==200)throw new Error('Submission outcome requires reconciliation. Preserve marker and signed bytes');
if(await response.json()!==approved)throw new Error('Submission identity requires reconciliation');
console.log(JSON.stringify({txId:approved,status:'submitted_pending',marker}));
JS
unset BLOCKFROST_PROJECT_ID WP_OWNER_KEY_FILE
```

Read-only reconciliation queries `/txs/<approved body hash>` and checks its `block_height` against `/blocks/latest`, then verifies `/blocks/<block_height>` matches the transaction's block hash. Inclusion plus one newer canonical block meets depth 2. Save the confirmed outputs and explicitly rotate the public allocation references to the two delegate outputs. A timeout, 404 or uncertain submission response keeps reconciliation required. The marker prevents another POST and remains in the private operator directory. A new transaction after an ambiguous outcome requires an explicit resolution and authorization.

## A3 operator evidence collection after confirmed A2

A2 is accepted by the acting lead with transaction `554d0e6e8473fa586290d0a7ba2d9aab891fbc3150fcca4bcfcafb8c3220ef5e` at depth 3. The public allocation now names delegate fee output `#0`, collateral output `#1` and proposed owner Create seed `#2`. The seed choice is subject to the A3 read and A4 preview. Owner collateral and fee headroom have their own preserved references in the allocation.

Run these blocks in one Bash operator shell from E02. They collect public evidence through read-only commands. The provider credential remains in the operator shell. The scripts load no signing key and start no signer, gateway or owner service. A3 requires evidence review and explicit lead approval afterward. Retain A4 Create and A5 Set approvals, the signer implementation requirements and strict CI.

```bash
set -euo pipefail
set +x
cd /Users/integral0830/warppact-work/wt/E02
test "$(node --version)" = v22.22.0
test "$(npm --version)" = 10.9.4
npm run build --workspace @warppact/v1
npm run build --workspace @warppact/engine
export WP_RUNTIME_DIR=/Users/integral0830/warppact-ops
export WP_E02P_ALLOCATION="$WP_RUNTIME_DIR/e02p-allocation.json"
export WP_MANIFEST="$PWD/release/preprod/manifest-v1.json"
export WP_A3_EVIDENCE="$(mktemp -d "$WP_RUNTIME_DIR/a3-evidence.XXXXXX")"
cp "$WP_E02P_ALLOCATION" "$WP_A3_EVIDENCE/allocation.json"
cp "$WP_MANIFEST" "$WP_A3_EVIDENCE/manifest-v1.json"
date -u '+%Y-%m-%d %H:%M:%S UTC' | tee "$WP_A3_EVIDENCE/started-at.txt"
shasum -a 256 "$WP_E02P_ALLOCATION" "$WP_MANIFEST" | tee "$WP_A3_EVIDENCE/source-hashes.txt"
read -r -s -p 'Existing Blockfrost Preprod project ID: ' BLOCKFROST_PROJECT_ID
echo
export BLOCKFROST_PROJECT_ID
```

The next block performs the mandatory time checks. The macOS `sntp -t 5` invocation queries time without changing the clock. Its reported offset must be within ±1 s. Unrecognized output, failed NTP access or failed provider/skew checks stop evidence collection. The tip check permits local clock minus latest block time from −2 through 120 seconds. Repeat these checks after sleep, resume or a clock change before any later signer start.

```bash
/usr/bin/sntp -t 5 time.apple.com 2>&1 | tee "$WP_A3_EVIDENCE/ntp.txt"
python3 - <<'PY'
import json,os,re
from pathlib import Path
text=(Path(os.environ['WP_A3_EVIDENCE'])/'ntp.txt').read_text()
matches=re.findall(r'([+-]\d+(?:\.\d+)?)\s+\+/-\s+(\d+(?:\.\d+)?)',text)
if not matches or any(abs(float(offset))>1 for offset,_ in matches):
    raise SystemExit('A3 stopped. NTP offset must be recognized and within +/-1 second.')
result={'ntpOffsetSeconds':[float(offset) for offset,_ in matches],'checks':'passed'}
(Path(os.environ['WP_A3_EVIDENCE'])/'ntp-check.json').write_text(json.dumps(result,indent=2)+'\n')
print(json.dumps(result))
PY
printf 'project_id: %s\n' "$BLOCKFROST_PROJECT_ID" |
  curl --fail --silent --show-error --retry 0 --connect-timeout 5 --max-time 15 \
    -H @- https://cardano-preprod.blockfrost.io/api/v0/blocks/latest > "$WP_A3_EVIDENCE/tip.json"
node --input-type=module - <<'JS'
import {readFileSync,writeFileSync} from 'node:fs';
const dir=process.env.WP_A3_EVIDENCE,tip=JSON.parse(readFileSync(dir+'/tip.json','utf8'));
if(!Number.isSafeInteger(tip.time)||!Number.isSafeInteger(tip.height)||!Number.isSafeInteger(tip.slot)||!Number.isSafeInteger(tip.epoch)||!Number.isSafeInteger(Date.now()))throw new Error('Invalid tip/time evidence');
const delta=Math.round(Date.now()/1000)-tip.time;
if(delta < -2||delta > 120)throw new Error('A3 stopped. Clock skew or stale tip');
const result={localMinusTipSeconds:delta,height:tip.height,slot:tip.slot,blockHash:tip.hash,epoch:tip.epoch,checks:'passed'};
writeFileSync(dir+'/tip-time-check.json',JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify(result,null,2));
JS
```

The final block verifies manifest/checkpoint provenance and invokes the exact DR-1 and DR-3 snippets below, saving their public output. DR-3 checks the live seed, delegate fee/collateral, owner collateral/headroom, complete delegate holdings and live construction parameters. The accepted checkpoint hash and slot are independently published in the official Preprod peer snapshot. Its accepted height mapping is recorded in E07-D. [Official peer snapshot](https://book.world.dev.cardano.org/environments/preprod/peer-snapshot.json)

```bash
node --input-type=module - <<'JS'
import {readFileSync,writeFileSync} from 'node:fs';
import {PREPROD_DEFAULTS} from './release/frontend.mjs';
const a=JSON.parse(readFileSync(process.env.WP_E02P_ALLOCATION,'utf8'));
const m=JSON.parse(readFileSync(process.env.WP_MANIFEST,'utf8'));
if(m.network!=='preprod'||a.genesisHash!==m.genesisHash||a.genesisHash!==PREPROD_DEFAULTS.shelleyGenesisHash||
  a.checkpoint.height!==PREPROD_DEFAULTS.checkpoint.height||a.checkpoint.hash!==PREPROD_DEFAULTS.checkpoint.hash)throw new Error('Manifest or checkpoint mismatch');
const refs=[a.seedRef,a.feeRef,a.collateralRef,a.ownerCollateralRef,a.ownerFeeHeadroomRef];
if(refs.some(r=>typeof r!=='string')||new Set(refs).size!==5)throw new Error('Five distinct allocated owner/delegate references required');
const result={genesisHash:a.genesisHash,checkpoint:a.checkpoint,checkpointSources:PREPROD_DEFAULTS.checkpoint.sources,
  deploymentApproval:'E07-D / PR #46 / b450fa6, accepted by the acting technical lead',checks:'passed'};
writeFileSync(process.env.WP_A3_EVIDENCE+'/provenance.json',JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify(result,null,2));
JS
python3 - <<'PY'
import os,re,subprocess
from pathlib import Path
text=Path('off-chain/engine/README.md').read_text()
out=Path(os.environ['WP_A3_EVIDENCE'])
secret=os.environ.get('BLOCKFROST_PROJECT_ID','')
if not secret:
    raise SystemExit('A3 stopped. Operator provider credential is absent.')
for name in ['DR-1','DR-3']:
    match=re.search(r'^'+name+r":\n```sh\nnode --input-type=module - <<'JS'\n(.*?)\nJS\n```",text,re.S|re.M)
    if not match:
        raise SystemExit('A3 stopped. Runbook snippet missing.')
    result=subprocess.run(['node','--input-type=module','-'],input=match.group(1),text=True,capture_output=True)
    public=(result.stdout+result.stderr).replace(secret,'[redacted]')
    (out/(name.lower()+'.txt')).write_text(public)
    print(public,end='')
    if result.returncode:
        raise SystemExit('A3 stopped. '+name+' failed. Preserve evidence and report the failure.')
print('A3 read-only evidence collected at '+str(out))
PY
unset BLOCKFROST_PROJECT_ID
printf 'Public A3 evidence directory: %s\n' "$WP_A3_EVIDENCE"
```

Return the public evidence directory path or its source hashes, provenance, NTP/time checks and full DR-1/DR-3 output. A failed check leaves A3 pending. The live commands have not been run by the executor. The accepted signer design still requires per-input equivocation protection, decoded body TTL validation, fixed 241 s monotonic quarantine, bounded fee/collateral, protected key use and fail-closed time sync. E02-P acceptance retains strict CI and its real script-payer evidence. A4–A5 require their own reviewed previews and approvals.

### A4 account target under the approved E02-P runbook

A4 targets an independently instantiated E02 smart account. The allocated seed is `554d0e6e8473fa586290d0a7ba2d9aab891fbc3150fcca4bcfcafb8c3220ef5e#2`. E07-D's existing account was instantiated with seed `41eaf9ff13c48ea87cdd8739a256e6b1b92a68f503f665dab325ae84f04320b8#0`. The protocol derives account identity from the owner key hash and unique seed, so the fresh seed produces its own applied script identity, script address and marker policy. [Canonical account identity](../../planning/04-FINANCIAL-PROTOCOL.md)

This follows the approved independent H1 E02-P allocation. It uses the existing validator blueprint, owner identity, delegate identity and merchant identity. The Create preview will allocate 25,000,000 lovelace principal plus 5,000,000 reserve, with costs paid externally and owner change returned separately. E02 builders use inline applied scripts under the approved D1 decision. A4 needs DR-2 identity derivation, a fresh unsigned Create preview, explicit transaction-specific authorization, canonical confirmation and a saved descriptor. Those steps remain pending. Reusing the E07-D account would require an explicit lead revision of the account target, descriptor, allocation and applicable checkpoints. That revision has not been authorized.

### A4 unsigned Create preview (DR-4P) and offline verification (DR-4V)

Prepared 2026-12-12 for the lead's A4 request. These blocks only build and inspect an unsigned Create for the independent account (seed `554d0e6e…#2`). Nothing is signed or sent, and the delegate and owner keys are never read. Only Block 1 uses the network (Blockfrost reads). Run both from the E02 worktree root after the A3 build commands (`npm ci`, `tsc -p shared/v1`, `npm run build -w @warppact/engine`), with Node 22.22.0. The Create seed `#2` is the only fee input offered to the builder, so the owner's preserved collateral `41eaf9ff…#2` and fee-headroom `cdc2593f…#1` UTxOs cannot be spent. `41eaf9ff…` is E07-D's funding split transaction, not its creation transaction: `41eaf9ff…#0` was E07-D's seed (already spent by the E07-D Create) and `41eaf9ff…#2` is that split's plain owner collateral output. E07-D's creation transaction is `cdc2593f…0245`: its `#0` is the E07-D account output and its `#1` is the owner change preserved here as fee headroom. Spending `cdc2593f…#0` would require the E07-D script witness, which Block 2 refuses: every input must be a plain ADA output at the owner address (a script output fails), the transaction must have exactly one script witness (the new account's script) and the E07-D script hash must not appear.

**Important limits.** (1) The preview carries a short validity window (about 30 slots), so it expires within about a minute. It is for review of structure, value and datum. It is not the transaction the owner will sign. The DR-4 page rebuilds a fresh Create for the CIP-30 wallet, which re-verifies the draft in the page, so the txId will differ. After A4 approval the lead should compare the page's Create summary (seed, script address, 30 tADA, marker, fee, collateral) with this review, or rerun Blocks 1–2 immediately before signing. (2) Block 1 was syntax-checked only. It has not run against Preprod because that needs the operator's credential. Block 2's verifier was exercised offline against a synthetic Create built by the engine, and refused all five tampered cases tried (wrong principal, spent preserved UTxO, E07-D script reference, wrong signer, altered fee).

```sh
# Block 1 (needs the operator's Blockfrost key in this shell; read-only; prints no credential). Builds the UNSIGNED Create. Nothing is signed or sent.
export A4_OUT="$HOME/warppact-ops/a4-preview.$(date -u +%Y%m%dT%H%M%SZ)"; mkdir -p "$A4_OUT"
export WP_E02P_ALLOCATION="$HOME/warppact-ops/e02p-allocation.json"
[ -n "$BLOCKFROST_PROJECT_ID" ] || { printf 'Blockfrost key: '; read -rs BLOCKFROST_PROJECT_ID; echo; export BLOCKFROST_PROJECT_ID; }
node --input-type=module - <<'JS'
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {Cbor,CborArray,CborBytes,CborUInt} from '@harmoniclabs/cbor';
import {addressBytes,enterpriseAddress} from '@warppact/v1';
import {createBlockfrostProvider,createScriptSource,createEngineRuntime} from '@warppact/engine';
const a=JSON.parse(readFileSync(process.env.WP_E02P_ALLOCATION,'utf8')),projectId=process.env.BLOCKFROST_PROJECT_ID;
if(!projectId)throw new Error('refused: BLOCKFROST_PROJECT_ID is not set in this shell');
if(!/^[0-9a-f]{64}$/.test(a.genesisHash??'')||!/^[0-9]+$/.test(a.checkpoint?.height??'')||!/^[0-9a-f]{64}$/.test(a.checkpoint?.hash??''))throw new Error('refused: genesisHash and checkpoint come from the accepted E07-D manifest');
if(a.principal!=='25000000'||a.reserve!=='5000000')throw new Error('refused: A4 is 25 tADA principal plus 5 tADA reserve');
const profile={network:'preprod',baseUrl:'https://cardano-preprod.blockfrost.io/api/v0',genesisHash:a.genesisHash,checkpoint:a.checkpoint,projectId,
  genesis:{networkMagic:1,systemStartMs:'1654041600000',epochLength:432000,slotLengthMs:'1000'},era:{zeroTimeMs:'1655769600000',zeroSlot:'86400',slotLengthMs:'1000',ttlSlots:'30'}};
const blueprint=readFileSync('blueprint/warppact-v1.json','utf8'),blueprintHash=createHash('sha256').update(blueprint).digest('hex');
if(blueprintHash!=='ed71b822a6778832aaa1dbe95a6d38e5b43389b22aa72ad796065201b199baae')throw new Error('refused: blueprint is not the G1 publication');
const ownerKeyHash=Buffer.from(addressBytes(a.ownerAddress).slice(1,29)).toString('hex'),ownerAddress=enterpriseAddress(ownerKeyHash);
const provider=createBlockfrostProvider(profile);
const scripts=await createScriptSource({blueprint,blueprintHash,network:'preprod',genesisHash:provider.genesisHash});
const runtime=createEngineRuntime({ownerKeyHash,provider,scripts,descriptors:[],clock:()=>BigInt(Date.now()),signer:null,delegateFunds:null});
const [seed,collateral]=await provider.resolve([a.seedRef,a.ownerCollateralRef]);
const cbor=u=>{if(u.datum||u.script||Object.keys(u.value).length!==1||u.address!==ownerAddress)throw new Error('refused: owner input must be plain ADA at the owner address');
  return Buffer.from(Cbor.encode(new CborArray([new CborArray([new CborBytes(Buffer.from(u.txHash,'hex')),new CborUInt(u.outputIndex)]),
    new CborArray([new CborBytes(Buffer.from(addressBytes(u.address))),new CborUInt(u.value.lovelace)])])).toBuffer()).toString('hex');};
// Only the Create seed is offered as a fee input, so the preserved collateral and fee-headroom UTxOs cannot be spent.
const built=await runtime.owner.build({descriptor:null,ownerAction:{kind:'Create',ownerKeyHash,seedRef:a.seedRef,principal:a.principal,reserve:a.reserve},
  walletUtxos:[cbor(seed)],changeAddress:ownerAddress,collateralUtxos:[cbor(collateral)]});
const out={builtAtUtc:new Date().toISOString(),draft:built.draft,summary:built.summary,inputCbor:[cbor(seed)],collateralCbor:[cbor(collateral)]};
writeFileSync(process.env.A4_OUT+'/a4-create-preview.json',JSON.stringify(out,null,1));
console.log(JSON.stringify({file:process.env.A4_OUT+'/a4-create-preview.json',txId:built.summary.txId??null,fee:built.draft.fee,collateralAtRisk:built.draft.collateralAtRisk,validToSlot:built.draft.validToSlot,
  sha256:createHash('sha256').update(JSON.stringify(out,null,1)).digest('hex')},null,1));
JS
unset BLOCKFROST_PROJECT_ID
```

```sh
# Block 2 (offline: no key, no network). Anyone can rerun it on the saved preview, including the lead. It runs the same verifyCreate that the signing CLI runs.
node --input-type=module - "$A4_OUT/a4-create-preview.json" <<'JS'
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import * as v from '@warppact/v1';
import {createScriptSource} from '@warppact/engine';
import {verifyCreate} from './verification/E02/owner-keyfile.mjs';
const a=JSON.parse(readFileSync(process.env.WP_E02P_ALLOCATION,'utf8')),preview=JSON.parse(readFileSync(process.argv[2],'utf8'));
const manifest=JSON.parse(readFileSync('release/preprod/manifest-v1.json','utf8'));
const blueprint=readFileSync('blueprint/warppact-v1.json','utf8'),blueprintHash=createHash('sha256').update(blueprint).digest('hex');
if(blueprintHash!=='ed71b822a6778832aaa1dbe95a6d38e5b43389b22aa72ad796065201b199baae')throw new Error('refused: blueprint is not the G1 publication');
const ownerKeyHash=Buffer.from(v.addressBytes(a.ownerAddress).slice(1,29)).toString('hex');
const instance=await (await createScriptSource({blueprint,blueprintHash,network:'preprod',genesisHash:a.genesisHash})).derive(ownerKeyHash,a.seedRef);
const report=verifyCreate({draft:preview.draft,inputCbor:preview.inputCbor,collateralCbor:preview.collateralCbor,expect:{ownerAddress:v.enterpriseAddress(ownerKeyHash),ownerKeyHash,
  seedRef:a.seedRef,ownerCollateralRef:a.ownerCollateralRef,ownerFeeHeadroomRef:a.ownerFeeHeadroomRef,e07dSeedRef:manifest.parameters.seedRef,e07dScriptHash:manifest.appliedScriptHash,
  scriptHash:instance.scriptHash,scriptAddress:instance.address,principal:a.principal,reserve:a.reserve}});
console.log(JSON.stringify({accountId:'preprod:'+instance.scriptHash+'.5750',...report},null,1));
JS
```

**Checks Block 2 enforces (in order).** The body hash recomputes to the transaction id and to the draft's `bodyCborHex`; the transaction has no signatures and is valid; network id absent or testnet; the seed is spent; every input and the collateral are plain ADA at the owner address, and the collateral is exactly the preserved `41eaf9ff…#2`; the preserved fee-headroom UTxO, the E07-D seed `41eaf9ff…#0` are not spent, and spending the E07-D account output `cdc2593f…#0` is refused because it is not a plain ADA output at the owner address (and would need the E07-D script witness); exactly one required signer, the owner key hash; output 0 pays the DR-2 script address (`addr_test1wq6w8zey5z08ve293kymx3hckegy7gsc5zkk76t50xtvcws0pudnu`) exactly 30,000,000 lovelace plus exactly one marker `34e38b24…5750`, with no reference script; its inline datum equals the canonical initial datum (version 1, seq 0, reserve 5,000,000, no ceiling, spent 0, disabled, no delegate or merchant, cap 0, expiry 0); optional output 1 is plain ADA to the owner; the mint is exactly one `5750` marker under the account script; no withdrawals, certificates or donation; inputs equal outputs plus fee; fee at most 2 tADA and equal to the draft; collateral at risk at most 5 tADA and equal to the draft; collateral return plain ADA to the owner; ttl present and equal to `validToSlot`; the script witness is the account script and there is exactly one Mint redeemer; the E07-D script hash does not appear in the transaction.

### A4/A5 operator signing with the protected owner key file (DEC-E02-P-OWNER-SIGNING)

Operator-only. The owner `d565…b09a` is controlled by the protected `owner.skey`, not a CIP-30 wallet. The CLI is `verification/E02/owner-keyfile.mjs`. It is implemented and tested with synthetic keys on a fake chain (`node --test verification/E02/owner-keyfile.test.mjs`). The agent that wrote it never reads the key and never runs it against Preprod. CIP-30 owner acceptance remains a separate mandatory requirement and this does not replace it.

What it does, in order: refuses if an attempt marker exists; loads the key (mode 0600, regular file, outside the repository, no symlink) and refuses unless it derives exactly `d565800ae0dac7b5ff425a68a06603c9250395806f03fd60b5e7b09a`; rebuilds the Create fresh with only the seed `554d0e6e…#2` as a fee input and `41eaf9ff…#2` as collateral, with `ttlSlots` 120 (the engine cap is ttl × slot ≤ 120 s); runs every Block 2 check on that fresh body and refuses on any mismatch; prints the txId, seed, script address, lovelace and marker, datum hex, fee, collateral ref and risk, validity and signer; asks you to type `SIGN <first 16 hex of txId>`; signs; checks the signed body bytes are byte-identical to the reviewed body, exactly one vkey witness is present, it is the owner's, and the signature verifies; asks you to type `SUBMIT <first 16 hex>`; writes a 0600 attempt marker `$WP_RUNTIME_DIR/e02p-a4-attempt.json` (txId, signed CBOR sha256, validity, time) before broadcasting; submits exactly once with no retry of any kind; polls for canonical depth ≥ 2 through the provider's block-hash-checked `verifyCreation`; and writes the public descriptor to `$WP_RUNTIME_DIR/e02p-descriptor.json`, validated by `schemas.descriptor`. Declining either prompt exits with nothing submitted. A network error, a non-200 answer or a mismatching acknowledgement stops with `RECONCILE_REQUIRED` and keeps the marker. The CLI never prints key bytes and withholds unexpected error details.

```sh
# A4 Create. Run only after the TL has approved this exact Create. Runs in the operator's own shell.
export WP_E02P_ALLOCATION="$HOME/warppact-ops/e02p-allocation.json"
export WP_OWNER_KEY_FILE="<absolute path to owner.skey, mode 0600, outside the repo>"
export WP_RUNTIME_DIR="<absolute runtime directory outside the repo, e.g. $HOME/warppact-ops/e02p-runtime>"
[ -n "$BLOCKFROST_PROJECT_ID" ] || { printf 'Blockfrost key: '; read -rs BLOCKFROST_PROJECT_ID; echo; export BLOCKFROST_PROJECT_ID; }
node verification/E02/owner-keyfile.mjs create
unset BLOCKFROST_PROJECT_ID
```

The marker also holds the public descriptor. If the process dies after submit or the wait times out (`PENDING_CONFIRMATION`), run `node verification/E02/owner-keyfile.mjs confirm` with `WP_E02P_ALLOCATION`, `WP_RUNTIME_DIR` and the Blockfrost key set. It is read-only: it loads no key, asks nothing, never submits, polls for depth ≥ 2 and writes the descriptor with O_EXCL and mode 0600. Just before writing the marker the CLI reads the tip slot and stops with `EXPIRED` (no marker, no submit; start again) if the slot is within 10 of the ttl slot. **Submit results (DEC-E02D-1).** The provider reports exactly one of four categories, and the CLI prints it with a sanitized diagnostic (stage, method, endpoint path only, HTTP status or network kind, and the provider's short error reason with credentials and any hex longer than a txId removed). The CLI writes the category into the attempt marker and keeps the marker in every case. `POST /tx/submit` is sent at most once and is never retried; identity and other reads (GET) are retried at most 4 attempts, 400/1200/2800 ms apart, only on 404 of a block lookup, 429, 5xx or a network error.

|Category|Meaning|What to do|
|---|---|---|
|`NOT_SUBMITTED`|An identity read failed before the submit request, so the POST was never sent and the transaction cannot be included.|Reconcile read-only. After the ttl slot has passed and the seed is still unspent, archive the marker and ask for a new approval.|
|`REJECTED`|The provider answered 4xx (a 400 carries the ledger reason; 429 is rate limiting), so the transaction was not accepted.|Read the reason, fix the cause, reconcile read-only, then archive the marker and ask for a new approval.|
|`ACKNOWLEDGED`|200 with the expected txId.|Wait for depth ≥ 2 (the CLI does; `confirm` resumes).|
|`AMBIGUOUS`|A network error or timeout after the POST began, a 5xx, a malformed body or a mismatching acknowledgement.|Do not resubmit. Look the txId up read-only: if seen run `confirm`; if not seen after the ttl slot and the seed is unspent, archive the marker and ask for a new approval.|

`node verification/E02/owner-keyfile.mjs diagnose` (set `WP_E02P_ALLOCATION`, `WP_RUNTIME_DIR` and the Blockfrost key) is read-only: it loads no key, asks nothing and never submits. It refuses if a live attempt marker exists. It runs the identity reads and prints each result sanitized, rebuilds a fresh unsigned Create exactly as `create` does and runs every verification check, then evaluates that unsigned body through `POST /utils/txs/evaluate` (evaluation only, one request, no retry) and prints the per-redeemer execution units or the sanitized failure.

If an attempt marker exists, the CLI refuses to build or submit and prints the read-only reconcile steps. If the transaction is seen, wait for depth and stop. If it is not seen, the ttl slot has passed and the seed is still unspent, the operator may move the marker to an archive name by hand (never delete it) and start a new, separately approved attempt. The exit status is 2 for a declined prompt or invalid input and 1 for any other failure.

## A6 signer launcher and A7 first Pay (prepared; each needs its own TL authorization)

**What it is.** `verification/E02/signer-launch.mjs` (DEC-A6-SIGNER-LAUNCHER) runs the accepted backend (`src/signer.ts`) behind E04's worker and startup preflight, as the signer OS user. The same process serves an authenticated status channel, `signer-status.sock`, beside `signer.sock`: it answers only `READY` or `BUSY` with `quarantineEndsAtMs`. Every process start is `BUSY` for a full 241 s. It is never shortened or bypassed, and no merchant quote is requested and no Pay is built before `READY`. E04's `gateway main.js signer` is not used.

**Connection settings for E03 (public).** Signing socket `$WP_E02P_ROOT/signer/signer.sock`; status socket `$WP_E02P_ROOT/signer/signer-status.sock`; secret `ipc.key` beside them; directory `signer:IPC group`, mode 02750; sockets mode 0660; only the gateway user is in the IPC group. Call `querySignerStatus({socketPath, secret})` from `@warppact/engine` before requesting a quote.

**0. Pinned, root-owned code (once; operator).** The signer and gateway users run only from this copy. Take the pins from the lead's message. Run steps 0 and 1 in one `/bin/bash` session (`/bin/bash` first: a failed check ends that shell).

```sh
set -euo pipefail
export WP_E02P_ROOT=/opt/warppact-e02p WP_SIGNER_USER=warppactsigner WP_GATEWAY_USER=warppactgateway WP_AGENT_USER=warppactagent
export WP_IPC_GROUP=warppactipc WP_PINNED_SHA="<revision from the lead>"
BUILD="$(mktemp -d)"; git clone -q "$(git rev-parse --show-toplevel)" "$BUILD/repo"; cd "$BUILD/repo"
git checkout -q "$WP_PINNED_SHA"
for f in verification/E02/signer-launch.mjs off-chain/engine/src/signer.ts off-chain/engine/src/blockfrost.ts verification/E02/owner-keyfile.mjs; do shasum -a 256 "$f"; done   # compare with the lead's hashes
npm ci && node_modules/typescript/bin/tsc -p shared/v1 && npm run build -w @warppact/engine && npm run build -w @warppact/gateway
sudo test ! -e "$WP_E02P_ROOT/repo"            # never overwrite an earlier copy
sudo cp -R "$BUILD/repo" "$WP_E02P_ROOT/repo"; sudo chown -R root:wheel "$WP_E02P_ROOT/repo"; sudo chmod -R go-w,go+rX "$WP_E02P_ROOT/repo"
# The gateway user builds the Pay, and the engine runs `aiken` from PATH: give it a root-owned copy of the pinned binary.
sudo install -o root -g wheel -m 0755 "$HOME/.aiken/versions/v1.1.24/aiken-aarch64-apple-darwin/aiken" "$WP_E02P_ROOT/tools/aiken"
shasum -a 256 "$WP_E02P_ROOT/tools/aiken"   # 49ecb9d12452d97a4ae8a25e66f930cd26f486e708b6296eb1f42a919c1bb717
```

**1. Signer settings (operator, after A5 confirms; read-only).** Public values from a fresh confirmed read of the Set successor. The delegate Pay UTxOs are the only inputs; owner, headroom and E07-D references are refused.

```sh
cd "$WP_E02P_ROOT/repo"
export WP_E02P_ALLOCATION="$HOME/warppact-ops/e02p-allocation.json" WP_RUNTIME_DIR="$HOME/warppact-ops/e02p-runtime"
export WP_OWNER_DESCRIPTOR="$WP_RUNTIME_DIR/e02p-descriptor.json" WP_SIGNER_SOCKET="$WP_E02P_ROOT/signer/signer.sock"
export WP_SIGNER_UID="$(id -u "$WP_SIGNER_USER")" WP_GATEWAY_UID="$(id -u "$WP_GATEWAY_USER")" WP_AGENT_UID="$(id -u "$WP_AGENT_USER")"
export WP_IPC_GID="$(dscl . -read "/Groups/$WP_IPC_GROUP" PrimaryGroupID | awk '{print $2}')"
[ -n "${BLOCKFROST_PROJECT_ID:-}" ] || { printf 'Blockfrost key: '; read -rs BLOCKFROST_PROJECT_ID; echo; export BLOCKFROST_PROJECT_ID; }
"$WP_E02P_ROOT/tools/node" verification/E02/signer-launch.mjs config
sudo install -o "$WP_SIGNER_USER" -g "$WP_IPC_GROUP" -m 0640 "$WP_RUNTIME_DIR/signer-config.json" "$WP_E02P_ROOT/signer/signer-config.json"
sudo install -o root -g wheel -m 0644 "$WP_E02P_ALLOCATION" "$WP_E02P_ROOT/tools/allocation.json"
sudo install -o root -g wheel -m 0644 "$WP_OWNER_DESCRIPTOR" "$WP_E02P_ROOT/tools/descriptor.json"
```

**2. Start the signer (A6 authorization; its own terminal, stays in the foreground).** `ipc.key` comes from the A1 step. It prints the earliest `READY` time in UTC. Ctrl-C stops it; a restart waits 241 s again.

```sh
cd / && sudo -u "$WP_SIGNER_USER" env -i PATH=/usr/bin:/bin HOME=/var/empty LANG=C TMPDIR=/tmp USER="$WP_SIGNER_USER" LOGNAME="$WP_SIGNER_USER" \
  WP_MODE=live WP_NETWORK=preprod WP_RUNTIME_DIR="$WP_E02P_ROOT/signer" WP_SIGNER_SOCKET="$WP_E02P_ROOT/signer/signer.sock" \
  WP_DELEGATE_KEY_FILE="$WP_E02P_ROOT/key/delegate.skey" WP_MANIFEST="$WP_E02P_ROOT/repo/release/preprod/manifest-v1.json" \
  "$WP_E02P_ROOT/tools/node" --disable-sigusr1 "$WP_E02P_ROOT/repo/verification/E02/signer-launch.mjs" start
```

**3. Health (gateway user, second terminal).** Exit 0 only when `READY`.

```sh
cd / && sudo -u "$WP_GATEWAY_USER" env -i PATH=/usr/bin:/bin WP_SIGNER_SOCKET="$WP_E02P_ROOT/signer/signer.sock" \
  "$WP_E02P_ROOT/tools/node" "$WP_E02P_ROOT/repo/verification/E02/signer-launch.mjs" health --wait
```

**A6 evidence the TL posts:** the pinned revision and four hashes; the `config` line (source state, authority end); the layout check of the "Protected signer environment" section; the signer's "BUSY until …" and "READY at …" lines; the `health` output. None of these contains key or IPC material.

**4. A7 preview (operator, read-only, no signer).** In the step 1 shell: `"$WP_E02P_ROOT/tools/node" verification/E02/signer-launch.mjs preview-pay`. It prints the DR-5 facts after checking the exact body: the inputs are the current account state and `554d0e6e…#0`; collateral `…#1`; the required signer is the delegate; the successor datum equals the Pay transition; the merchant gets exactly 2,000,000 lovelace; ADA change returns to the delegate; fee ≤ 2 tADA; collateral ≤ 5 tADA; value is conserved; `spentAfter` 2,000,000 and `remainingAfter` 8,000,000.

**5. A7 Pay (separate authorization; gateway user; the signer is `READY`).** The key is pasted at a hidden prompt, so it is not in the process list. The command builds fresh, checks, asks `SIGN <txId16>`, has the signer process sign, asks `SUBMIT <txId16>`, writes a 0600 marker, submits once with no retry, then waits read-only for depth ≥ 2. Answer promptly: the body is valid for 120 slots. After declining `SUBMIT`, the signer answers `BUSY` to a different body for that account state until the old one expires plus 30 s.

```sh
cd / && sudo -u "$WP_GATEWAY_USER" env -i PATH="$WP_E02P_ROOT/tools:/usr/bin:/bin" HOME=/var/empty WP_E02P_ROOT="$WP_E02P_ROOT" bash -c '
  printf "Blockfrost key: "; read -rs BLOCKFROST_PROJECT_ID; echo; export BLOCKFROST_PROJECT_ID
  export WP_E02P_ALLOCATION="$WP_E02P_ROOT/tools/allocation.json" WP_OWNER_DESCRIPTOR="$WP_E02P_ROOT/tools/descriptor.json"
  export WP_RUNTIME_DIR="$WP_E02P_ROOT/gateway" WP_SIGNER_SOCKET="$WP_E02P_ROOT/signer/signer.sock" WP_SMOKE_MODE=authorized
  exec "$WP_E02P_ROOT/tools/node" "$WP_E02P_ROOT/repo/verification/E02/signer-launch.mjs" pay'
```

Before `pay`, run the same block once with `preview-pay` in place of `pay` and without `WP_SMOKE_MODE`: it is read-only and proves the exact gateway environment (`aiken` on `PATH`, readable files, provider) without contacting the signer. `confirm-pay` (same environment, read-only) resumes the wait. On success it prints the txId, depth, the new account state, `spent`, remaining authority, the rotated delegate fee reference `<txId>#2` and the unchanged collateral: these are what E03 needs. On `NOT_SUBMITTED`, `REJECTED` or `AMBIGUOUS` the marker stays; reconcile read-only and ask for a new authorization. The E03 facilitator probe is a separate attempt with its own marker, and E02 never submits bytes the facilitator path owns.

### Signer pool rotation (after every confirmed Pay, and before E03-P)

A Pay consumes the delegate fee input, and the signer's pool is fixed for the life of its process, so the next payment needs new settings and a restart. The delegate's ADA change (`<Pay txId>#2`) is the next fee input; the collateral is unchanged. Rotate only after the Pay is confirmed (depth ≥ 2). No key is read and nothing is signed or submitted.

First pair after A7: `eabfae17708417fa205f5875a6690ae9a1e08d599ede6b3343796589039d66f8#2` (4,505,529 lovelace) with collateral `554d0e6e8473fa586290d0a7ba2d9aab891fbc3150fcca4bcfcafb8c3220ef5e#1`.

1. Stop the running signer with Ctrl-C in its terminal.
2. Operator shell (`/bin/bash`), the same code copy and pins as before:

```sh
set -euo pipefail
export WP_E02P_ROOT=/opt/warppact-e02p WP_SIGNER_USER=warppactsigner WP_GATEWAY_USER=warppactgateway WP_AGENT_USER=warppactagent WP_IPC_GROUP=warppactipc
export WP_NEXT_FEE_REF="<confirmed Pay txId>#2"
export WP_E02P_ALLOCATION="$HOME/warppact-ops/e02p-allocation.json" WP_RUNTIME_DIR="$HOME/warppact-ops/e02p-runtime"
cp "$WP_E02P_ALLOCATION" "$WP_E02P_ALLOCATION.before-${WP_NEXT_FEE_REF%%#*}"     # keep the previous one
"$WP_E02P_ROOT/tools/node" -e 'const fs=require("fs"),p=process.env.WP_E02P_ALLOCATION,r=process.env.WP_NEXT_FEE_REF;
if(!/^[0-9a-f]{64}#2$/.test(r))throw new Error("WP_NEXT_FEE_REF must be <txId>#2");
const a=JSON.parse(fs.readFileSync(p));a.feeRef=r;fs.writeFileSync(p,JSON.stringify(a,null,1));console.log("feeRef",a.feeRef,"collateralRef",a.collateralRef)'
export WP_OWNER_DESCRIPTOR="$WP_RUNTIME_DIR/e02p-descriptor.json" WP_SIGNER_SOCKET="$WP_E02P_ROOT/signer/signer.sock"
export WP_SIGNER_UID="$(id -u "$WP_SIGNER_USER")" WP_GATEWAY_UID="$(id -u "$WP_GATEWAY_USER")" WP_AGENT_UID="$(id -u "$WP_AGENT_USER")"
export WP_IPC_GID="$(dscl . -read "/Groups/$WP_IPC_GROUP" PrimaryGroupID | awk '{print $2}')"
[ -n "${BLOCKFROST_PROJECT_ID:-}" ] || { printf 'Blockfrost key: '; read -rs BLOCKFROST_PROJECT_ID; echo; export BLOCKFROST_PROJECT_ID; }
cd "$WP_E02P_ROOT/repo" && "$WP_E02P_ROOT/tools/node" verification/E02/signer-launch.mjs config
sudo install -o "$WP_SIGNER_USER" -g "$WP_IPC_GROUP" -m 0640 "$WP_RUNTIME_DIR/signer-config.json" "$WP_E02P_ROOT/signer/signer-config.json"
sudo install -o root -g wheel -m 0644 "$WP_E02P_ALLOCATION" "$WP_E02P_ROOT/tools/allocation.json"
unset BLOCKFROST_PROJECT_ID
```

`config` must report the Pay's successor `<txId>#0` as its source state; it refuses a fee input that is spent or not plain ADA at the delegate address.

3. Start the signer again (step 2 of the A6 runbook) and run `health --wait` (step 3). It is `BUSY` for a full 241 s, then `READY`. Only then request a quote or build a Pay.

**A5 preparation (read-only preview).** `diagnose-set` builds the unsigned Set through the same `prepareSet` code as `set`, runs the same `verifySet`, and prints: the txId, the spent account state and inputs, the collateral, the successor value and datum hex, the grant fields with the expiry in UTC, the fee, the collateral at risk, the validity, and one evaluation-only `POST /utils/txs/evaluate` (SPEND redeemer execution units). It loads no key, asks nothing, never submits, and refuses if a live A5 marker exists. It exits non-zero with `DIAGNOSE_FAILED` if any identity read or the evaluation fails. `set-expiry --grant FILE` stamps the expiry and needs no key, provider or credential. `set` and `diagnose-set` refuse a grant that names the owner fee headroom, the E07-D account or seed, or the delegate's own Pay UTxOs (the allocation's `feeRef` and `collateralRef`).

The grant file lives outside the repository with mode 0600. The approved expiry is 48 hours (172,800,000 ms) from the `set` run, so stamp it right before `diagnose-set` and again right before `set`. The helper prints the result in UTC. A fresh draft carries `expiryMs` `"0"`, which validation refuses, so nothing runs by accident. Consequence of the duration: payments must end before the expiry, and after it only a new owner Set (another owner fee) re-enables payment. 2 h leaves little room for the A6/A7 steps. 48 h covers them with margin, but the delegate's authority (at most the 10 tADA ceiling and the 3 tADA cap) stays open longer unless the owner revokes it.

```sh
# Operator shell. Pin the reviewed revision and files first (values come from the lead's message).
test "$(git rev-parse HEAD)" = "$WP_PINNED_SHA" || { echo 'wrong revision'; exit 1; }
test "$(shasum -a 256 verification/E02/owner-keyfile.mjs | cut -d' ' -f1)" = "$WP_PINNED_KEYFILE_SHA256" || { echo 'owner-keyfile.mjs differs'; exit 1; }
test "$(shasum -a 256 off-chain/engine/src/blockfrost.ts | cut -d' ' -f1)" = "$WP_PINNED_PROVIDER_SHA256" || { echo 'blockfrost.ts differs'; exit 1; }
npm ci && node_modules/typescript/bin/tsc -p shared/v1 && npm run build -w @warppact/engine
export WP_E02P_ALLOCATION="$HOME/warppact-ops/e02p-allocation.json"
export WP_RUNTIME_DIR="$HOME/warppact-ops/e02p-runtime"
export WP_OWNER_DESCRIPTOR="$WP_RUNTIME_DIR/e02p-descriptor.json"
export WP_A5_GRANT="$HOME/warppact-ops/e02p-a5-grant.json"      # copy of the reviewed draft, 0600, outside the repo
[ -n "$BLOCKFROST_PROJECT_ID" ] || { printf 'Blockfrost key: '; read -rs BLOCKFROST_PROJECT_ID; echo; export BLOCKFROST_PROJECT_ID; }
# 1. Preview (read-only; no key):
node verification/E02/owner-keyfile.mjs set-expiry --grant "$WP_A5_GRANT"
node verification/E02/owner-keyfile.mjs diagnose-set --grant "$WP_A5_GRANT"
# 2. Only after the TL's A5 authorization. Re-stamp the expiry, then sign and submit (needs WP_OWNER_KEY_FILE, 0600, outside the repo):
node verification/E02/owner-keyfile.mjs set-expiry --grant "$WP_A5_GRANT"
export WP_OWNER_KEY_FILE="<absolute path to owner.skey>"
node verification/E02/owner-keyfile.mjs set --grant "$WP_A5_GRANT"
unset BLOCKFROST_PROJECT_ID
```

**A5 Set is prepared and not authorized.** `node verification/E02/owner-keyfile.mjs set --grant <file>` uses the same flow, markers (`e02p-a5-attempt.json`) and prompts, plus `WP_OWNER_DESCRIPTOR` (the public descriptor from A4). There is no default grant. The file must be exactly `limit`, `cap`, `delegate`, `merchant`, `expiryMs`, `feeRef` and `collateralRef`. Validation: `0 < cap ≤ limit`; delegate equals the allocated delegate key hash and starts `40bb7bf2`; merchant is a payment-key address that differs from the owner and delegate; expiry is at least one hour in the future; `feeRef` and `collateralRef` are distinct plain-ADA owner UTxOs and never the preserved fee headroom or an E07-D reference. Do not run it until the TL approves the grant file at A5.

## E02-P Preprod account provisioning on H1: operator runbook

For the human operator. Prepared before E07-D; **nothing here has run against Preprod**. E02 does not create, read or export the operator's keys, does not submit transactions and starts no real E02-P integration until the lead formally accepts E07-D. Each checkpoint below names who approves it. A step is not done until its approval is recorded on PR #21 or in the ledger.

Run every command from the E02 worktree root (`$HOME/warppact-work/wt/E02`) after `npm ci`, `node_modules/typescript/bin/tsc -p shared/v1` and `npm run build -w @warppact/engine` succeed. The commands use only the pinned toolchain: Node 22.22.0, npm 10.9.4, Aiken 1.1.24+bacbeb3 and the locked repository packages. cardano-cli is not installed on H1 and is not needed. `node --test verification/E02/E02-P.test.mjs` (DR-0) reruns the synthetic unsigned Pay checks with no network and no key.

### Identities

For macOS role provisioning and transfer of the existing delegate key, use [the A1 commands](#macos-a1-provisioning-with-existing-identities). The lead approved an E02-P-only extension of the E07-D owner key-file exception in the 2026-12-12 H1 session. The existing owner key stays under human operator control with all DEC-E07D-3 safeguards, including exact owner-hash verification, protected custody and individual transaction approvals. This approval resolves owner custody for E02-P. CIP-30 owner and recovery acceptance still requires its own evidence. Each live transaction requires separate authorization.

All identities are disposable, Preprod-only and used for nothing else. The owner, delegate and merchant payment keys must all be different. The validator's Set refuses a delegate equal to the owner, or a merchant equal to either.

|Identity|What it is|Provided by|Public values E02 needs|
|---|---|---|---|
|Owner|Existing E07-D owner key under operator custody for E02-P, using the lead-approved task-only exception. The normal CIP-30 flow uses single-address mode so seed, fee inputs, collateral and change share one payment key|Operator|Change address (`ownerAddress`); its key hash is derived|
|Delegate|One Ed25519 payment key held only in the signer's key file|Operator, privately|Public key (`delegateVkeyCborHex`); key hash and enterprise address are derived|
|Merchant|A key-controlled enterprise address (`addr_test1v…`) for the approved quote|E03|`merchantAddress`|
|Signer, gateway, agent|Three different non-root OS users, plus one dedicated IPC group (E04 layout below)|Operator|None|
|Provider|One Blockfrost project for the Cardano preprod network|Operator|None. The project ID is a secret|

Owner payouts (Withdraw, Close) go to the owner's **enterprise** address `ownerPayoutAddress`, which DR-1 prints. It uses the same key, but a wallet that only tracks base addresses may not show it.

### Delegate key file

- **Supported format:** a cardano-cli TextEnvelope, JSON `{"type":"PaymentSigningKeyShelley_ed25519","description":…,"cborHex":"5820<64 hex>"}`, which holds the 32-byte Ed25519 seed.
- **Not supported:** extended or HD keys (`PaymentExtendedSigningKeyShelley_ed25519_bip32`), mnemonics, wallet exports, encrypted or bech32 `ed25519_sk` keys, and any key that has been used anywhere else.
- **File rules:** a regular file, not a link, owned by the signer user, mode 0600, created under `umask 077` and never `chmod`-ed afterwards. It sits in a directory owned by the signer user with mode 0700, outside every git checkout, and the signer process alone reaches it through `WP_DELEGATE_KEY_FILE`.
- **Never:** paste it, print it, put it in an operator env file, send it to an agent or committing executor, or back it up into the repository.

`WP_NODE` is the absolute path of a Node 22.22.0 binary that the signer user can execute. An nvm install inside the operator's home usually is not. To generate a key with the pinned Node, run this as the signer user. It writes the key file and prints **only** the public key:

```sh
sudo -u "$WP_SIGNER_USER" sh -c 'umask 077; "$1" --input-type=module - "$0"' "$WP_DELEGATE_KEY_FILE" "$WP_NODE" <<'JS'
// Operator only, run as the signer user under umask 077. Writes a new key file; prints only the public key.
import {generateKeyPairSync} from 'node:crypto';
import {writeFileSync} from 'node:fs';
const {privateKey,publicKey}=generateKeyPairSync('ed25519'),raw=(k,f)=>Buffer.from(k.export({format:'jwk'})[f],'base64url').toString('hex');
writeFileSync(process.argv[2],JSON.stringify({type:'PaymentSigningKeyShelley_ed25519',description:'Payment Signing Key',
  cborHex:'5820'+raw(privateKey,'d')},null,4)+'\n',{flag:'wx',mode:0o600});
console.log(JSON.stringify({delegateVkeyCborHex:'5820'+raw(publicKey,'x')}));
JS
```

To check a key file made elsewhere (for example by cardano-cli on another machine) and get its public key, run this as the signer user. It refuses a wrong mode, owner or format, and never echoes file content:

```sh
sudo -u "$WP_SIGNER_USER" "$WP_NODE" --input-type=module - "$WP_DELEGATE_KEY_FILE" <<'JS'
// Operator only, run as the signer user: prints the public key of the delegate key file, never the key.
import {createPrivateKey,createPublicKey} from 'node:crypto';
import {readFileSync,statSync} from 'node:fs';
const file=process.argv[2],s=statSync(file),fail=m=>{throw new Error('Key check refused: '+m);};
if(!s.isFile()||(s.mode&0o777)!==0o600||s.uid!==process.getuid())fail('the key file must be a regular file, mode 0600, owned by this user');
let e;try{e=JSON.parse(readFileSync(file,'utf8'));}catch{fail('not a JSON text envelope');}
if(e?.type!=='PaymentSigningKeyShelley_ed25519'||!/^5820[0-9a-f]{64}$/.test(e.cborHex??''))fail('unsupported key type or encoding');
const key=createPrivateKey({key:Buffer.from('302e020100300506032b657004220420'+e.cborHex.slice(4),'hex'),format:'der',type:'pkcs8'});
console.log(JSON.stringify({delegateVkeyCborHex:'5820'+Buffer.from(createPublicKey(key).export({format:'jwk'}).x,'base64url').toString('hex')}));
JS
```

Copy the printed `delegateVkeyCborHex` into the allocation file. It is public.

### UTxO allocation (approved: 25 tADA principal, 5 tADA reserve, at most 10 tADA delegate pool)

|Where|UTxO|Exact amount|Rules|
|---|---|---|---|
|Owner wallet|Create seed (`seedRef`)|At least 35 tADA, plain ADA|A plain ADA UTxO under the owner key. The owner builder spends it first. Create moves 30,000,000 lovelace (principal 25,000,000 + reserve 5,000,000) into the account, with the fee and change on top|
|Owner wallet|Owner fee headroom|At least 5 tADA, plain ADA|Pays the later owner fees: Set, Revoke, Withdraw, Close|
|Owner wallet|Owner collateral|5 tADA, ADA-only|Set as the wallet's collateral. Separate from the seed|
|Delegate enterprise address|Fee UTxO (`feeRef`)|5,000,000 lovelace, ADA-only|Covers a fee of at most 2 tADA plus ADA-only change back to the delegate|
|Delegate enterprise address|Collateral UTxO (`collateralRef`)|5,000,000 lovelace, ADA-only|Separate from the fee UTxO. At most 5 tADA is at risk per attempt; the return goes to the delegate|

Rules for the delegate pool:
- The fee and collateral UTxOs sum to exactly 10,000,000 lovelace. This is the inclusive cap the engine enforces (`mesh.ts` refuses more), and the same 5 + 5 shape the synthetic E02-P preparation cases test. Each must be at least 3 tADA.
- The delegate address holds **nothing else**, and DR-3 checks this. Never send faucet funds straight to it: fund it from the owner wallet with exactly these two outputs.
- There is no automatic refill.
- After a confirmed Pay, the fee UTxO is spent and its change becomes a new delegate UTxO. If phase 2 fails, the collateral is spent and its return becomes a new UTxO. Either way the pool references change. Fee and collateral selection stays explicit (decision 2026-12-11), so a human records the new references in the signer and gateway configuration and reruns DR-3 before the next attempt.

### Blockfrost

- **Endpoint:** `WP_PROVIDER_URL=https://cardano-preprod.blockfrost.io/api/v0` and `WP_NETWORK=preprod`.
- **Project ID:** goes in `BLOCKFROST_PROJECT_ID` in `$WP_RUNTIME_DIR/operator.env` (mode 0600, outside the checkout). Give it to the owner-service and gateway processes and to the dry-run shell only. E04's signer preflight refuses any variable outside its allowlist, so the signer never gets it. It must never reach an agent, a log, a manifest or a commit.
- **Loading it into a dry-run shell** without echoing it:
  ```sh
  export BLOCKFROST_PROJECT_ID="$(sed -n 's/^BLOCKFROST_PROJECT_ID=//p' "$WP_RUNTIME_DIR/operator.env")"
  ```
- **The engine's Preprod profile is fixed:** magic 1, system start 1654041600000 ms, epoch 432,000 slots, 1,000 ms slots, Shelley era zero slot 86,400 at 1655769600000 ms, and a TTL of 30 slots. The engine refuses any other era or magic. It checks `/genesis` and a checkpoint block on every read.
- **Two values the operator supplies** in the allocation file:
  - `genesisHash`: copied from the accepted E07-D manifest. Descriptors and recovery must share it.
  - `checkpoint {height, hash}`: one Preprod block at least 2,160 blocks deep, read from an explorer **other than Blockfrost**.
- **Also available:** E07's `node release/frontend.mjs --deploy-preflight --json --probe` checks the same key and network.

### Time sync (S1)

The signer's double-signing guard assumes the signer host's clock agrees with Preprod chain time to within M/2, which is 15 s with the default margin. The engine also refuses to build when the clock and the canonical tip disagree by more than the TTL (`validityWindow`). E04 is being asked to refuse sign requests in E04-T02 when the provider tip time and the local clock differ by more than M/2. The operator check below runs before A3 and again after any host sleep, resume or clock change. Run it in the dry-run shell. The project ID goes to curl on stdin, never on the command line:

```sh
sntp -t 5 time.apple.com   # macOS: the reported offset must be within ±1 s. Linux: timedatectl show -p NTPSynchronized --value must print yes
printf 'project_id: %s\n' "$BLOCKFROST_PROJECT_ID" | curl -fsS -H @- https://cardano-preprod.blockfrost.io/api/v0/blocks/latest \
 | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const d=Math.round(Date.now()/1000)-JSON.parse(s).time;console.log("local clock minus tip block time:",d,"s");process.exit(d<-2||d>120?1:0)})'
```

To pass:
- The NTP offset is within ±1 s.
- The local clock is not behind the latest block's time by more than 2 s.
- The tip is less than 120 s old. Preprod blocks arrive every 20 s on average, so an older tip means a stale provider or a wrong clock: stop and rerun.

Record both outputs (public) with the A3 evidence.

**Mandatory, fail closed (DEC-E02-SIGNER condition).** If time sync can't be established, the signer is not started and nothing is signed. That covers any of these:
- `sntp` or `timedatectl` fails or reports no sync;
- the offset is beyond ±1 s;
- the tip check exits non-zero or can't reach Blockfrost.

The signer has no provider and cannot read chain time itself. So this operator check gates every signer start, and E04-T02's proposed skew refusal is meant to gate each sign request. Rerun the check after any sleep, resume or clock change; if the signer is already running, stop it until the check passes again.

### Residual limitations of the signer guard (accepted for the hackathon, DEC-E02-SIGNER)

- **One signer per key is operational only.** It is enforced by this runbook and E04's socket liveness check, not by code; there is no instance lock. Never start the same key file under a second signer or at another socket path.
- **Chained unconfirmed inputs are not refused.** The signer does not refuse a body that spends an earlier attempt's unconfirmed output. That is not double-signing: each such body is an authorized payment bounded by the validator's budget and cap, and the honest gateway only builds from state at depth 2 or more. The provider-free signer cannot tell whether an input is current.
- **241 s of `BUSY` after every signer start.** For the fixed 241 s quarantine, every sign request (even a repeat of the same body) gets `BUSY`. A payment the gateway pipeline started in that window ends `failed` with `BUSY`, nothing paid; the agent retries with a new intent key afterwards. Plan restarts outside demo runs.
- **A fast clock is bounded only by OS time sync and the operator check.** The guard assumes the signer's clock is within M/2 (15 s) of chain time. A clock running more than M ahead could release a record while the earlier body is still valid. Only OS time sync, the mandatory check above and E04-T02's proposed skew refusal limit this; the signer itself cannot detect it.

### Protected signer environment

This follows E04's merged layout (`off-chain/gateway/README.md`, "Signer environment"); `prepareSignerEnvironment` enforces it at start.

|Path or setting|Owner:group|Mode|
|---|---|---|
|`$WP_E02P_ROOT` (for example `/opt/warppact-e02p`)|root:wheel|0755|
|`$WP_E02P_ROOT/signer`, holding `signer.sock` and `ipc.key`|signer:IPC group|02750|
|`ipc.key`, created by `node off-chain/gateway/dist/main.js create-ipc-secret <path>` as the signer user, after `npm run build -w @warppact/gateway`|signer:IPC group|0640|
|`$WP_E02P_ROOT/key`|signer|0700|
|`$WP_E02P_ROOT/key/delegate.skey` (`WP_DELEGATE_KEY_FILE`)|signer|0600|

- The gateway user is the only added member of the IPC group. The IPC group is nobody's primary group, and the agent user is not in it.
- Start the signer with `env -i` plus only `HOME LANG LOGNAME PATH TMPDIR USER WP_DELEGATE_KEY_FILE WP_MANIFEST WP_MODE WP_NETWORK WP_RUNTIME_DIR WP_SIGNER_SOCKET`, and with `node --disable-sigusr1`.
- The gateway must not inherit `WP_DELEGATE_KEY_FILE`, `WP_AGENT_TOKEN_FILE`, `WP_PAIRING_FILE`, `NODE_OPTIONS`, `NODE_PATH` or any `DYLD_*`/`LD_*` variable.
- Live start-up of the signer for E02-P is `verification/E02/signer-launch.mjs` (DEC-A6-SIGNER-LAUNCHER, "A6 signer launcher"); gateway wiring remains E04-T02's.

To check the layout on macOS (on Linux, use `stat -c '%U:%G %a %n'`):

```sh
id "$WP_SIGNER_USER"; id "$WP_GATEWAY_USER"; id "$WP_AGENT_USER"      # three different non-root uids
id -Gn "$WP_GATEWAY_USER" | tr ' ' '\n' | grep -qx "$WP_IPC_GROUP" && echo gateway-in-ipc
id -Gn "$WP_AGENT_USER" | tr ' ' '\n' | grep -qx "$WP_IPC_GROUP" || echo agent-outside-ipc
sudo stat -f '%Su:%Sg %Mp%Lp %N' "$WP_E02P_ROOT" "$WP_E02P_ROOT/signer" "$WP_E02P_ROOT/signer/ipc.key" "$WP_E02P_ROOT/key" "$WP_DELEGATE_KEY_FILE"
```

### Allocation file (public values only)

Keep `$WP_RUNTIME_DIR/e02p-allocation.json` outside the checkout and point `WP_E02P_ALLOCATION` at it. It is the single input to every dry run, and it holds no secret. Fields are added at the checkpoint shown:

```json
{"ownerAddress":"addr_test1…","delegateVkeyCborHex":"5820…","merchantAddress":"addr_test1v…",
 "seedRef":"<txid>#<i>","feeRef":"<txid>#<i>","collateralRef":"<txid>#<i>",
 "principal":"25000000","reserve":"5000000","feeLovelace":"5000000","collateralLovelace":"5000000",
 "genesisHash":"<from E07-D manifest>","checkpoint":{"height":"<n>","hash":"<64 hex>"},"payAmount":"2000000",
 "limit":"10000000","cap":"3000000","expiryMs":"<Set signing time in ms + 7200000>"}
```

### Unsigned dry runs

None of these can sign or submit: none loads a key, and DR-5 attaches no signer.

|Dry run|Network|Needs|Proves|
|---|---|---|---|
|DR-0|none|nothing|The synthetic unsigned Pay is accepted by Aiken, and changed states are refused|
|DR-1|none|identities; refs and amounts optional|Testnet addresses, distinct keys, pool ≤ 10 tADA, and principal and reserve printed for comparison with the approved mandate. Prints the derived key hashes and addresses|
|DR-2|none, pinned Aiken|owner, seed, genesisHash|The expected account identity (script hash, script address, accountId) before Create, derived from the published G1 blueprint|
|DR-3|Blockfrost, read-only|key, checkpoint|The seed, fee and collateral UTxOs exist unspent, plain ADA, with the declared amounts and keys, and the delegate address holds only the pool|
|DR-4|Blockfrost, read-only|key, operator code|The loopback owner service at `http://127.0.0.1:8522`. It builds unsigned Create, Set and other owner drafts for review. Declining in the wallet is the dry run; only the wallet can sign|
|DR-5|Blockfrost, read-only|confirmed account with Set grant, descriptor|An unsigned Pay draft from the delegate pool, with fee, collateral at risk, validity, inputs, required signer, script and outputs|

DR-1:
```sh
node --input-type=module - <<'JS'
// DR-1 public identities and allocation. No key, no network. Refs and amounts are optional until funding.
import {readFileSync} from 'node:fs';
import blake from 'blakejs';
import {addressBytes,addressKeyHash,enterpriseAddress} from '@warppact/v1';
const a=JSON.parse(readFileSync(process.env.WP_E02P_ALLOCATION,'utf8')),fail=m=>{throw new Error('DR-1 refused: '+m);};
const hex=b=>Buffer.from(b).toString('hex'),lovelace=s=>/^[1-9][0-9]{0,18}$/.test(s??'')?BigInt(s):fail('amounts are positive integer lovelace strings');
if(!/^5820[0-9a-f]{64}$/.test(a.delegateVkeyCborHex??''))fail('delegateVkeyCborHex must be 5820 + 32-byte public key');
const delegateKeyHash=hex(blake.blake2b(Buffer.from(a.delegateVkeyCborHex.slice(4),'hex'),undefined,28));
const owner=addressBytes(a.ownerAddress);
if(![0,2,6].includes(owner[0]>>4)||(owner[0]&15)!==0)fail('ownerAddress must be a testnet address with a payment key');
const ownerKeyHash=hex(owner.slice(1,29)),merchantKeyHash=addressKeyHash(a.merchantAddress);
if(new Set([ownerKeyHash,delegateKeyHash,merchantKeyHash]).size!==3)fail('owner, delegate and merchant keys must be distinct');
const out={ownerKeyHash,ownerPayoutAddress:enterpriseAddress(ownerKeyHash),delegateKeyHash,delegateAddress:enterpriseAddress(delegateKeyHash),merchantKeyHash};
const refs=[a.seedRef,a.feeRef,a.collateralRef];
if(refs.some(r=>r!==undefined)) {
  if(!refs.every(r=>/^[0-9a-f]{64}#(0|[1-9][0-9]{0,3})$/.test(r??''))||new Set(refs).size!==3)fail('seedRef, feeRef and collateralRef must be distinct txid#index');
  const [principal,reserve,fee,collateral]=[a.principal,a.reserve,a.feeLovelace,a.collateralLovelace].map(lovelace);
  if(fee<3000000n||collateral<3000000n||fee+collateral>10000000n)fail('pool: fee and collateral UTxOs each at least 3 tADA, together at most 10 tADA');
  out.principal=principal.toString();out.reserve=reserve.toString();out.pool=(fee+collateral).toString();
}
console.log(JSON.stringify({...out,checks:out.pool?'identities and allocation passed':'identities passed; allocation not yet supplied'},null,1));
JS
```

DR-2:
```sh
node --input-type=module - <<'JS'
// DR-2 expected account identity from the published G1 blueprint with pinned Aiken: no network.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {addressBytes} from '@warppact/v1';
import {createScriptSource} from '@warppact/engine';
const a=JSON.parse(readFileSync(process.env.WP_E02P_ALLOCATION,'utf8')),blueprint=readFileSync('blueprint/warppact-v1.json','utf8');
const blueprintHash=createHash('sha256').update(blueprint).digest('hex');
if(blueprintHash!=='ed71b822a6778832aaa1dbe95a6d38e5b43389b22aa72ad796065201b199baae')throw new Error('DR-2 refused: blueprint is not the G1 publication');
const ownerKeyHash=Buffer.from(addressBytes(a.ownerAddress).slice(1,29)).toString('hex');
const scripts=await createScriptSource({blueprint,blueprintHash,network:'preprod',genesisHash:a.genesisHash});
const i=await scripts.derive(ownerKeyHash,a.seedRef);
console.log(JSON.stringify({accountId:'preprod:'+i.scriptHash+'.5750',scriptHash:i.scriptHash,scriptAddress:i.address,ownerKeyHash,seedRef:i.seedRef},null,1));
JS
```

DR-3:
```sh
node --input-type=module - <<'JS'
// DR-3 read-only Preprod check of the allocated UTxOs through the engine's Blockfrost provider.
import {readFileSync} from 'node:fs';
import {addressBytes,enterpriseAddress} from '@warppact/v1';
import blake from 'blakejs';
import {createBlockfrostProvider} from '@warppact/engine';
const a=JSON.parse(readFileSync(process.env.WP_E02P_ALLOCATION,'utf8')),projectId=process.env.BLOCKFROST_PROJECT_ID;
if(!projectId)throw new Error('refused: BLOCKFROST_PROJECT_ID is not set in this shell');
if(!/^[0-9a-f]{64}$/.test(a.genesisHash??'')||!/^[0-9]+$/.test(a.checkpoint?.height??'')||!/^[0-9a-f]{64}$/.test(a.checkpoint?.hash??''))throw new Error('refused: genesisHash and checkpoint {height, hash} come from the accepted E07-D manifest and an independent explorer');
const profile={network:'preprod',baseUrl:'https://cardano-preprod.blockfrost.io/api/v0',genesisHash:a.genesisHash,checkpoint:a.checkpoint,projectId,
  genesis:{networkMagic:1,systemStartMs:'1654041600000',epochLength:432000,slotLengthMs:'1000'},era:{zeroTimeMs:'1655769600000',zeroSlot:'86400',slotLengthMs:'1000',ttlSlots:'30'}};
const fail=m=>{throw new Error('DR-3 refused: '+m);},key=address=>Buffer.from(addressBytes(address).slice(1,29)).toString('hex');
const provider=createBlockfrostProvider(profile);
if((await provider.health()).ready!==true)fail('provider not ready (key, network, checkpoint or genesis)');
const context=await provider.context();
const [seed,fee,collateral]=await provider.resolve([a.seedRef,a.feeRef,a.collateralRef]);
const plain=(u,address,amount)=>!u.datum&&!u.script&&Object.keys(u.value).length===1&&u.address===address&&(amount===undefined||u.value.lovelace===BigInt(amount));
const ownerKeyHash=key(a.ownerAddress),delegate=enterpriseAddress(Buffer.from(blake.blake2b(Buffer.from(a.delegateVkeyCborHex.slice(4),'hex'),undefined,28)).toString('hex'));
if(!plain(seed,seed.address)||key(seed.address)!==ownerKeyHash)fail('seed must be a plain ADA UTxO under the owner payment key');
if(seed.value.lovelace<35000000n)fail('owner Create seed must hold at least 35 tADA');
if(!plain(fee,delegate,a.feeLovelace)||!plain(collateral,delegate,a.collateralLovelace))fail('fee and collateral must be plain ADA of the declared amounts at one delegate enterprise address');
let ownerOperating=null;
if(a.ownerCollateralRef!==undefined||a.ownerFeeHeadroomRef!==undefined){
  if(!a.ownerCollateralRef||!a.ownerFeeHeadroomRef||new Set([a.seedRef,a.feeRef,a.collateralRef,a.ownerCollateralRef,a.ownerFeeHeadroomRef]).size!==5)fail('owner operating references must be distinct from funding and delegate references');
  const [ownerCollateral,ownerHeadroom]=await provider.resolve([a.ownerCollateralRef,a.ownerFeeHeadroomRef]);
  if(!plain(ownerCollateral,ownerCollateral.address)||!plain(ownerHeadroom,ownerHeadroom.address)||
    key(ownerCollateral.address)!==ownerKeyHash||key(ownerHeadroom.address)!==ownerKeyHash||
    ownerCollateral.value.lovelace<5000000n||ownerHeadroom.value.lovelace<5000000n)fail('owner collateral and fee headroom must each preserve at least 5 tADA under the owner key');
  ownerOperating={collateralRef:a.ownerCollateralRef,collateralLovelace:ownerCollateral.value.lovelace.toString(),feeHeadroomRef:a.ownerFeeHeadroomRef,feeHeadroomLovelace:ownerHeadroom.value.lovelace.toString()};
}
const listed=await fetch(profile.baseUrl+'/addresses/'+delegate+'/utxos',{redirect:'error',credentials:'omit',signal:AbortSignal.timeout(10000),headers:{project_id:projectId}}).then(r=>r.ok?r.json():fail('address listing HTTP '+r.status));
const held=listed.map(u=>u.tx_hash+'#'+u.output_index).sort();
if(JSON.stringify(held)!==JSON.stringify([a.feeRef,a.collateralRef].sort()))fail('delegate address must hold exactly the fee and collateral UTxOs, found '+held.length);
console.log(JSON.stringify({ownerKeyHash,seedRef:a.seedRef,seedLovelace:seed.value.lovelace.toString(),delegateAddress:delegate,
  feeRef:a.feeRef,collateralRef:a.collateralRef,pool:(fee.value.lovelace+collateral.value.lovelace).toString(),ownerOperating,
  chainPoint:context.point,protocolEpoch:context.environment.params.epoch,genesisHash:a.genesisHash,checkpoint:a.checkpoint,checks:'passed'},null,1));
JS
```

DR-4: start it with `WP_E02P_OPERATOR_CODE="$(openssl rand -hex 32)"` and `WP_OWNER_PORT=8522`, open the printed origin, and enter the code. After Create is submitted, the page offers the public descriptor as a JSON download. Save it as `$WP_RUNTIME_DIR/e02p-descriptor.json`, and set `WP_OWNER_DESCRIPTOR` to that path for later runs.
```sh
node --input-type=module - <<'JS'
// DR-4 loopback owner service for unsigned owner drafts. Signing happens only in the CIP-30 wallet.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {addressBytes} from '@warppact/v1';
import {startRecovery} from '@warppact/engine';
const a=JSON.parse(readFileSync(process.env.WP_E02P_ALLOCATION,'utf8')),projectId=process.env.BLOCKFROST_PROJECT_ID;
if(!projectId)throw new Error('refused: BLOCKFROST_PROJECT_ID is not set in this shell');
if(!/^[0-9a-f]{64}$/.test(a.genesisHash??'')||!/^[0-9]+$/.test(a.checkpoint?.height??'')||!/^[0-9a-f]{64}$/.test(a.checkpoint?.hash??''))throw new Error('refused: genesisHash and checkpoint {height, hash} come from the accepted E07-D manifest and an independent explorer');
const profile={network:'preprod',baseUrl:'https://cardano-preprod.blockfrost.io/api/v0',genesisHash:a.genesisHash,checkpoint:a.checkpoint,projectId,
  genesis:{networkMagic:1,systemStartMs:'1654041600000',epochLength:432000,slotLengthMs:'1000'},era:{zeroTimeMs:'1655769600000',zeroSlot:'86400',slotLengthMs:'1000',ttlSlots:'30'}};
const blueprint=readFileSync('blueprint/warppact-v1.json','utf8'),blueprintHash=createHash('sha256').update(blueprint).digest('hex');
const descriptors=process.env.WP_OWNER_DESCRIPTOR?[JSON.parse(readFileSync(process.env.WP_OWNER_DESCRIPTOR,'utf8'))]:[];
const service=await startRecovery({provider:profile,blueprint,blueprintHash,ownerKeyHash:Buffer.from(addressBytes(a.ownerAddress).slice(1,29)).toString('hex'),
  descriptors,operatorCode:process.env.WP_E02P_OPERATOR_CODE,port:Number(process.env.WP_OWNER_PORT||8522)});
console.log('owner service',service.origin,'(Ctrl-C stops it)');
process.once('SIGINT',()=>service.close().then(()=>process.exit(0)));
JS
```

DR-5:
```sh
node --input-type=module - <<'JS'
// DR-5 unsigned Pay draft from the delegate pool. No signer is attached, so nothing can be signed or submitted.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createBlockfrostProvider,createScriptSource,createEngineRuntime} from '@warppact/engine';
import {payDraftFacts} from './verification/E02/fixtures.mjs';
const a=JSON.parse(readFileSync(process.env.WP_E02P_ALLOCATION,'utf8')),projectId=process.env.BLOCKFROST_PROJECT_ID;
if(!projectId)throw new Error('refused: BLOCKFROST_PROJECT_ID is not set in this shell');
if(!/^[0-9a-f]{64}$/.test(a.genesisHash??'')||!/^[0-9]+$/.test(a.checkpoint?.height??'')||!/^[0-9a-f]{64}$/.test(a.checkpoint?.hash??''))throw new Error('refused: genesisHash and checkpoint {height, hash} come from the accepted E07-D manifest and an independent explorer');
const profile={network:'preprod',baseUrl:'https://cardano-preprod.blockfrost.io/api/v0',genesisHash:a.genesisHash,checkpoint:a.checkpoint,projectId,
  genesis:{networkMagic:1,systemStartMs:'1654041600000',epochLength:432000,slotLengthMs:'1000'},era:{zeroTimeMs:'1655769600000',zeroSlot:'86400',slotLengthMs:'1000',ttlSlots:'30'}};
const blueprint=readFileSync('blueprint/warppact-v1.json','utf8'),blueprintHash=createHash('sha256').update(blueprint).digest('hex');
const d=JSON.parse(readFileSync(process.env.WP_OWNER_DESCRIPTOR,'utf8')),provider=createBlockfrostProvider(profile);
const scripts=await createScriptSource({blueprint,blueprintHash,network:'preprod',genesisHash:provider.genesisHash});
const runtime=createEngineRuntime({ownerKeyHash:d.ownerKeyHash,provider,scripts,descriptors:[d],clock:()=>BigInt(Date.now()),signer:null,
  delegateFunds:{feeRefs:[a.feeRef],collateralRef:a.collateralRef}});
const account=await runtime.wallet.read(d.accountId);
const preview=await runtime.wallet.preview(d.accountId,{kind:'direct',amount:a.payAmount,payTo:a.merchantAddress,asset:'lovelace'},null);
const draft=await runtime.wallet.buildPay(preview,account.stateRef),facts=await payDraftFacts(draft);
console.log(JSON.stringify({txId:facts.txId,fee:draft.fee,collateralAtRisk:draft.collateralAtRisk,validToSlot:draft.validToSlot,inputs:facts.inputs,
  collateral:facts.collateral,requiredSigners:facts.requiredSigners,scriptHashes:facts.scriptHashes,vkeyWitnesses:facts.vkeyWitnesses,
  outputs:facts.outputs.map(o=>({address:o.address,lovelace:String(o.coin),assets:o.assets}))},null,1));
JS
```

**What each dry run should show:**
- **DR-2:** the account ID `preprod:<scriptHash>.5750` that the Create preview must also show. As a check, the G1 fixture owner `11…` with seed `44…#0` gives `ffc7accf…`.
- **DR-5:**
  - fee ≤ 2,000,000;
  - collateral at risk ≤ 5,000,000;
  - inputs are the account state and `feeRef` only, and collateral is `[collateralRef]`;
  - required signers are exactly the delegate key hash;
  - one script, equal to the account's script hash;
  - 0 vkey witnesses;
  - outputs, in order: the account successor, the merchant at exactly `payAmount` with no assets, and ADA-only change to the delegate.

### Approval checkpoints

|ID|Before|Evidence the operator posts (public values only)|Approver|
|---|---|---|---|
|A1|Any funding|DR-1 output in identity-only mode; layout check output; confirmation that the key file passed the self-check as the signer user|Lead|
|A2|Any Preprod transfer|The exact transfers: faucet to the owner wallet, then owner to delegate as two 5 tADA outputs. Plan 12 lets faucet funds be provisioned in advance; this happens only with the lead's approval|Lead|
|A3|Any engine read of Preprod for E02-P|E07-D formally accepted and recorded in the ledger; the manifest's `genesisHash` copied; the checkpoint's independent source named; full DR-1 and DR-3 output; the time-sync check output|Lead|
|A4|Signing Create in the wallet|DR-2 output; the Create preview from DR-4 (network, seed, 30 tADA to the DR-2 script address with the marker, fee, collateral). Then wait for at least 2 confirmations and save the descriptor|Lead and operator|
|A5|Signing Set in the wallet|Exact grant: limit, cap, delegate key hash, merchant, expiry. Requirements: `0 < cap ≤ limit`, payAmount ≤ cap, and a future expiry. Provisional values below; final values need A5 approval and the E03 quote|Lead|
|A6|E02-P implementation uses the real key|DR-5 output reviewed. E02-P then adds its signer backend with synthetic-key tests first|Lead|
|A7|The first signed Pay is submitted|Separate authorization with `WP_SMOKE_MODE=authorized`. Outside this runbook|Lead|

At any time, the owner can Revoke, Withdraw or Close through DR-4 without the gateway, the delegate or E02.

### Provisional test grant (2026-12-11, subject to A5 and the E03 quote)

|Field|Value (lovelace)|Notes|
|---|---|---|
|Lifetime ceiling (`limit`)|10,000,000|The first Set fixes the lifetime ceiling. A later Set can only keep or lower it, never raise it above 10 tADA, and `spent` carries over across revoke and regrant (plan 04)|
|Per-payment cap (`cap`)|3,000,000|`0 < cap ≤ limit`|
|Purchase (`payAmount`)|2,000,000|≤ cap and ≤ principal. The merchant output must still meet min-ADA, which DR-5 shows|
|Expiry (`expiryMs`)|the Set signing time + 7,200,000|Two hours. Each Pay's validity must end before it. After expiry only a new owner Set (another owner fee) re-enables payment|

With these values, one 2 tADA purchase leaves 8 tADA of lifetime authority. Remaining authority is min(principal, ceiling − spent) = min(23, 8) = 8 tADA.

### Lead decisions (`DEC-E02-P-DECISIONS`, PR #21, 2026-12-11)

- **DEC-E02-SPONSOR:** E07's separate sponsor-change identity applies only to E07-D's deployment. E02's Pay returns change to the delegate enterprise address (plan 04).
- **DEC-E02-FEE-UTXO:** fee and collateral UTxOs stay explicitly operator-selected, and a human rotates their references after each Pay. Automatic delegate UTxO discovery belongs to E04-T02; E02 does not build it.
- **DEC-E02-GRANT:** the provisional mandate above. The final values depend on the merchant quote, the live minimum output and A5. They stay configuration (the allocation file and the owner's Set form) and are never hard-coded in the engine. DR-1 prints principal and reserve for review instead of fixing them.
- **DEC-E02-SIGNER:** refuse a conflicting body for the same account input, keep identical-attempt idempotency, and fail closed across restarts. Placement and durability must be agreed with E04 and approved by the lead before implementation (below).
- **Key hand-off:** the backend takes the key material that E04's `prepareSignerEnvironment` returns, and never reopens the key file.

## Signer equivocation guard: approved design and implementation (DEC-E02-SIGNER)

**Approved by the technical lead (DEC-E02-SIGNER) for the hackathon, as designed at `791a016`:** per-input keying, a fixed 241 s monotonic quarantine, no durable record, and existing reconciliation.
- **Conditions:** the time-sync check is mandatory and fails closed, the residual limitations are documented in the runbook, and V1 interfaces and financial invariants stay unchanged.
- **Implementation:** part of E02-P (`off-chain/engine/src/signer.ts`, `verification/E02`). It starts only when E02-P is released, which needs E07-D acceptance and A1–A3.

Review history (`DEC-E02-SIGNER-REVIEW`, PR #21, 2026-12-11 20:09Z):
- **Accepted:**
  - backend placement in `off-chain/engine/src/signer.ts`, with tests in `verification/E02` and no worker or E04 file change;
  - D1, a quarantine on a monotonic clock with an end promise for E04-T02's fixed log lines;
  - the two meanings of `BUSY`;
  - the `clearStaleSocket` correction;
  - per-input keying, with the chained-body trade-off recorded as a limitation.
- **Revised here:** S2 (a fixed 241 s quarantine), S3 (a body with no upper bound, and mismatched metadata) and S1 (the operator time-sync check, in "Time sync" in the runbook).
- **Recorded limitation S7:** "one signer process per key" is operational only, enforced by the runbook and the socket check, not by code.
- **Closed:** S1–S3 were accepted in review at `791a016`, and the technical lead then approved the design.

The backend implements the approved D1 guard in `src/signer.ts`. E04 process wiring and gateway reconciliation remain owned by E04-T02. D2 is retained below as historical design discussion and has no implementation.

**Threat.** The delegate key signs two different Pay bodies that spend the same account input. Only one can be included. But if the one that lands is not the attempt the gateway committed, reconciliation reads the chain as `conflicting`, releases the reservation, and a retried purchase can pay the merchant twice (WP-12). Ways this can happen:
- a gateway bug;
- two gateway processes against one signer;
- a compromised gateway OS user;
- a signer restart while an earlier signed body is still valid.

**Already covered by E04, and not repeated here:**
- the per-account lock, and at most one open or fenced operation per account;
- the signed attempt committed (`synchronous=FULL`) before any broadcaster or merchant sees it;
- start-up failure of operations that were never committed;
- release on `conflicting` or `expiredUnspent` only at depth 2 or more;
- the worker's in-flight `busy` set, which covers concurrent requests only.

The guard adds one property that the gateway's inference relies on: **for each account input, at most one valid signed body exists.** It reads no chain and makes no lifecycle decision.

**Rules,** applied after the ten checks pass and before signing. Times use the configured era and the signer's own clock.
1. **Bounded validity, from the body.** The rule uses the validity upper bound decoded from the body being signed: transaction body key 3, `ttl`.
   - A body with **no `ttl`** is refused with `SIGN_DENIED`.
   - Draft metadata that disagrees with the body (`draft.validToSlot` ≠ the body's `ttl`) is refused with `SIGN_DENIED`; check 10 already covers this.
   - Then refuse with `SIGN_DENIED` unless `slotTime(ttl) ≤ now + W`, where W = (`ttlSlots` + 1) × `slotLengthMs`. On the pinned profile that is 31 s.
   - The backend refuses to start unless `slotLengthMs ≤ 1000`. With the engine profile cap `ttlSlots × slotLengthMs ≤ 120,000`, this bounds W at 121 s under any configuration.
   - The engine builds `until ≤ clockSlot + 1 + ttlSlots` (`validityWindow`), so every honest draft passes.
2. **One live body per account input.** The guard keeps a record keyed by `(accountId, inputRef)` holding `{bodyHash, releaseAtMs}`, where `releaseAtMs = slotTime(validToSlot) + M`. M is a clock-skew margin: 30,000 ms by default, and configurable above 0 up to 120,000 ms.
   - No live record: record the body, then sign.
   - Same `bodyHash`: sign again. Ed25519 is deterministic, so this returns byte-identical `signedCborHex`. It is idempotent and creates no new body.
   - Different `bodyHash`: refuse with `BUSY`, an existing V1 code. The refusal clears at `releaseAtMs`; after that the earlier body can never be included, because its ttl has passed.
   - At the gateway, `BUSY` has two meanings, told apart by phase, `retryable` and `opId`. At intake, when the account is already blocked, it is thrown with `retryable: true` and no operation is created. From `authorizePay`, inside the pipeline, the operation ends `phase=failed`, `error=BUSY`, with its `opId` set and `retryable: false`. Replaying the same intent key returns that failed operation. Nothing was paid, and a new intent key is allowed once the guard clears, as E05's `wallet_pay` text already says.
   - Records expire at `releaseAtMs`. Each account holds at most 4 live records; beyond that the guard refuses with `BUSY`.
3. **Fail closed across restarts.** Two options:
   - **D1, accepted:** no durable record. For a **fixed 241 s** after start (the W cap of 121 s plus the M cap of 120 s), measured on a monotonic clock so that a wall-clock step cannot shorten it, the backend refuses every request with `BUSY`. This holds even for the same body.
     - The quarantine does not depend on the current W or M. It covers the largest window any earlier process could have used, even one started with a different profile or margin. Every earlier body had `slotTime(ttl) ≤ its signing time + 121 s` and was held for at most 120 s more. The backend exposes when the quarantine ends (a promise), so E04-T02's entry point can log one fixed, value-free line when it starts and one when it ends. Rule 1 means any body signed by a previous process has expired by then. Nothing is written, so there is no corruption or replay case. The cost is 241 s of unavailability after each signer start.
   - **D2, if the lead prefers a durable record:** an append-only JSON-lines file `$WP_RUNTIME_DIR/signer-guard.jsonl`, owned by the signer user, mode 0600, in a 0700 directory only the signer can write, outside every checkout. Each line is `{accountId, inputRef, bodyHash, releaseAtMs}`; it holds no key, signature or body. A line is written and fsynced **before** the signature is returned, and the file is replayed at start, with expired lines ignored. If the file is unreadable, malformed or owned by anyone else, the backend falls back to the D1 quarantine rather than starting open. `WP_RUNTIME_DIR` is already in E04's signer environment allowlist.
4. **One signer per key.** Exactly one signer process may hold a delegate key, and the runbook forbids starting the same key file at another socket path.
   - E04's `clearStaleSocket` is a liveness probe, not a lock. Two signers started together on a stale socket can both pass it; the later one removes the first one's path, so only the later one is reachable.
   - The guarantee therefore comes from the later signer's fixed 241 s quarantine, which covers anything the earlier one signed. This rests on the time assumption in "Time sync": the signer's clock agrees with chain time to within M/2.
   - A hard instance lock beside the socket would be an E04 change needing lead approval, and nobody is proposing it now.

**Placement.** Proposed: **backend, in `off-chain/engine/src/signer.ts`** (E02-owned), inside `createDelegateSigner`. The backend already holds the verified body hash, the decoded ttl and the era, and it can refuse *before* producing a signature.

The alternative is the worker in `off-chain/gateway/src/signer-worker.ts` (E04-owned). It sees only the returned `SignedAttempt`, so a conflicting signature would exist in memory before the worker discards it, and the worker would need its own era configuration. D2's file, if chosen, is runtime data rather than a repository path, so no ownership registry change is needed.

**E04 review (2026-12-12).** E04 agrees with backend placement, no worker change, D1, the ttl bound and the quarantine. It asked for per-input keying (adopted above) instead of per-account. A per-account rule would give a second honest payment within `W + M` a terminal `BUSY` and burn its intent key. On devnet, and sometimes on Preprod, depth 2 arrives within 61 s, which would hit E04's sequence cases and the G5 demo. E04 changes no code; when E04-T02 is released it adds a gateway case: a backend `BUSY` gives a failed, terminal operation with nothing sent, and a new key works after the guard clears.

**Trade-off for the lead to record.** Per-input keying does not refuse a chained body that spends an earlier attempt's unconfirmed output (`A.txid#i`).
- This is not equivocation: the two bodies do not conflict, and each is an authorized payment bounded by the validator's budget and cap.
- The honest gateway never builds one, because it reads state only at depth 2 or more.
- The ten signer checks use no provider, so the signer cannot tell whether `inputRef` is current.
- Refusing any input whose transaction ID is a live signed body would again block the honest next payment.

**E02-P tests,** with a synthetic key and an injected clock:
- a different body for the same account input within the window → `BUSY`;
- the same body → identical bytes;
- a new body after `releaseAtMs` → signed;
- a body for a different input on the same account → signed (requested by E04);
- a request during the start-up quarantine → `BUSY`, and signed after it;
- a ttl beyond W → `SIGN_DENIED`;
- a body with no `ttl` (key 3 absent) → `SIGN_DENIED` (S3);
- `draft.validToSlot` different from the body's `ttl` → `SIGN_DENIED` (S3);
- the quarantine lasts 241 s on an injected monotonic clock, whatever W and M are configured, and a wall-clock step does not shorten it (S2);
- a backend configured with `slotLengthMs > 1000` refuses to start;
- a second account is unaffected;
- if D2: write before return, replay after restart, and quarantine on a corrupt file;
- no refusal ever carries a body, key or path.

## E02-T03: real operations and recovery

`node --test verification/E02/E02-T03.test.mjs` runs one scenario (two accounts, fund, withdraw, close, delegate Pay through the
real signer class, revoke, standalone recovery) on an in-process chain, again with Yaci Store response shapes, and checks that the
Preprod request trace is unchanged. The devnet case reports `BLOCKED` unless a local Yaci devnet is running:

```sh
yaci-devkit up --enable-yaci-store            # own terminal; ports 8080, 10000, 1337
WP_E02_DEVNET=1 node --test verification/E02/E02-T03.test.mjs
```

Keys are generated per run and funded by the devnet faucet. The test clock opens the signer's 241 s quarantine; the running
service is unaffected. Stop the devnet afterwards.

**Yaci Store differences**, adapted in `blockfrost.ts` only when `network` is `devnet`: `invalid` in place of `valid_contract`,
no `block` on `/txs`, no `epoch` in protocol parameters, no `asset_mint_or_burn_count`, no `collateral` flag, no
`/blocks/{hash}/previous`, and an `inline_datum_json` copy of each datum. Yaci also reports no `consumed_by_tx`, so devnet
observation answers `unknown` where Preprod can prove `conflicting`.
