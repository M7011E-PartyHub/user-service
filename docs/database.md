# User service database (userdb)

PostgreSQL 16, one database per service (`userdb`). The schema is created by the SQL files in `migrations/`
and applied with [node-pg-migrate](https://github.com/salsita/node-pg-migrate) (`npm run migrate:up|down`, or
automatically when the service starts).

## ER diagram

```mermaid
erDiagram
    users ||--o{ user_consents : "has current"
    users ||--o{ consent_history : "has history"
    users ||--o{ friendships : "requests"
    users ||--o{ friendships : "receives"

    users {
        uuid id PK "Keycloak subject"
        varchar display_name "2-30 chars, plain text"
        varchar avatar "preset key"
        timestamptz created_at
        timestamptz updated_at
    }
    user_consents {
        uuid user_id PK,FK
        varchar purpose PK "terms | statistics"
        boolean granted
        varchar policy_version
        timestamptz updated_at
    }
    consent_history {
        bigserial id PK
        uuid user_id FK
        varchar purpose "terms | statistics"
        boolean granted
        varchar policy_version
        timestamptz changed_at
    }
    friendships {
        uuid requester_id PK,FK
        uuid addressee_id PK,FK
        varchar status "pending | accepted"
        timestamptz created_at
        timestamptz responded_at
    }
```

## Design decisions and justification

| Decision | Why |
|---|---|
| `users.id` is the Keycloak `sub` (uuid) | One identity across services. The user table never stores passwords, e-mail or tokens: Keycloak is the only place that holds credentials. |
| Only `display_name`, `avatar` and timestamps are stored | Data minimisation (GDPR art. 5): nothing is collected that the game does not need. |
| `display_name` is not unique | Players can choose common names, and a uniqueness check would leak which names exist. Friends are found by id. |
| Consent split in `user_consents` (current state) and `consent_history` (append-only) | The controller must be able to prove when and for which policy version consent was given or withdrawn, while the current state stays a cheap primary-key lookup. |
| `CHECK` constraints on purpose, status and display name length | The database enforces the rules even if a bug skips the validation in the API. |
| `friendships` has a unique index on `LEAST(a,b), GREATEST(a,b)` | A pair of users can be linked only once, no matter who sent the request. A `CHECK` forbids befriending yourself. |
| `ON DELETE CASCADE` from `users` to every child table | Deleting a user removes all their personal data in one statement (right to erasure). |
| `timestamptz` everywhere | Unambiguous times across time zones and servers. |
| SQL migrations with up and down parts | The schema is versioned in Git, reproducible on every machine and reversible. The tests run down and up again. |

## SQL injection protection (REQ21)

* Every query uses parameter placeholders (`$1`, `$2`, ...) through `node-postgres`; user input is never concatenated into SQL.
  See `src/db/users.ts`.
* Input is validated with zod before it reaches the database (length, allowed characters, unknown fields rejected).
* The tests in `test/database.test.ts` store payloads such as `Robert'); DROP TABLE users;--` and check that they are kept as
  plain text, the table still exists and other rows are untouched.
* The database role used by the service only needs the permissions of its own database.

## XSS protection

* Display names accept only letters, digits, spaces and `_ . ' -`, so markup cannot be stored (`<`, `>`, `&`, `"` are rejected).
* The API only returns JSON (never HTML), and `helmet` adds `X-Content-Type-Options: nosniff` and other headers.
* The React frontend renders names as text (React escapes values by default) and never uses `dangerouslySetInnerHTML`.

## Useful commands

```bash
npm run migrate:up                     # apply pending migrations (needs DATABASE_URL)
npm run migrate:down                   # revert the last migration
npm run migrate:create -- add-something  # new SQL migration file
```
