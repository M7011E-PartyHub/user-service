-- Up Migration
-- Transactional outbox: work that must happen after a user is deleted (tell the other services,
-- remove the Keycloak account). The row is written in the SAME transaction as the deletion, so it
-- cannot be lost; a background worker performs it, retries on failure and deletes the row afterwards.
CREATE TABLE outbox (
  id               bigserial    PRIMARY KEY,
  type             varchar(64)  NOT NULL,
  payload          jsonb        NOT NULL,
  attempts         integer      NOT NULL DEFAULT 0,
  last_error       text,
  created_at       timestamptz  NOT NULL DEFAULT now(),
  next_attempt_at  timestamptz  NOT NULL DEFAULT now(),
  CONSTRAINT outbox_type CHECK (type IN ('user.deleted', 'keycloak.delete-user'))
);
CREATE INDEX outbox_due_idx ON outbox (next_attempt_at);

-- Short-lived tombstones: an access token stays valid for a few minutes after the Keycloak account
-- is gone, so for a while the id of a deleted user is refused instead of silently recreating a profile.
-- Only an opaque id is kept and the row is purged once the token has expired.
CREATE TABLE deleted_users (
  user_id     uuid        PRIMARY KEY,
  deleted_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL
);
CREATE INDEX deleted_users_expires_idx ON deleted_users (expires_at);

-- Down Migration
DROP TABLE deleted_users;
DROP TABLE outbox;
