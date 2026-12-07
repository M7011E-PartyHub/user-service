-- Up Migration
-- Profile data owned by the User service. The id is the Keycloak subject ("sub" claim),
-- so no password, e-mail or other credentials are stored here (data minimisation).
CREATE TABLE users (
  id            uuid        PRIMARY KEY,
  display_name  varchar(30) NOT NULL,
  avatar        varchar(32) NOT NULL DEFAULT 'default',
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_display_name_length CHECK (char_length(btrim(display_name)) >= 2)
);

-- Down Migration
DROP TABLE users;
