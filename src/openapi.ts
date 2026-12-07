/** OpenAPI 3 description served at /api/users/openapi.json and rendered at /api/users/docs */
export function buildOpenApi(): Record<string, unknown> {
  const errorBody = { content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } };
  const unauthorized = { description: "Missing, invalid or expired token", ...errorBody };
  const forbidden = { description: "The account is not allowed to do this (e.g. guest accounts)", ...errorBody };
  return {
    openapi: "3.0.3",
    info: {
      title: "PartyHub User service",
      version: "1.1.0",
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
            profile: { allOf: [{ $ref: "#/components/schemas/Profile" }], nullable: true, description: "null for guests" },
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
            "403": forbidden,
          },
        },
      },
    },
  };
}
