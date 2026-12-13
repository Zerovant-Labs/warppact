-- WarpPact V2 Organization and Accounting Schema (PostgreSQL)
-- Migration 002: Non-owner service role and forced tenant RLS isolation on T=(org_id, network).

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'warppact_service') THEN
    CREATE ROLE warppact_service NOLOGIN NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO warppact_service;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  org,
  member,
  vault,
  member_assignment,
  agent,
  agent_verb,
  credential,
  policy,
  proposal,
  vote,
  allocation,
  expense,
  payroll,
  campaign,
  claim,
  merchant,
  journal,
  projection,
  inbox,
  job,
  page_metadata
TO warppact_service;

GRANT SELECT, INSERT, UPDATE ON cursor, block_map TO warppact_service;
GRANT SELECT ON journal_with_slot TO warppact_service;

ALTER VIEW journal_with_slot SET (security_invoker = true);

ALTER TABLE org ENABLE ROW LEVEL SECURITY;
ALTER TABLE org FORCE ROW LEVEL SECURITY;
CREATE POLICY org_tenant_isolation ON org
  FOR ALL
  USING (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  )
  WITH CHECK (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  );

ALTER TABLE member ENABLE ROW LEVEL SECURITY;
ALTER TABLE member FORCE ROW LEVEL SECURITY;
CREATE POLICY member_tenant_isolation ON member
  FOR ALL
  USING (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  )
  WITH CHECK (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  );

ALTER TABLE vault ENABLE ROW LEVEL SECURITY;
ALTER TABLE vault FORCE ROW LEVEL SECURITY;
CREATE POLICY vault_tenant_isolation ON vault
  FOR ALL
  USING (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  )
  WITH CHECK (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  );

ALTER TABLE member_assignment ENABLE ROW LEVEL SECURITY;
ALTER TABLE member_assignment FORCE ROW LEVEL SECURITY;
CREATE POLICY member_assignment_tenant_isolation ON member_assignment
  FOR ALL
  USING (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  )
  WITH CHECK (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  );

ALTER TABLE agent ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent FORCE ROW LEVEL SECURITY;
CREATE POLICY agent_tenant_isolation ON agent
  FOR ALL
  USING (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  )
  WITH CHECK (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  );

ALTER TABLE agent_verb ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_verb FORCE ROW LEVEL SECURITY;
CREATE POLICY agent_verb_tenant_isolation ON agent_verb
  FOR ALL
  USING (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  )
  WITH CHECK (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  );

ALTER TABLE credential ENABLE ROW LEVEL SECURITY;
ALTER TABLE credential FORCE ROW LEVEL SECURITY;
CREATE POLICY credential_tenant_isolation ON credential
  FOR ALL
  USING (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  )
  WITH CHECK (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  );

ALTER TABLE policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy FORCE ROW LEVEL SECURITY;
CREATE POLICY policy_tenant_isolation ON policy
  FOR ALL
  USING (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  )
  WITH CHECK (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  );

ALTER TABLE proposal ENABLE ROW LEVEL SECURITY;
ALTER TABLE proposal FORCE ROW LEVEL SECURITY;
CREATE POLICY proposal_tenant_isolation ON proposal
  FOR ALL
  USING (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  )
  WITH CHECK (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  );

ALTER TABLE vote ENABLE ROW LEVEL SECURITY;
ALTER TABLE vote FORCE ROW LEVEL SECURITY;
CREATE POLICY vote_tenant_isolation ON vote
  FOR ALL
  USING (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  )
  WITH CHECK (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  );

ALTER TABLE allocation ENABLE ROW LEVEL SECURITY;
ALTER TABLE allocation FORCE ROW LEVEL SECURITY;
CREATE POLICY allocation_tenant_isolation ON allocation
  FOR ALL
  USING (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  )
  WITH CHECK (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  );

ALTER TABLE expense ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense FORCE ROW LEVEL SECURITY;
CREATE POLICY expense_tenant_isolation ON expense
  FOR ALL
  USING (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  )
  WITH CHECK (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  );

ALTER TABLE payroll ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll FORCE ROW LEVEL SECURITY;
CREATE POLICY payroll_tenant_isolation ON payroll
  FOR ALL
  USING (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  )
  WITH CHECK (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  );

ALTER TABLE campaign ENABLE ROW LEVEL SECURITY;
ALTER TABLE campaign FORCE ROW LEVEL SECURITY;
CREATE POLICY campaign_tenant_isolation ON campaign
  FOR ALL
  USING (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  )
  WITH CHECK (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  );

ALTER TABLE claim ENABLE ROW LEVEL SECURITY;
ALTER TABLE claim FORCE ROW LEVEL SECURITY;
CREATE POLICY claim_tenant_isolation ON claim
  FOR ALL
  USING (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  )
  WITH CHECK (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  );

ALTER TABLE merchant ENABLE ROW LEVEL SECURITY;
ALTER TABLE merchant FORCE ROW LEVEL SECURITY;
CREATE POLICY merchant_tenant_isolation ON merchant
  FOR ALL
  USING (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  )
  WITH CHECK (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  );

ALTER TABLE journal ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal FORCE ROW LEVEL SECURITY;
CREATE POLICY journal_tenant_isolation ON journal
  FOR ALL
  USING (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  )
  WITH CHECK (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  );

ALTER TABLE projection ENABLE ROW LEVEL SECURITY;
ALTER TABLE projection FORCE ROW LEVEL SECURITY;
CREATE POLICY projection_tenant_isolation ON projection
  FOR ALL
  USING (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  )
  WITH CHECK (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  );

ALTER TABLE inbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE inbox FORCE ROW LEVEL SECURITY;
CREATE POLICY inbox_tenant_isolation ON inbox
  FOR ALL
  USING (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  )
  WITH CHECK (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  );

ALTER TABLE job ENABLE ROW LEVEL SECURITY;
ALTER TABLE job FORCE ROW LEVEL SECURITY;
CREATE POLICY job_tenant_isolation ON job
  FOR ALL
  USING (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  )
  WITH CHECK (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  );

ALTER TABLE page_metadata ENABLE ROW LEVEL SECURITY;
ALTER TABLE page_metadata FORCE ROW LEVEL SECURITY;
CREATE POLICY page_metadata_tenant_isolation ON page_metadata
  FOR ALL
  USING (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  )
  WITH CHECK (
    org_id = NULLIF(current_setting('app.org_id', true), '')::uuid
    AND network = NULLIF(current_setting('app.network', true), '')
  );
