# 03 ARCHITECTURE

Browser CIP-30 → owner builder → independent node or local recovery CLI. Agent → SDK/stdio or OAuth remote → scoped router → isolated vault process → SQLite → complete body verifier → vault signer → provider. Four active vault processes per runtime, FIFO queue. Separate keys and fee inputs. Operator keystore only. Observer → canonical journal → PostgreSQL API → web. SQLite outbox projects operations. Merchant asserts delivery only.

Dedicated default, shared and treasury same core. Organization envelope enforced through funded child vaults. Internal transfers consume source once. Additional funds need owner approval. V1 stays separate. Owner independently withdraws then creates and funds empty V2 identity. Lost keys without elected recovery strand funds. Current V2 runtime (`api-main.ts` and `gateway`) runs SQLite WAL with tenant-isolation triggers; `off-chain/org/db/migrations/001..003.sql` preserves future PostgreSQL parity.
