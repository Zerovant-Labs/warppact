-- WarpPact gateway store, migration 001. Applied migrations are immutable: add 002, never edit this file.

CREATE TABLE accounts (
  account_id    TEXT PRIMARY KEY,
  descriptor    TEXT NOT NULL,
  registered_at TEXT NOT NULL
) STRICT;

CREATE TABLE principals (
  principal_id TEXT PRIMARY KEY,
  account_id   TEXT NOT NULL,
  scopes       TEXT NOT NULL,
  created_at   TEXT NOT NULL
) STRICT;

-- Only keyed hashes of bearer tokens are stored.
CREATE TABLE tokens (
  token_id     TEXT PRIMARY KEY,
  principal_id TEXT NOT NULL REFERENCES principals(principal_id),
  mac          BLOB NOT NULL,
  created_at   TEXT NOT NULL,
  revoked_at   TEXT
) STRICT;

-- One row per intent. open = the attempt still holds the account; fenced = a settled
-- outcome was contradicted by the chain; settled = nothing left to observe.
CREATE TABLE operations (
  serial         INTEGER PRIMARY KEY AUTOINCREMENT,
  op_id          TEXT NOT NULL UNIQUE,
  account_id     TEXT NOT NULL,
  principal_id   TEXT NOT NULL,
  intent_key     TEXT NOT NULL,
  intent_digest  TEXT NOT NULL,
  intent         TEXT NOT NULL,
  mode           TEXT NOT NULL CHECK (mode IN ('direct','x402')),
  phase          TEXT NOT NULL CHECK (phase IN ('requested','validated','authorized','submitted','pending','confirmed','rejected','failed','reconciliation_required')),
  delivery       TEXT NOT NULL CHECK (delivery IN ('none','waiting','delivered','disputed')),
  open           INTEGER NOT NULL CHECK (open IN (0,1)),
  fenced         INTEGER NOT NULL DEFAULT 0 CHECK (fenced IN (0,1)),
  settled        INTEGER NOT NULL DEFAULT 0 CHECK (settled IN (0,1)),
  amount         TEXT,
  pay_to         TEXT,
  quote          TEXT,
  purchase_id    TEXT UNIQUE,
  tx_id          TEXT UNIQUE,
  input_ref      TEXT,
  valid_to_slot  TEXT,
  collateral     TEXT,
  signed_cbor    TEXT,
  error          TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  UNIQUE (account_id, principal_id, intent_key),
  CHECK (phase NOT IN ('authorized','submitted','pending','confirmed') OR tx_id IS NOT NULL)
) STRICT;

CREATE UNIQUE INDEX operations_one_open_attempt ON operations(account_id) WHERE open = 1;
CREATE INDEX operations_unsettled ON operations(settled, account_id);

-- Rollback-aware chain checkpoint: one row each time what the chain says changes.
CREATE TABLE observations (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  op_id       TEXT NOT NULL REFERENCES operations(op_id),
  kind        TEXT NOT NULL,
  success     INTEGER,
  slot        TEXT NOT NULL,
  block_hash  TEXT NOT NULL,
  depth       TEXT NOT NULL,
  outputs     TEXT NOT NULL,
  recorded_at TEXT NOT NULL
) STRICT;
CREATE INDEX observations_by_operation ON observations(op_id, id);

CREATE TABLE receipts (
  op_id        TEXT PRIMARY KEY REFERENCES operations(op_id),
  output_index TEXT NOT NULL,
  slot         TEXT NOT NULL,
  block_hash   TEXT NOT NULL,
  depth        TEXT NOT NULL
) STRICT;

-- The bytes a merchant actually delivered. Immutable.
CREATE TABLE deliveries (
  op_id         TEXT PRIMARY KEY REFERENCES operations(op_id),
  resource_hash TEXT NOT NULL,
  media_type    TEXT NOT NULL,
  body_base64   TEXT NOT NULL,
  delivered_at  TEXT NOT NULL
) STRICT;

CREATE TABLE delivery_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  op_id       TEXT NOT NULL REFERENCES operations(op_id),
  event       TEXT NOT NULL,
  recorded_at TEXT NOT NULL
) STRICT;

CREATE TRIGGER deliveries_no_update BEFORE UPDATE ON deliveries BEGIN SELECT RAISE(ABORT, 'delivery history is immutable'); END;
CREATE TRIGGER deliveries_no_delete BEFORE DELETE ON deliveries BEGIN SELECT RAISE(ABORT, 'delivery history is immutable'); END;
CREATE TRIGGER delivery_events_no_update BEFORE UPDATE ON delivery_events BEGIN SELECT RAISE(ABORT, 'delivery history is immutable'); END;
CREATE TRIGGER delivery_events_no_delete BEFORE DELETE ON delivery_events BEGIN SELECT RAISE(ABORT, 'delivery history is immutable'); END;

CREATE TABLE pairing_codes (
  mac        BLOB PRIMARY KEY,
  account_id TEXT NOT NULL,
  expires_ms INTEGER NOT NULL,
  used_ms    INTEGER
) STRICT;

CREATE TABLE owner_sessions (
  mac        BLOB PRIMARY KEY,
  account_id TEXT NOT NULL,
  expires_ms INTEGER NOT NULL
) STRICT;
