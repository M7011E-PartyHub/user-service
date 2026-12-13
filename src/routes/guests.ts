import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { validationError } from "../http";
import type { KeycloakClient } from "../keycloak/admin";
import { displayNameSchema } from "../profile";

const guestSchema = z.strictObject({ nickname: displayNameSchema.optional() });

export function guestsRouter(keycloak: KeycloakClient, limitPerMinute: number): Router {
  const router = Router();
  // Public endpoint that creates accounts: keep it from being abused
  const limiter = rateLimit({
    windowMs: 60_000,
    limit: limitPerMinute,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { error: "too_many_requests", message: "Too many guest accounts requested, try again in a minute" },
  });

  router.post("/guests", limiter, async (req, res) => {
    const parsed = guestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      validationError(res, parsed.error);
      return;
    }
    try {
      const guest = await keycloak.createGuest(parsed.data.nickname ?? "Guest");
      res.status(201).set("Cache-Control", "no-store").json({
        accessToken: guest.accessToken,
        tokenType: "Bearer",
        expiresIn: guest.expiresIn,
        guest: { id: guest.id, username: guest.username, nickname: guest.nickname },
      });
    } catch (err) {
      console.error("Could not create a guest:", (err as Error).message);
      res.status(502).json({ error: "guest_unavailable", message: "Guest access is not available right now" });
    }
  });

  return router;
}
