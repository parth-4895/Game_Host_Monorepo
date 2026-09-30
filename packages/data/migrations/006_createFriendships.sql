CREATE TYPE friendship_status AS ENUM('pending', 'friends', 'block_first_second', 'block_second_first', 'block_both', 'rejected');

CREATE TABLE friendships(
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_first_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_second_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type friendship_status NOT NULL,
  initiator UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  CHECK(user_first_id < user_second_id), -- enforces canonical order
  UNIQUE(user_first_id, user_second_id)  -- target of the repo's ON CONFLICT
);

-- Lookups are "all friendships where I'm either side"; the UNIQUE index
-- covers user_first_id, this covers user_second_id.
CREATE INDEX idx_friendships_second ON friendships(user_second_id);
CREATE INDEX idx_friendships_type ON friendships(type);
