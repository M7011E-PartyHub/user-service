-- Up Migration
-- One row per friend request. status 'pending' becomes 'accepted' when the addressee accepts.
CREATE TABLE friendships (
  requester_id  uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  addressee_id  uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  status        varchar(16) NOT NULL DEFAULT 'pending',
  created_at    timestamptz NOT NULL DEFAULT now(),
  responded_at  timestamptz,
  PRIMARY KEY (requester_id, addressee_id),
  CONSTRAINT friendships_status CHECK (status IN ('pending', 'accepted')),
  CONSTRAINT friendships_not_self CHECK (requester_id <> addressee_id)
);

-- A pair of users can only be linked once, whichever of them sent the request.
CREATE UNIQUE INDEX friendships_pair_unique
  ON friendships (LEAST(requester_id, addressee_id), GREATEST(requester_id, addressee_id));
CREATE INDEX friendships_addressee_idx ON friendships (addressee_id);

-- Down Migration
DROP TABLE friendships;
