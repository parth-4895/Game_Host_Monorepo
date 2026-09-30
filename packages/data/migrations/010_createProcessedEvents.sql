-- Idempotency ledger for Redis Streams consumers that write to Postgres.
-- A consumer inserts (group, stream message id) in the SAME transaction as
-- its writes; a redelivered message conflicts on the primary key and is
-- skipped. See packages/data/streams/idempotency.js.
--
-- Rows only need to outlive the redelivery window (minutes to hours); the
-- analytics-worker's processed-events-cleanup job deletes old ones.
CREATE TABLE processed_events(
  consumer_group TEXT NOT NULL,
  message_id TEXT NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  PRIMARY KEY (consumer_group, message_id)
);

CREATE INDEX idx_processed_events_processed_at ON processed_events(processed_at);
