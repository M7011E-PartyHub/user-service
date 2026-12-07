-- Up Migration
-- Current consent state: one row per user and purpose.
CREATE TABLE user_consents (
  user_id         uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  purpose         varchar(32) NOT NULL,
  granted         boolean     NOT NULL,
  policy_version  varchar(32) NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, purpose),
  CONSTRAINT user_consents_purpose CHECK (purpose IN ('terms', 'statistics'))
);

-- Append-only history: proof of when each consent was given or withdrawn.
CREATE TABLE consent_history (
  id              bigserial   PRIMARY KEY,
  user_id         uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  purpose         varchar(32) NOT NULL,
  granted         boolean     NOT NULL,
  policy_version  varchar(32) NOT NULL,
  changed_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT consent_history_purpose CHECK (purpose IN ('terms', 'statistics'))
);
CREATE INDEX consent_history_user_idx ON consent_history (user_id, changed_at);

-- Down Migration
DROP TABLE consent_history;
DROP TABLE user_consents;
