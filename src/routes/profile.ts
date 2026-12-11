import { Router } from "express";
import type { Pool } from "pg";
import type { Auth } from "../auth";
import { listConsents } from "../db/consents";
import { getProfile, updateProfile, upsertUserIfMissing } from "../db/users";
import { hasTerms } from "../db/consents";
import { validationError } from "../http";
import { notDeleted } from "../middleware";
import { defaultDisplayName, profileUpdateSchema } from "../profile";

export function profileRouter(auth: Auth, db: Pool): Router {
  const router = Router();
  const active = [auth.authenticate, notDeleted(db)];

  // Identity from the token + stored profile. The profile is created on first use.
  router.get("/me", ...active, async (req, res) => {
    const user = req.user!;
    if (user.roles.includes("guest")) {
      // Guests are anonymous: nothing is stored about them
      res.json({ ...user, guest: true, profile: null, consent: { terms: false, statistics: false } });
      return;
    }
    await upsertUserIfMissing(db, user.id, defaultDisplayName(user.username));
    const profile = await getProfile(db, user.id);
    const granted = new Set((await listConsents(db, user.id)).filter((c) => c.granted).map((c) => c.purpose));
    res.json({
      ...user,
      guest: false,
      profile,
      consent: { terms: granted.has("terms"), statistics: granted.has("statistics") },
    });
  });

  router.put("/me", ...active, auth.denyRole("guest"), async (req, res) => {
    const parsed = profileUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      validationError(res, parsed.error);
      return;
    }
    const user = req.user!;
    await upsertUserIfMissing(db, user.id, defaultDisplayName(user.username));
    if (!(await hasTerms(db, user.id))) {
      res.status(403).json({ error: "consent_required", message: "Accept the terms before editing your profile" });
      return;
    }
    const profile = await updateProfile(db, user.id, parsed.data);
    res.json(profile);
  });

  return router;
}
