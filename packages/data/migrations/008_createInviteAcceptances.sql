-- pending   -> accepted, waiting for the invite-worker
-- processed -> worker finished the side effects
-- failed    -> worker gave up (markAcceptanceFailed)
-- declined  -> audit row written by declineInvite, never queued
CREATE TYPE process_status AS ENUM('pending', 'processed', 'failed', 'declined');

CREATE TABLE invite_acceptances(
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invite_id UUID NOT NULL REFERENCES invites(id) ON DELETE CASCADE,
  claimed_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  claim_token TEXT,
  accepted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  status process_status NOT NULL DEFAULT 'pending',
  processed_at TIMESTAMPTZ
);

-- The invite-worker's queue scan: pending rows oldest first.
CREATE INDEX idx_invite_acceptances_pending
  ON invite_acceptances(accepted_at)
  WHERE status = 'pending' AND processed_at IS NULL;
