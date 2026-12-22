/** OpenAPI 3 description served at /api/users/openapi.json and rendered at /api/users/docs */
export function buildOpenApi(): Record<string, unknown> {
  const errorBody = { content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } };
  const unauthorized = { description: "Missing, invalid or expired token", ...errorBody };
  const forbidden = { description: "The account is not allowed to do this (e.g. guest accounts)", ...errorBody };
  return {
    openapi: "3.0.3",
    info: {
      title: "PartyHub User service",
      version: "1.2.0",
      description: "Profiles, friends, consent, data export and deletion. All /api/users routes need a Keycloak JWT.",
    },
    servers: [{ url: "/" }],
    components: {
      securitySchemes: { bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" } },
      schemas: {
        Error: {
          type: "object",
          required: ["error", "message"],
          properties: { error: { type: "string", example: "unauthorized" }, message: { type: "string" } },
        },
        ValidationError: {
          type: "object",
          required: ["error", "message", "details"],
          properties: {
            error: { type: "string", example: "validation_error" },
            message: { type: "string" },
            details: {
              type: "array",
              items: {
                type: "object",
                properties: { field: { type: "string", example: "displayName" }, message: { type: "string" } },
              },
            },
          },
        },
        Profile: {
          type: "object",
          required: ["id", "displayName", "avatar", "createdAt", "updatedAt"],
          properties: {
            id: { type: "string", format: "uuid" },
            displayName: { type: "string", minLength: 2, maxLength: 30, example: "Alice" },
            avatar: { type: "string", example: "default" },
            createdAt: { type: "string", format: "date-time" },
            updatedAt: { type: "string", format: "date-time" },
          },
        },
        Me: {
          type: "object",
          required: ["id", "username", "roles", "guest", "profile"],
          properties: {
            id: { type: "string", format: "uuid", description: "Keycloak subject" },
            username: { type: "string" },
            roles: { type: "array", items: { type: "string" }, example: ["player"] },
            guest: { type: "boolean" },
            consent: {
              type: "object",
              properties: { terms: { type: "boolean" }, statistics: { type: "boolean" } },
              description: "Which consents are currently granted. Show the consent checkbox while terms is false.",
            },
            profile: { allOf: [{ $ref: "#/components/schemas/Profile" }], nullable: true, description: "null for guests" },
          },
        },
        FriendList: {
          type: "object",
          required: ["items"],
          properties: {
            items: {
              type: "array",
              items: {
                type: "object",
                required: ["userId", "displayName", "status"],
                properties: {
                  userId: { type: "string", format: "uuid" },
                  displayName: { type: "string" },
                  status: { type: "string", enum: ["accepted", "incoming", "outgoing"] },
                },
              },
            },
          },
        },
        ConsentEntry: {
          type: "object",
          required: ["granted", "policyVersion", "updatedAt"],
          properties: {
            granted: { type: "boolean" },
            policyVersion: { type: "string", nullable: true, example: "2026-12-01" },
            updatedAt: { type: "string", format: "date-time", nullable: true },
          },
        },
        ConsentState: {
          type: "object",
          required: ["currentPolicyVersion", "consents"],
          properties: {
            currentPolicyVersion: { type: "string", example: "2026-12-01" },
            consents: {
              type: "object",
              properties: {
                terms: { $ref: "#/components/schemas/ConsentEntry" },
                statistics: { $ref: "#/components/schemas/ConsentEntry" },
              },
            },
          },
        },
        ConsentUpdate: {
          type: "object",
          additionalProperties: false,
          required: ["policyVersion"],
          description: "Send at least one purpose. terms = accept the terms of use, statistics = appear in leaderboards and statistics.",
          properties: {
            policyVersion: { type: "string", example: "2026-12-01", description: "Must be the current policy version" },
            terms: { type: "boolean" },
            statistics: { type: "boolean" },
          },
        },
        GuestRequest: {
          type: "object",
          additionalProperties: false,
          properties: {
            nickname: { type: "string", minLength: 2, maxLength: 30, example: "Pizza Lover", description: "Optional. Default: Guest" },
          },
        },
        GuestSession: {
          type: "object",
          required: ["accessToken", "tokenType", "expiresIn", "guest"],
          properties: {
            accessToken: { type: "string", description: "JWT with the single role guest" },
            tokenType: { type: "string", example: "Bearer" },
            expiresIn: { type: "integer", example: 7200, description: "Seconds" },
            guest: {
              type: "object",
              properties: {
                id: { type: "string", format: "uuid" },
                username: { type: "string", example: "guest-3fa91c0b2d" },
                nickname: { type: "string" },
              },
            },
          },
        },
        DataExport: {
          type: "object",
          description: "Everything the User service stores about the caller",
          properties: {
            format: { type: "string", example: "partyhub-user-export/1" },
            exportedAt: { type: "string", format: "date-time" },
            service: { type: "string", example: "user-service" },
            account: { $ref: "#/components/schemas/Identity" },
            profile: { allOf: [{ $ref: "#/components/schemas/Profile" }], nullable: true },
            consents: { type: "array", items: { type: "object" } },
            consentHistory: { type: "array", items: { type: "object" } },
            friendships: { type: "array", items: { type: "object" } },
          },
        },
        ProfileUpdate: {
          type: "object",
          additionalProperties: false,
          minProperties: 1,
          properties: {
            displayName: {
              type: "string",
              minLength: 2,
              maxLength: 30,
              description: "Letters, numbers, spaces and _ . ' - only",
              example: "Alice B.",
            },
            avatar: { type: "string", pattern: "^[a-z0-9-]{1,32}$", example: "rocket" },
          },
        },
      },
    },
    paths: {
      "/health": {
        get: { tags: ["Health"], summary: "Liveness probe", responses: { "200": { description: "The process is up" } } },
      },
      "/ready": {
        get: {
          tags: ["Health"],
          summary: "Readiness probe (checks the database)",
          responses: { "200": { description: "Ready" }, "503": { description: "Database unreachable" } },
        },
      },
      "/api/users/me": {
        get: {
          tags: ["Profile"],
          summary: "Who am I: identity from the JWT plus the stored profile",
          description: "The profile is created on first use. Guests get profile: null and nothing is stored.",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Identity and profile", content: { "application/json": { schema: { $ref: "#/components/schemas/Me" } } } },
            "401": unauthorized,
          },
        },
        put: {
          tags: ["Profile"],
          summary: "Update my profile",
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: { "application/json": { schema: { $ref: "#/components/schemas/ProfileUpdate" } } },
          },
          responses: {
            "200": { description: "Updated profile", content: { "application/json": { schema: { $ref: "#/components/schemas/Profile" } } } },
            "400": { description: "Invalid body", content: { "application/json": { schema: { $ref: "#/components/schemas/ValidationError" } } } },
            "401": unauthorized,
            "403": { description: "Guest account, or the terms were not accepted yet (error: consent_required)", ...errorBody },
          },
        },
        delete: {
          tags: ["Privacy"],
          summary: "Delete my account and data (right to erasure)",
          description:
            "Personal data is removed immediately. The Keycloak account is removed and the user.deleted event is published " +
            "afterwards by a background worker that retries until it succeeds, hence 202. Guests can use it to leave.",
          security: [{ bearerAuth: [] }],
          responses: {
            "202": { description: "Deletion accepted" },
            "401": unauthorized,
          },
        },
      },
      "/api/users/me/consents": {
        get: {
          tags: ["Consent"],
          summary: "My consents and the current policy version",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Consent state", content: { "application/json": { schema: { $ref: "#/components/schemas/ConsentState" } } } },
            "401": unauthorized,
            "403": forbidden,
          },
        },
        put: {
          tags: ["Consent"],
          summary: "Accept or withdraw consents (the consent checkbox)",
          security: [{ bearerAuth: [] }],
          requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/ConsentUpdate" } } } },
          responses: {
            "200": { description: "New consent state", content: { "application/json": { schema: { $ref: "#/components/schemas/ConsentState" } } } },
            "400": { description: "Invalid body", content: { "application/json": { schema: { $ref: "#/components/schemas/ValidationError" } } } },
            "401": unauthorized,
            "403": forbidden,
            "409": { description: "policyVersion is not the current one (error: policy_outdated)", ...errorBody },
          },
        },
      },
      "/api/users/me/export": {
        get: {
          tags: ["Privacy"],
          summary: "Download my data as JSON (right of access and portability)",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": {
              description: "JSON file (Content-Disposition: attachment)",
              content: { "application/json": { schema: { $ref: "#/components/schemas/DataExport" } } },
            },
            "401": unauthorized,
          },
        },
      },
      "/api/users/me/friends": {
        get: {
          tags: ["Friends"],
          summary: "My friends and friend requests",
          description: "status is accepted, incoming (someone asked me) or outgoing (I asked them). Guests get 403.",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "List", content: { "application/json": { schema: { $ref: "#/components/schemas/FriendList" } } } },
            "401": unauthorized,
            "403": forbidden,
          },
        },
        post: {
          tags: ["Friends"],
          summary: "Send a friend request by player id",
          description: "If that player had already asked me, the request is accepted instead (200).",
          security: [{ bearerAuth: [] }],
          requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["userId"], properties: { userId: { type: "string", format: "uuid" } } } } } },
          responses: {
            "200": { description: "Both had asked: now friends" },
            "201": { description: "Request sent" },
            "400": { description: "Invalid body, or yourself (error: cannot_befriend_self)", content: { "application/json": { schema: { $ref: "#/components/schemas/ValidationError" } } } },
            "401": unauthorized,
            "403": { description: "Guest, or terms not accepted (consent_required)", ...errorBody },
            "404": { description: "No player has that id (user_not_found)", ...errorBody },
            "409": { description: "already_friends, request_exists or friend_limit", ...errorBody },
          },
        },
      },
      "/api/users/me/friends/{id}/accept": {
        post: {
          tags: ["Friends"],
          summary: "Accept a request someone sent me",
          security: [{ bearerAuth: [] }],
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
          responses: {
            "200": { description: "Now friends" },
            "400": { description: "Invalid id", ...errorBody },
            "401": unauthorized,
            "403": forbidden,
            "404": { description: "No pending request from that player", ...errorBody },
          },
        },
      },
      "/api/users/me/friends/{id}": {
        delete: {
          tags: ["Friends"],
          summary: "Remove a friend, decline a request or cancel mine",
          security: [{ bearerAuth: [] }],
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
          responses: {
            "204": { description: "Removed" },
            "400": { description: "Invalid id", ...errorBody },
            "401": unauthorized,
            "403": forbidden,
            "404": { description: "No such link", ...errorBody },
          },
        },
      },
      "/api/users/guests": {
        post: {
          tags: ["Guests"],
          summary: "Play without an account",
          description:
            "Creates a temporary Keycloak account with the single role guest (no e-mail, no password for the user) and returns a " +
            "2 hour token. Guest accounts are deleted automatically after 24 hours. Rate limited per IP address.",
          requestBody: { required: false, content: { "application/json": { schema: { $ref: "#/components/schemas/GuestRequest" } } } },
          responses: {
            "201": { description: "Guest session", content: { "application/json": { schema: { $ref: "#/components/schemas/GuestSession" } } } },
            "400": { description: "Invalid nickname", content: { "application/json": { schema: { $ref: "#/components/schemas/ValidationError" } } } },
            "429": { description: "Too many requests from this address", ...errorBody },
            "502": { description: "Keycloak is not available", ...errorBody },
          },
        },
      },
    },
  };
}
