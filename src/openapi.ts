/** OpenAPI 3 description served at /api/users/openapi.json and rendered at /api/users/docs */
export function buildOpenApi(): Record<string, unknown> {
  const unauthorized = { description: "Missing, invalid or expired token", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } };
  return {
    openapi: "3.0.3",
    info: {
      title: "PartyHub User service",
      version: "1.0.0",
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
        Identity: {
          type: "object",
          required: ["id", "username", "roles"],
          properties: {
            id: { type: "string", format: "uuid", description: "Keycloak subject" },
            username: { type: "string" },
            roles: { type: "array", items: { type: "string" }, example: ["player"] },
          },
        },
      },
    },
    paths: {
      "/health": {
        get: {
          tags: ["Health"],
          summary: "Liveness probe",
          responses: { "200": { description: "The process is up" } },
        },
      },
      "/api/users/me": {
        get: {
          tags: ["Profile"],
          summary: "Who am I (identity taken from the JWT)",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Identity", content: { "application/json": { schema: { $ref: "#/components/schemas/Identity" } } } },
            "401": unauthorized,
          },
        },
      },
    },
  };
}
