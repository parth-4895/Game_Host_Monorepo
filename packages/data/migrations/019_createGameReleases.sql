CREATE TABLE game_releases (
  id UUID PRIMARY KEY,
  game_id UUID NOT NULL REFERENCES games(game_id),
  version TEXT NOT NULL,
  release_hash TEXT NOT NULL CHECK (release_hash ~ '^[a-f0-9]{64}$'),
  descriptor JSONB NOT NULL,
  artifact_status TEXT NOT NULL DEFAULT 'available' CHECK (artifact_status IN ('available','deleting','deleted')),
  disabled_at TIMESTAMPTZ,
  published_at TIMESTAMPTZ,
  superseded_at TIMESTAMPTZ,
  rollback_protected BOOLEAN NOT NULL DEFAULT false,
  artifacts_deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(game_id, version),
  UNIQUE(game_id, id)
);
ALTER TABLE games ADD COLUMN published_release_id UUID;
ALTER TABLE games ADD COLUMN disabled_at TIMESTAMPTZ;
ALTER TABLE games ADD COLUMN trust_level TEXT NOT NULL DEFAULT 'sandboxed' CHECK (trust_level IN ('trusted','sandboxed'));
-- Only the reviewed first-party identities already present in the repository are trusted.
UPDATE games SET trust_level='trusted' WHERE game_id IN
 ('39c5c0ad-5c98-4626-9270-4fb44c0eec33','359e912b-0dbd-4481-8a4e-bbd18df20b78');
ALTER TABLE games ADD CONSTRAINT games_published_release_fk FOREIGN KEY(game_id,published_release_id) REFERENCES game_releases(game_id,id);
ALTER TABLE async_matches ADD COLUMN release_id UUID REFERENCES game_releases(id);
ALTER TABLE score_submissions ADD COLUMN release_id UUID REFERENCES game_releases(id);

CREATE TABLE release_references (
  kind TEXT NOT NULL CHECK (kind IN ('room','async','singleplayer')),
  reference_id TEXT NOT NULL,
  release_id UUID NOT NULL REFERENCES game_releases(id),
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(kind,reference_id),
  CHECK (kind='singleplayer' OR expires_at IS NULL)
);
CREATE INDEX release_references_release ON release_references(release_id);
CREATE INDEX async_matches_active_release ON async_matches(release_id) WHERE status='active';

CREATE TABLE sdk_deprecations (
  sdk_major INTEGER PRIMARY KEY CHECK (sdk_major>=1),
  announced_at TIMESTAMPTZ NOT NULL,
  effective_at TIMESTAMPTZ NOT NULL,
  emergency BOOLEAN NOT NULL DEFAULT false,
  reason TEXT NOT NULL,
  CHECK (emergency OR effective_at-announced_at >= interval '2160 hours')
);

CREATE FUNCTION protect_release_metadata() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.id,NEW.game_id,NEW.version,NEW.release_hash,NEW.descriptor,NEW.created_at)
     IS DISTINCT FROM ROW(OLD.id,OLD.game_id,OLD.version,OLD.release_hash,OLD.descriptor,OLD.created_at) THEN
    RAISE EXCEPTION 'Release identity, hashes and descriptor are immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER game_release_immutable BEFORE UPDATE ON game_releases FOR EACH ROW EXECUTE FUNCTION protect_release_metadata();
CREATE FUNCTION retain_release_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Release audit metadata cannot be deleted'; END $$;
CREATE TRIGGER game_release_retain_audit BEFORE DELETE ON game_releases FOR EACH ROW EXECUTE FUNCTION retain_release_audit();
