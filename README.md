# PartyHub User service

Profiles, friends, consent, data export and deletion for PartyHub.
Node.js 22 + TypeScript + Express 5. Validates the Keycloak JWT on every request.

## Run it locally

You need the local environment of the **Infrastructure** repository (`deploy/local`: Postgres, Keycloak, RabbitMQ) running first.

```bash
cp .env.example .env
npm ci
npm run dev            # http://localhost:3001
```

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

## Endpoints

Interactive documentation (Swagger UI): `http://localhost:3001/api/users/docs`
OpenAPI document: `http://localhost:3001/api/users/openapi.json`

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/health` | none | Liveness probe |
| GET | `/api/users/me` | JWT | Identity taken from the token |

## Tests

```bash
npm test          # unit + HTTP tests, no external services needed
npm run typecheck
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
