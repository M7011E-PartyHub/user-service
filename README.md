# PartyHub User service

Profiles, friends, consent, data export and deletion for PartyHub.
Node.js 22 + TypeScript + Express 5. Validates the Keycloak JWT on every request.

## Run it locally

You need the local environment of the **Infrastructure** repository (`deploy/local`: Postgres, Keycloak, RabbitMQ) running first.

```bash
cp .env.example .env   # then put the Postgres password of Infrastructure/deploy/local/.env in DATABASE_URL
npm ci
npm run dev            # http://localhost:3001 (applies the SQL migrations on start)
```

`npm run dev` loads `.env` automatically (variables already set in your shell take precedence).

No Node on the machine? Use Docker instead:

```bash
docker run --rm -it --network host -v "$PWD":/app -w /app node:22 bash
npm ci && npm run dev
```

## Configuration (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3001` | HTTP port |
| `KEYCLOAK_ISSUER` | `http://localhost:8080/realms/partyhub` | Expected `iss` claim of the tokens |
| `KEYCLOAK_JWKS_URL` | `<issuer>/protocol/openid-connect/certs` | Where the signing keys are downloaded from. Can differ from the issuer inside Docker/K3s |
| `CORS_ORIGINS` | `http://localhost:5173` | Comma separated browser origins |
| `DATABASE_URL` | `postgres://partyhub:change-me-local@localhost:5432/userdb` | PostgreSQL connection string |
| `RUN_MIGRATIONS` | `true` | Apply the SQL migrations when the service starts |
| `KEYCLOAK_URL` | `http://localhost:8080` | Keycloak base URL as seen from the service (admin API) |
| `KEYCLOAK_REALM` | `partyhub` | Realm name |
| `KEYCLOAK_GUEST_CLIENT_ID` / `KEYCLOAK_GUEST_CLIENT_SECRET` | `partyhub-guest` / dev secret | Service-account client used to create guests and delete accounts. Change the secret before deploying |
| `RABBITMQ_URL` | `amqp://partyhub:change-me-local@localhost:5672` | Event bus |
| `POLICY_VERSION` | `2026-12-01` | Current privacy policy version users must accept |
| `GUEST_MAX_AGE_HOURS` | `24` | Guest accounts older than this are deleted automatically |
| `GUEST_RATE_LIMIT_PER_MINUTE` | `10` | Guest accounts one IP address can create per minute |
| `OUTBOX_INTERVAL_MS` | `2000` | How often the background worker looks for pending work |

## Endpoints

Interactive documentation (Swagger UI): `http://localhost:3001/api/users/docs`
OpenAPI document: `http://localhost:3001/api/users/openapi.json`

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/health` | none | Liveness probe |
| GET | `/ready` | none | Readiness probe (checks the database) |
| GET | `/api/users/me` | JWT | Identity from the token + stored profile (created on first use). Guests get `profile: null` |
| PUT | `/api/users/me` | JWT, not guests | Update `displayName` / `avatar` (needs the terms accepted) |
| DELETE | `/api/users/me` | JWT | Delete my account and data; publishes `user.deleted` (202) |
| GET | `/api/users/me/consents` | JWT, not guests | Consents and current policy version |
| PUT | `/api/users/me/consents` | JWT, not guests | Accept / withdraw consents (the checkbox) |
| GET | `/api/users/me/export` | JWT | Download my data as a JSON file |
| POST | `/api/users/guests` | none (rate limited) | Create a guest account and get a 2 h token |

* Database schema, ER diagram and justification: [`docs/database.md`](docs/database.md)
* Privacy, consent, guests, export and deletion: [`docs/privacy.md`](docs/privacy.md)

## Tests

```bash
# Start the local Postgres first (Infrastructure/deploy/local), then:
TEST_DATABASE_URL=postgres://partyhub:PASSWORD@127.0.0.1:5432/userdb_test npm test
npm run typecheck
```
The test database `userdb_test` is created automatically. Without a reachable Postgres the database tests are
skipped (with a warning) and the rest still runs.

End-to-end tests against the real Keycloak, RabbitMQ and Postgres of Infrastructure/`deploy/local` (guest accounts, deletion, events):

```bash
E2E=1 RABBITMQ_URL=amqp://partyhub:PASSWORD@localhost:5672 \
  TEST_DATABASE_URL=postgres://partyhub:PASSWORD@127.0.0.1:5432/userdb_test npm test
```

## Get a token to try it

```bash
TOKEN=$(curl -s -X POST http://localhost:8080/realms/partyhub/protocol/openid-connect/token \
  -d grant_type=password -d client_id=partyhub-web -d username=alice -d password=password \
  | python3 -c "import sys,json;print(json.load(sys.stdin)['access_token'])")
curl -H "Authorization: Bearer $TOKEN" http://localhost:3001/api/users/me
```

## Run it as a container next to the local environment

The Infrastructure repository has the compose file for it. Clone both repositories side by side
(`~/Infrastructure` and `~/user-service`) and run:

```bash
cd ~/Infrastructure/deploy/local
docker compose -f docker-compose.yml -f docker-compose.user-service.yml up -d --build user-service
```

## Continuous integration

`.github/workflows/ci.yml` calls the shared workflow `Infrastructure/.github/workflows/service-ci.yml`
(`service_name: user-service`): the tests run on every pull request and the image is built and pushed to GHCR on pushes.

## Friends API

| Method and path | What it does |
| --- | --- |
| `GET /api/users/me/friends` | `{ items: [{ userId, displayName, status }] }`, status = `accepted`, `incoming` or `outgoing` |
| `POST /api/users/me/friends` `{ userId }` | Send a request (201). If the other player had already asked you it becomes a friendship (200) |
| `POST /api/users/me/friends/:id/accept` | Accept a request that `:id` sent you |
| `DELETE /api/users/me/friends/:id` | Remove a friend, decline or cancel a request (204) |

Guests get 403, terms must be accepted, ids must be UUIDs, at most 200 links per user. Friends are added by player id, so display names are never searched.
