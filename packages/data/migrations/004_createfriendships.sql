CREATE TYPE friendship_status AS ENUM('pending', 'friends', 'block_first_second', 'block_second_first', 'block_both', 'rejected');

CREATE TABLE friendships(
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_first_id UUID REFERENCES users(id),
  user_second_id UUID REFERENCES users(id),
  type friendship_status NOT NULL
  created_at TIMESTAMPZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPZ NOT NULL DEFAULT now(),initiator UUID REFERENCES users(id) ,
  CHECK(user_first_id < user_second_id), -- enforces canonical order
  UNIQUE(user_first_id, user_second_id)
);

CREATE UNIQUE INDEX idx_pair ON friendships(LEAST(user_first_id, user_second_id), GREATEST(user_first_id, user_second_id));
CREATE INDEX idx_friendships_type ON friendships(type);