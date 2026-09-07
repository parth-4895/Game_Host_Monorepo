CREATE TYPE process_status AS ENUM('pending', 'processed');

CREATE TABLE invite_acceptances(
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invite_id UUID REFERENCES invites(id),
  claimed_by UUID REFERENCES users(id),  -- never needs to be NULL
  claim_token TEXT,
  accepted_at TIMESTAMPZ DEFAULT now(),
  status process_status NOT NULL DEFAULT 'pending',
  processed_at TIMESTAMPZ 
);


CREATE INDEX idx_invite_acceptances 
ON invite_acceptances(status, processed_at)
WHERE status='pending' AND processed_at IS NULL;