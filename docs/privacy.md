# Privacy, consent and data deletion (User service)

What the User service stores, why, and how a person exercises their rights. Written for REQ24-REQ25.

## Data stored by this service

| Data | Where | Purpose | Retention |
|---|---|---|---|
| Display name, avatar | `users` | Show the player to friends and in games | Until the account is deleted |
| Consent answers and their history | `user_consents`, `consent_history` | Prove what the user agreed to and when | Until the account is deleted |
| Friend links (ids only) | `friendships` | Friends list | Until either user is deleted |
| Opaque id of a just-deleted account | `deleted_users` | Refuse its still-valid token | 3 hours, then purged |
| Pending delete / publish work | `outbox` | Finish the deletion reliably | Removed as soon as it succeeds |

E-mail, password and login data live only in Keycloak. Guests are not stored in this database at all.

## Data minimisation

* The profile has no real name, birth date, location or e-mail.
* Guests get a Keycloak account with the single role `guest`, a placeholder e-mail on the `.invalid` domain and a nickname.
  It is deleted automatically after 24 hours (`GUEST_MAX_AGE_HOURS`).
* The export never returns other people's data, only their ids. The friends list (`GET /me/friends`) returns, for each friend or request, only the id and the display name, which the other player chose to show; nothing else about them.

## Guest anonymity

* `POST /api/users/guests` needs no credentials. Nothing identifies the person: the account has a random username.
* A guest cannot edit a profile, manage consents or have friends (those routes answer 403).
* Guest tokens last 2 hours and there is no refresh token. The per-IP rate limit protects the endpoint.
* A guest can leave early with `DELETE /api/users/me`.

## Consent (the checkbox)

1. After the first login `GET /api/users/me` returns `consent.terms = false`: the frontend shows the checkbox.
2. The frontend sends `PUT /api/users/me/consents` with `{ "policyVersion": "<current>", "terms": true, "statistics": true|false }`.
   The current version comes from `GET /api/users/me/consents`; an old version is refused with 409 so the user always agrees to the text they saw.
3. Until `terms` is granted, profile edits answer 403 `consent_required`.
4. Optional consent (`statistics`) can be withdrawn at any time with the same endpoint. Every change adds a row to `consent_history`.

## Right of access and portability (save JSON)

`GET /api/users/me/export` returns a JSON file (`Content-Disposition: attachment`) with the account, profile, consents,
consent history and friend links stored by this service. Data kept by other services (game statistics, question packs) is
exported by those services; the frontend can combine the files.

## Right to erasure (delete JSON / account)

`DELETE /api/users/me` runs one database transaction that:

1. deletes the user row (foreign keys with `ON DELETE CASCADE` remove consents, history and friendships),
2. writes a short-lived tombstone so the access token that is still valid cannot recreate the profile,
3. writes two rows in the `outbox` table: the `user.deleted` event and the Keycloak account deletion.

A background worker then publishes the event and deletes the Keycloak account. Both steps are retried with exponential
backoff until they succeed, so a RabbitMQ or Keycloak outage delays the deletion but never loses it
(transactional outbox pattern, at-least-once delivery).

### The `user.deleted` event

Exchange `partyhub.events` (topic, durable), routing key `user.deleted`, persistent message, published with broker confirmation.

```json
{
  "id": "6f1d2c52-7a54-4a39-9c9d-0f9ce5a0c8a1",
  "type": "user.deleted",
  "occurredAt": "2026-12-05T10:00:00.000Z",
  "version": 1,
  "data": { "userId": "33aed2b0-0f15-4e9b-85ce-79122bdfadd8", "deletedAt": "2026-12-05T10:00:00.000Z" }
}
```

Consumers (Stats, Content) must delete everything they hold for `data.userId` and ignore an `id` they already processed.
Guests are covered too: their `userId` is the id of their temporary Keycloak account, and the automatic purge of old guests
uses the same flow, so leaderboards never keep data of expired guests.

## Security notes

* Every route except `/health`, `/ready` and guest creation requires a valid Keycloak JWT (RS256, issuer checked).
* Input is validated with zod; display names cannot contain markup (XSS) and all SQL uses parameters (see `docs/database.md`).
* The service account used for guests and deletion (`partyhub-guest`) only has `manage-users`, `view-users`, `query-users` and `view-realm`.
  Its secret comes from the environment (`KEYCLOAK_GUEST_CLIENT_SECRET`); change the development value before deploying.
