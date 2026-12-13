import { Router } from "express";
import type { Pool } from "pg";
import { deleteAccount } from "../accounts";
import type { Auth } from "../auth";
import { listConsentHistory, listConsents } from "../db/consents";
import { getProfile, listFriendships } from "../db/users";
import { notDeleted } from "../middleware";

export function privacyRouter(auth: Auth, db: Pool): Router {
  const router = Router();
  const active = [auth.authenticate, notDeleted(db)];

  // Right of access / portability: everything this service stores about the caller, as a JSON file
  router.get("/me/export", ...active, async (req, res) => {
    const user = req.user!;
    const exportedAt = new Date();
    const [profile, consents, consentHistory, friendships] = await Promise.all([
      getProfile(db, user.id),
      listConsents(db, user.id),
      listConsentHistory(db, user.id),
      listFriendships(db, user.id),
    ]);
    res
      .set("Cache-Control", "no-store")
      .set("Content-Disposition", `attachment; filename="partyhub-data-${exportedAt.toISOString().slice(0, 10)}.json"`)
      .json({
        format: "partyhub-user-export/1",
        exportedAt: exportedAt.toISOString(),
        service: "user-service",
        account: { id: user.id, username: user.username, roles: user.roles },
        profile,
        consents,
        consentHistory,
        friendships,
      });
  });

  // Right to erasure. The data is removed right away; telling the other services and removing the
  // Keycloak account is queued in the outbox (retried until it succeeds), hence 202.
  router.delete("/me", ...active, async (req, res) => {
    await deleteAccount(db, req.user!.id);
    res.status(202).json({ status: "accepted", message: "Your account and data are being deleted" });
  });

  return router;
}
