import { Router } from "express";
import type { Pool } from "pg";
import type { Auth } from "../auth";
import { getProfile, updateProfile, upsertUserIfMissing } from "../db/users";
import { validationError } from "../http";
import { defaultDisplayName, profileUpdateSchema } from "../profile";

export function profileRouter(auth: Auth, db: Pool): Router {
  const router = Router();

  // Identity from the token + stored profile. The profile is created on first use.
  router.get("/me", auth.authenticate, async (req, res) => {
    const user = req.user!;
    if (user.roles.includes("guest")) {
      // Guests are anonymous: nothing is stored about them
      res.json({ ...user, guest: true, profile: null });
      return;
    }
    await upsertUserIfMissing(db, user.id, defaultDisplayName(user.username));
    const profile = await getProfile(db, user.id);
    res.json({ ...user, guest: false, profile });
  });

  router.put("/me", auth.authenticate, auth.denyRole("guest"), async (req, res) => {
    const parsed = profileUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      validationError(res, parsed.error);
      return;
    }
    const user = req.user!;
    await upsertUserIfMissing(db, user.id, defaultDisplayName(user.username));
    const profile = await updateProfile(db, user.id, parsed.data);
    res.json(profile);
  });

  return router;
}
