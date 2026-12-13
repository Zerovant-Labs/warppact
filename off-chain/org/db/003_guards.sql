-- WarpPact V2 Organization and Accounting Schema (PostgreSQL)
-- Migration 003: Lifecycle transition guards, immutability, and version CAS enforcement.

CREATE OR REPLACE FUNCTION warppact_guard_agent_status()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;
  IF OLD.status = 'registered' AND NEW.status IN ('provisioned', 'revoked', 'retired') THEN
    RETURN NEW;
  END IF;
  IF OLD.status = 'provisioned' AND NEW.status IN ('active', 'suspended', 'revoked', 'retired') THEN
    RETURN NEW;
  END IF;
  IF OLD.status = 'active' AND NEW.status IN ('suspended', 'revoked', 'retired') THEN
    RETURN NEW;
  END IF;
  IF OLD.status = 'suspended' AND NEW.status IN ('active', 'revoked', 'retired') THEN
    RETURN NEW;
  END IF;
  IF OLD.status = 'revoked' AND NEW.status = 'retired' THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'ILLEGAL_AGENT_STATE_TRANSITION: % -> %', OLD.status, NEW.status;
END;
$$;

CREATE TRIGGER agent_status_transition_trg
  BEFORE UPDATE ON agent
  FOR EACH ROW
  EXECUTE FUNCTION warppact_guard_agent_status();

CREATE OR REPLACE FUNCTION warppact_guard_credential_revoked()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.revoked = TRUE AND NEW.revoked = FALSE THEN
    RAISE EXCEPTION 'REVOKED_CREDENTIAL_IMMUTABLE';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER credential_revocation_immutable_trg
  BEFORE UPDATE ON credential
  FOR EACH ROW
  EXECUTE FUNCTION warppact_guard_credential_revoked();

CREATE OR REPLACE FUNCTION warppact_guard_vault_version()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.version < OLD.version THEN
    RAISE EXCEPTION 'VAULT_VERSION_REGRESSION: % -> %', OLD.version, NEW.version;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER vault_version_monotonic_trg
  BEFORE UPDATE ON vault
  FOR EACH ROW
  EXECUTE FUNCTION warppact_guard_vault_version();

CREATE OR REPLACE FUNCTION warppact_guard_projection_version()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.version <= OLD.version THEN
    RAISE EXCEPTION 'PROJECTION_VERSION_REGRESSION: % -> %', OLD.version, NEW.version;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER projection_version_monotonic_trg
  BEFORE UPDATE ON projection
  FOR EACH ROW
  EXECUTE FUNCTION warppact_guard_projection_version();

CREATE OR REPLACE FUNCTION warppact_guard_journal_update()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.org_id <> OLD.org_id
     OR NEW.network <> OLD.network
     OR NEW.account <> OLD.account
     OR NEW.tx <> OLD.tx
     OR NEW.output_index <> OLD.output_index
     OR NEW.asset <> OLD.asset
     OR NEW.leg <> OLD.leg
     OR NEW.block <> OLD.block
     OR NEW.q <> OLD.q
     OR NEW.direction <> OLD.direction
     OR NEW.category <> OLD.category THEN
    RAISE EXCEPTION 'JOURNAL_IMMUTABLE';
  END IF;
  IF OLD.canonical = FALSE AND NEW.canonical = TRUE THEN
    RAISE EXCEPTION 'JOURNAL_ORPHAN_CANNOT_REACTIVATE';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER journal_immutable_update_trg
  BEFORE UPDATE ON journal
  FOR EACH ROW
  EXECUTE FUNCTION warppact_guard_journal_update();

CREATE OR REPLACE FUNCTION warppact_guard_journal_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'JOURNAL_APPEND_ONLY';
END;
$$;

CREATE TRIGGER journal_no_delete_trg
  BEFORE DELETE ON journal
  FOR EACH ROW
  EXECUTE FUNCTION warppact_guard_journal_delete();

CREATE OR REPLACE FUNCTION warppact_guard_job_replay()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.attempt < OLD.attempt THEN
    RAISE EXCEPTION 'JOB_ATTEMPT_REGRESSION';
  END IF;
  IF OLD.status IN ('completed', 'dead') AND NEW.status IN ('pending', 'running') THEN
    RAISE EXCEPTION 'JOB_REPLAY_DENIED';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER job_replay_guard_trg
  BEFORE UPDATE ON job
  FOR EACH ROW
  EXECUTE FUNCTION warppact_guard_job_replay();

CREATE OR REPLACE FUNCTION warppact_guard_page_metadata_version()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.version <= OLD.version THEN
    RAISE EXCEPTION 'PAGE_METADATA_VERSION_REGRESSION: % -> %', OLD.version, NEW.version;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER page_metadata_version_monotonic_trg
  BEFORE UPDATE ON page_metadata
  FOR EACH ROW
  EXECUTE FUNCTION warppact_guard_page_metadata_version();
