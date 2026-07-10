CREATE TYPE invite_types AS ENUM ('friend_request', 'circle_invite', 'public_invite', 'game_invite')

CREATE TABLE invites(
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  type invite_types NOT NULL,
  creator_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_user_id UUID NOT NULL REFERENCES users(id)
);