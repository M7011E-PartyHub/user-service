import { Router } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import type { Auth } from "../auth";
import { hasTerms } from "../db/consents";
import {
  MAX_FRIEND_LINKS,
  acceptFriendRequest,
  countFriendLinks,
  listFriends,
  removeFriendLink,
  sendFriendRequest,
  userExists,
} from "../db/friends";
import { upsertUserIfMissing } from "../db/users";
import { validationError } from "../http";
import { notDeleted } from "../middleware";
import { defaultDisplayName } from "../profile";

const sendSchema = z.strictObject({ userId: z.uuid() });
const idParam = z.uuid();

/**
 * Friends: ids only cross the API. A user finds a friend by the id shown on their profile,
 * so display names (which are not unique) never have to be searched.
 */
export function friendsRouter(auth: Auth, db: Pool): Router {
  const router = Router();
  const active = [auth.authenticate, notDeleted(db), auth.denyRole("guest")];

  const notFound = { error: "not_found", message: "There is no such friend or request" };

  router.get("/me/friends", ...active, async (req, res) => {
    res.json({ items: await listFriends(db, req.user!.id) });
  });

  router.post("/me/friends", ...active, async (req, res) => {
    const parsed = sendSchema.safeParse(req.body);
    if (!parsed.success) {
      validationError(res, parsed.error);
      return;
    }
    const me = req.user!;
    const other = parsed.data.userId.toLowerCase();
    if (other === me.id) {
      res.status(400).json({ error: "cannot_befriend_self", message: "You cannot send a friend request to yourself" });
      return;
    }
    await upsertUserIfMissing(db, me.id, defaultDisplayName(me.username));
    if (!(await hasTerms(db, me.id))) {
      res.status(403).json({ error: "consent_required", message: "Accept the terms before adding friends" });
      return;
    }
    if (!(await userExists(db, other))) {
      res.status(404).json({ error: "user_not_found", message: "No player has that id" });
      return;
    }
    if ((await countFriendLinks(db, me.id)) >= MAX_FRIEND_LINKS) {
      res.status(409).json({ error: "friend_limit", message: `You can have at most ${MAX_FRIEND_LINKS} friends and requests` });
      return;
    }
    const result = await sendFriendRequest(db, me.id, other);
    if (result === "already_friends") {
      res.status(409).json({ error: "already_friends", message: "You are already friends" });
    } else if (result === "already_requested") {
      res.status(409).json({ error: "request_exists", message: "You already sent a request to this player" });
    } else {
      res.status(result === "created" ? 201 : 200).json({ userId: other, status: result === "created" ? "outgoing" : "accepted" });
    }
  });

  router.post("/me/friends/:id/accept", ...active, async (req, res) => {
    const id = idParam.safeParse(req.params.id);
    if (!id.success) {
      res.status(400).json({ error: "validation_error", message: "The id is not valid" });
      return;
    }
    if (!(await hasTerms(db, req.user!.id))) {
      res.status(403).json({ error: "consent_required", message: "Accept the terms before adding friends" });
      return;
    }
    if (!(await acceptFriendRequest(db, req.user!.id, id.data.toLowerCase()))) {
      res.status(404).json(notFound);
      return;
    }
    res.json({ userId: id.data.toLowerCase(), status: "accepted" });
  });

  router.delete("/me/friends/:id", ...active, async (req, res) => {
    const id = idParam.safeParse(req.params.id);
    if (!id.success) {
      res.status(400).json({ error: "validation_error", message: "The id is not valid" });
      return;
    }
    if (!(await removeFriendLink(db, req.user!.id, id.data.toLowerCase()))) {
      res.status(404).json(notFound);
      return;
    }
    res.status(204).end();
  });

  return router;
}
