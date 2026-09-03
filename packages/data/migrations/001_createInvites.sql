CREATE TYPE invite_types AS ENUM ('friend_request', 'circle_invite', 'public_invite', 'game_invite', 'room_invite');

CREATE TYPE invite_status AS ENUM('active', 'expired', 'revoked');

CREATE TABLE invites(
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  type invite_types NOT NULL,
  creator_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_user_id UUID NOT NULL REFERENCES users(id),
  circle_id UUID REFERENCES circles(id),
  game_id UUID REFERENCES games(id),
  max_uses INT NOT NULL DEFAULT 1,
  used_count INT NOT NULL DEFAULT 0,
  expires_at TIMESTAMPZ,
  status invite_status NOT NULL DEFAULT 'active',
  created_at TIMESTAMPZ NOT NULL DEFAULT now(),
  CONSTRAINT(used_count<=max_uses)
);

--Should we add room_id?