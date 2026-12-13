CREATE TYPE invite_types AS ENUM ('friend_request', 'circle_invite', 'public_invite', 'game_invite', 'room_invite');

CREATE TYPE invite_status AS ENUM('active', 'expired', 'revoked', 'declined');

CREATE TABLE invites(
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  type invite_types NOT NULL,
  creator_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_user_id UUID REFERENCES users(id) ON DELETE CASCADE, -- NULL for public invites
  circle_id UUID REFERENCES circles(id) ON DELETE CASCADE,
  game_id UUID REFERENCES games(game_id) ON DELETE CASCADE,
  room_code TEXT,
  max_uses INT NOT NULL DEFAULT 1 CHECK (max_uses > 0),
  used_count INT NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ,                                       -- NULL = never expires
  status invite_status NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT chk_invite_uses CHECK (used_count <= max_uses)
);

-- fetchAll: WHERE creator_user_id = $1 OR target_user_id = $1
CREATE INDEX idx_invites_creator ON invites(creator_user_id);
CREATE INDEX idx_invites_target ON invites(target_user_id);
-- expireOldInvites: WHERE status = 'active' AND expires_at < now()
CREATE INDEX idx_invites_active_expiry ON invites(expires_at) WHERE status = 'active';
