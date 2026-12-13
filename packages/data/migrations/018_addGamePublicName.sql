-- Preserve existing UUID primary/foreign keys. Registration owns this name, not GitHub.
ALTER TABLE games ADD COLUMN public_name TEXT;
ALTER TABLE games ADD CONSTRAINT games_public_name_format CHECK (
  public_name ~ '^[a-z0-9]+(-[a-z0-9]+)*/[a-z0-9]+(-[a-z0-9]+)*$'
  AND length(public_name) <= 120
);
CREATE UNIQUE INDEX games_public_name_unique ON games(public_name) WHERE public_name IS NOT NULL;
-- Existing rows remain valid; backfill from reviewed registrations before requiring it.
