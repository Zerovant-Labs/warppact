-- WarpPact V2 Organization and Accounting Schema (PostgreSQL)
-- Migration 001: Core tenant-scoped tables, constraints, keys, and indexes.

CREATE TABLE org (
  org_id UUID NOT NULL,
  network TEXT NOT NULL,
  name TEXT NOT NULL,
  PRIMARY KEY (org_id, network),
  CHECK (org_id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  CHECK (network ~ '^[0-9a-f]{64}$'),
  CHECK (char_length(btrim(name)) BETWEEN 1 AND 128)
);

CREATE TABLE member (
  org_id UUID NOT NULL,
  network TEXT NOT NULL,
  user_id UUID NOT NULL,
  role TEXT NOT NULL,
  status TEXT NOT NULL,
  PRIMARY KEY (org_id, network, user_id),
  FOREIGN KEY (org_id, network) REFERENCES org(org_id, network) ON DELETE RESTRICT,
  CHECK (user_id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  CHECK (role IN ('owner','treasury_admin','finance','department_manager','developer','operator','auditor')),
  CHECK (status IN ('invited','active','suspended','revoked'))
);

CREATE TABLE vault (
  org_id UUID NOT NULL,
  network TEXT NOT NULL,
  account TEXT NOT NULL,
  vault_type TEXT NOT NULL,
  manifest JSONB NOT NULL,
  version BIGINT NOT NULL,
  PRIMARY KEY (org_id, network, account),
  UNIQUE (network, account),
  FOREIGN KEY (org_id, network) REFERENCES org(org_id, network) ON DELETE RESTRICT,
  CHECK (account ~ '^[0-9a-f]{56}$'),
  CHECK (vault_type IN ('dedicated','default','shared','treasury','child')),
  CHECK (jsonb_typeof(manifest) = 'object'),
  CHECK (version >= 0)
);

CREATE TABLE member_assignment (
  org_id UUID NOT NULL,
  network TEXT NOT NULL,
  user_id UUID NOT NULL,
  account TEXT NOT NULL,
  PRIMARY KEY (org_id, network, user_id, account),
  FOREIGN KEY (org_id, network, user_id) REFERENCES member(org_id, network, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, network, account) REFERENCES vault(org_id, network, account) ON DELETE RESTRICT
);

CREATE TABLE agent (
  org_id UUID NOT NULL,
  network TEXT NOT NULL,
  account TEXT NOT NULL,
  principal_id UUID NOT NULL,
  grant_record JSONB NOT NULL,
  status TEXT NOT NULL,
  expiry BIGINT NOT NULL,
  key_hash TEXT NOT NULL,
  PRIMARY KEY (org_id, network, account, principal_id),
  FOREIGN KEY (org_id, network, account) REFERENCES vault(org_id, network, account) ON DELETE RESTRICT,
  CHECK (principal_id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  CHECK (jsonb_typeof(grant_record) = 'object'),
  CHECK (status IN ('registered','provisioned','active','suspended','revoked','retired')),
  CHECK (expiry >= 0),
  CHECK (key_hash ~ '^[0-9a-f]{64}$')
);

CREATE TABLE agent_verb (
  org_id UUID NOT NULL,
  network TEXT NOT NULL,
  account TEXT NOT NULL,
  principal_id UUID NOT NULL,
  verb TEXT NOT NULL,
  PRIMARY KEY (org_id, network, account, principal_id, verb),
  FOREIGN KEY (org_id, network, account, principal_id) REFERENCES agent(org_id, network, account, principal_id) ON DELETE RESTRICT,
  CHECK (verb IN ('select','balance','permissions','preview','pay','status','receipt'))
);

CREATE TABLE credential (
  org_id UUID NOT NULL,
  network TEXT NOT NULL,
  account TEXT NOT NULL,
  principal_id UUID NOT NULL,
  id UUID NOT NULL,
  hash TEXT NOT NULL,
  expiry BIGINT NOT NULL,
  revoked BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (org_id, network, account, principal_id, id),
  UNIQUE (hash),
  FOREIGN KEY (org_id, network, account, principal_id) REFERENCES agent(org_id, network, account, principal_id) ON DELETE RESTRICT,
  CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  CHECK (hash ~ '^[0-9a-f]{64}$'),
  CHECK (expiry >= 0)
);

CREATE INDEX credential_active_lookup_idx
  ON credential(org_id, network, account, principal_id, revoked, expiry);

CREATE TABLE policy (
  org_id UUID NOT NULL,
  network TEXT NOT NULL,
  account TEXT NOT NULL,
  version BIGINT NOT NULL,
  state JSONB NOT NULL,
  point JSONB NOT NULL,
  PRIMARY KEY (org_id, network, account, version),
  FOREIGN KEY (org_id, network, account) REFERENCES vault(org_id, network, account) ON DELETE RESTRICT,
  CHECK (version >= 0),
  CHECK (jsonb_typeof(state) = 'object'),
  CHECK (jsonb_typeof(point) = 'object' AND point ? 'slot' AND point ? 'block')
);

CREATE TABLE proposal (
  org_id UUID NOT NULL,
  network TEXT NOT NULL,
  account TEXT NOT NULL,
  digest TEXT NOT NULL,
  action JSONB NOT NULL,
  expiry BIGINT NOT NULL,
  status TEXT NOT NULL,
  PRIMARY KEY (org_id, network, account, digest),
  FOREIGN KEY (org_id, network, account) REFERENCES vault(org_id, network, account) ON DELETE RESTRICT,
  CHECK (digest ~ '^[0-9a-f]{64}$'),
  CHECK (jsonb_typeof(action) = 'object' AND action ? 'name'),
  CHECK (expiry >= 0),
  CHECK (status IN ('open','approved','executed','expired','cancelled','invalidated'))
);

CREATE TABLE vote (
  org_id UUID NOT NULL,
  network TEXT NOT NULL,
  account TEXT NOT NULL,
  digest TEXT NOT NULL,
  voter_key TEXT NOT NULL,
  witness JSONB NOT NULL,
  PRIMARY KEY (org_id, network, account, digest, voter_key),
  FOREIGN KEY (org_id, network, account, digest) REFERENCES proposal(org_id, network, account, digest) ON DELETE RESTRICT,
  CHECK (voter_key ~ '^[0-9a-f]{56}$'),
  CHECK (jsonb_typeof(witness) = 'object' AND witness ? 'bodyHash' AND witness ? 'witnessSetHex')
);

CREATE TABLE allocation (
  org_id UUID NOT NULL,
  network TEXT NOT NULL,
  account TEXT NOT NULL,
  tx TEXT NOT NULL,
  output_index INTEGER NOT NULL,
  child TEXT NOT NULL,
  asset JSONB NOT NULL,
  q BIGINT NOT NULL,
  PRIMARY KEY (org_id, network, account, tx, output_index),
  FOREIGN KEY (org_id, network, account) REFERENCES vault(org_id, network, account) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, network, child) REFERENCES vault(org_id, network, account) ON DELETE RESTRICT,
  CHECK (tx ~ '^[0-9a-f]{64}$'),
  CHECK (output_index >= 0 AND output_index <= 99999),
  CHECK (child ~ '^[0-9a-f]{56}$'),
  CHECK (child <> account),
  CHECK (
    jsonb_typeof(asset) = 'object'
    AND asset ? 'policy'
    AND asset ? 'name'
    AND (asset->>'policy') ~ '^(?:[0-9a-f]{56})?$'
    AND (asset->>'name') ~ '^(?:[0-9a-f]{2}){0,32}$'
    AND NOT ((asset->>'policy') = '' AND (asset->>'name') <> '')
  ),
  CHECK (q > 0)
);

CREATE TABLE expense (
  org_id UUID NOT NULL,
  network TEXT NOT NULL,
  account TEXT NOT NULL,
  id UUID NOT NULL,
  op_id UUID NOT NULL,
  category TEXT NOT NULL,
  status TEXT NOT NULL,
  PRIMARY KEY (org_id, network, account, id),
  FOREIGN KEY (org_id, network, account) REFERENCES vault(org_id, network, account) ON DELETE RESTRICT,
  CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  CHECK (op_id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  CHECK (char_length(btrim(category)) BETWEEN 1 AND 64),
  CHECK (status IN ('pending','submitted','approved','reconciled','rejected','disputed'))
);

CREATE TABLE payroll (
  org_id UUID NOT NULL,
  network TEXT NOT NULL,
  account TEXT NOT NULL,
  id TEXT NOT NULL,
  lock_record JSONB NOT NULL,
  ref TEXT NOT NULL,
  PRIMARY KEY (org_id, network, account, id),
  FOREIGN KEY (org_id, network, account) REFERENCES vault(org_id, network, account) ON DELETE RESTRICT,
  CHECK (id ~ '^[0-9a-f]{64}$'),
  CHECK (jsonb_typeof(lock_record) = 'object'),
  CHECK (ref ~ '^[0-9a-f]{64}#(0|[1-9][0-9]{0,4})$')
);

CREATE TABLE campaign (
  org_id UUID NOT NULL,
  network TEXT NOT NULL,
  account TEXT NOT NULL,
  id TEXT NOT NULL,
  pool_record JSONB NOT NULL,
  ref TEXT NOT NULL,
  PRIMARY KEY (org_id, network, account, id),
  FOREIGN KEY (org_id, network, account) REFERENCES vault(org_id, network, account) ON DELETE RESTRICT,
  CHECK (id ~ '^[0-9a-f]{64}$'),
  CHECK (jsonb_typeof(pool_record) = 'object'),
  CHECK (ref ~ '^[0-9a-f]{64}#(0|[1-9][0-9]{0,4})$')
);

CREATE TABLE claim (
  org_id UUID NOT NULL,
  network TEXT NOT NULL,
  account TEXT NOT NULL,
  id TEXT NOT NULL,
  nullifier TEXT NOT NULL,
  tx TEXT NOT NULL,
  q BIGINT NOT NULL,
  PRIMARY KEY (org_id, network, account, id, nullifier),
  FOREIGN KEY (org_id, network, account, id) REFERENCES campaign(org_id, network, account, id) ON DELETE RESTRICT,
  CHECK (nullifier ~ '^[0-9a-f]{64}$'),
  CHECK (tx ~ '^[0-9a-f]{64}$'),
  CHECK (q > 0)
);

CREATE TABLE merchant (
  org_id UUID NOT NULL,
  network TEXT NOT NULL,
  id TEXT NOT NULL,
  address TEXT NOT NULL,
  label TEXT NOT NULL,
  PRIMARY KEY (org_id, network, id),
  FOREIGN KEY (org_id, network) REFERENCES org(org_id, network) ON DELETE RESTRICT,
  CHECK (id ~ '^[0-9a-f]{64}$'),
  CHECK (address ~ '^(?:[0-9a-f]{2}){29,128}$'),
  CHECK (char_length(btrim(label)) BETWEEN 1 AND 128)
);

CREATE TABLE cursor (
  network TEXT NOT NULL,
  slot BIGINT NOT NULL,
  block TEXT NOT NULL,
  parent TEXT NOT NULL,
  PRIMARY KEY (network),
  CHECK (network ~ '^[0-9a-f]{64}$'),
  CHECK (slot >= 0),
  CHECK (block ~ '^[0-9a-f]{64}$'),
  CHECK (parent ~ '^[0-9a-f]{64}$')
);

CREATE TABLE block_map (
  network TEXT NOT NULL,
  block TEXT NOT NULL,
  slot BIGINT NOT NULL,
  parent TEXT NOT NULL,
  canonical BOOLEAN NOT NULL DEFAULT TRUE,
  PRIMARY KEY (network, block),
  CHECK (network ~ '^[0-9a-f]{64}$'),
  CHECK (block ~ '^[0-9a-f]{64}$'),
  CHECK (slot >= 0),
  CHECK (parent ~ '^[0-9a-f]{64}$')
);

CREATE INDEX block_map_network_slot_idx
  ON block_map(network, slot, block);

CREATE TABLE journal (
  org_id UUID NOT NULL,
  network TEXT NOT NULL,
  account TEXT NOT NULL,
  tx TEXT NOT NULL,
  output_index INTEGER NOT NULL,
  asset JSONB NOT NULL,
  leg TEXT NOT NULL,
  block TEXT NOT NULL,
  q BIGINT NOT NULL,
  direction TEXT NOT NULL,
  category TEXT NOT NULL,
  canonical BOOLEAN NOT NULL DEFAULT TRUE,
  PRIMARY KEY (org_id, network, account, tx, output_index, asset, leg, block),
  FOREIGN KEY (org_id, network, account) REFERENCES vault(org_id, network, account) ON DELETE RESTRICT,
  CHECK (tx ~ '^[0-9a-f]{64}$'),
  CHECK (output_index >= 0 AND output_index <= 99999),
  CHECK (
    jsonb_typeof(asset) = 'object'
    AND asset ? 'policy'
    AND asset ? 'name'
    AND (asset->>'policy') ~ '^(?:[0-9a-f]{56})?$'
    AND (asset->>'name') ~ '^(?:[0-9a-f]{2}){0,32}$'
    AND NOT ((asset->>'policy') = '' AND (asset->>'name') <> '')
  ),
  CHECK (char_length(btrim(leg)) BETWEEN 1 AND 64),
  CHECK (block ~ '^[0-9a-f]{64}$'),
  CHECK (q >= 0),
  CHECK (direction IN ('credit','debit')),
  CHECK (category IN ('fund','pay','fee','withdraw','sweep','close','allocate','internal','payroll','campaign','claim','expense','reserve'))
);

CREATE UNIQUE INDEX journal_canonical_key_uidx
  ON journal(org_id, network, account, tx, output_index, asset, leg)
  WHERE canonical = TRUE;

CREATE INDEX journal_vault_block_idx
  ON journal(org_id, network, account, block);

CREATE VIEW journal_with_slot AS
  SELECT j.org_id, j.network, j.account, j.tx, j.output_index, j.asset, j.leg,
         j.block, b.slot, j.q, j.direction, j.category, j.canonical
  FROM journal j
  JOIN block_map b
    ON b.network = j.network AND b.block = j.block;

CREATE TABLE projection (
  org_id UUID NOT NULL,
  network TEXT NOT NULL,
  account TEXT NOT NULL,
  op_id UUID NOT NULL,
  version BIGINT NOT NULL,
  receipt JSONB NOT NULL,
  PRIMARY KEY (org_id, network, account, op_id),
  FOREIGN KEY (org_id, network, account) REFERENCES vault(org_id, network, account) ON DELETE RESTRICT,
  CHECK (op_id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  CHECK (version >= 0),
  CHECK (jsonb_typeof(receipt) = 'object')
);

CREATE UNIQUE INDEX projection_vault_version_uidx
  ON projection(org_id, network, account, version);

CREATE TABLE inbox (
  org_id UUID NOT NULL,
  network TEXT NOT NULL,
  account TEXT NOT NULL,
  event_id UUID NOT NULL,
  digest TEXT NOT NULL,
  PRIMARY KEY (org_id, network, account, event_id),
  FOREIGN KEY (org_id, network, account) REFERENCES vault(org_id, network, account) ON DELETE RESTRICT,
  CHECK (event_id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  CHECK (digest ~ '^[0-9a-f]{64}$')
);

CREATE TABLE job (
  org_id UUID NOT NULL,
  network TEXT NOT NULL,
  id UUID NOT NULL,
  job_type TEXT NOT NULL,
  payload JSONB NOT NULL,
  due BIGINT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  PRIMARY KEY (org_id, network, id),
  FOREIGN KEY (org_id, network) REFERENCES org(org_id, network) ON DELETE RESTRICT,
  CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  CHECK (char_length(btrim(job_type)) BETWEEN 1 AND 64),
  CHECK (jsonb_typeof(payload) = 'object'),
  CHECK (due >= 0),
  CHECK (attempt >= 0),
  CHECK (status IN ('pending','running','completed','failed','dead'))
);

CREATE INDEX job_status_due_idx
  ON job(status, due);

CREATE INDEX job_tenant_status_due_idx
  ON job(org_id, network, status, due);

CREATE TABLE page_metadata (
  org_id UUID NOT NULL,
  network TEXT NOT NULL,
  page TEXT NOT NULL,
  id TEXT NOT NULL,
  version BIGINT NOT NULL,
  record JSONB NOT NULL,
  PRIMARY KEY (org_id, network, page, id),
  FOREIGN KEY (org_id, network) REFERENCES org(org_id, network) ON DELETE RESTRICT,
  CHECK (page IN ('members','vaults','agents','merchants','overview','treasury','policies','analytics','reports','security','settings','commerce','payroll','campaigns','governance','activity','developer')),
  CHECK (char_length(btrim(id)) BETWEEN 1 AND 128),
  CHECK (version >= 0),
  CHECK (jsonb_typeof(record) = 'object')
);
