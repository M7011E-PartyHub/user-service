import { Router } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import type { Auth } from "../auth";
import { PURPOSES, listConsents, setConsents, type Purpose } from "../db/consents";
import { upsertUserIfMissing } from "../db/users";
import { validationError } from "../http";
import { notDeleted } from "../middleware";
import { defaultDisplayName } from "../profile";

const consentUpdateSchema = z
  .strictObject({
    policyVersion: z.string().min(1).max(32),
    terms: z.boolean().optional(),
    statistics: z.boolean().optional(),
  })
  .refine((v) => v.terms !== undefined || v.statistics !== undefined, {
    message: "Send at least one purpose (terms, statistics)",
  });

export function consentRouter(auth: Auth, db: Pool, policyVersion: string): Router {
  const router = Router();
  const active = [auth.authenticate, notDeleted(db), auth.denyRole("guest")];

  async function currentState(userId: string) {
    const rows = new Map((await listConsents(db, userId)).map((r) => [r.purpose, r]));
    const consents = {} as Record<Purpose, { granted: boolean; policyVersion: string | null; updatedAt: string | null }>;
    for (const purpose of PURPOSES) {
      const row = rows.get(purpose);
      consents[purpose] = {
        granted: row?.granted ?? false,
        policyVersion: row?.policyVersion ?? null,
        updatedAt: row?.updatedAt ?? null,
      };
    }
    return { currentPolicyVersion: policyVersion, consents };
  }

  router.get("/me/consents", ...active, async (req, res) => {
    res.json(await currentState(req.user!.id));
  });

  router.put("/me/consents", ...active, async (req, res) => {
    const parsed = consentUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      validationError(res, parsed.error);
      return;
    }
    if (parsed.data.policyVersion !== policyVersion) {
      res.status(409).json({
        error: "policy_outdated",
        message: `The current policy version is ${policyVersion}`,
        currentPolicyVersion: policyVersion,
      });
      return;
    }
    const user = req.user!;
    await upsertUserIfMissing(db, user.id, defaultDisplayName(user.username));
    await setConsents(db, user.id, { terms: parsed.data.terms, statistics: parsed.data.statistics }, policyVersion);
    res.json(await currentState(user.id));
  });

  return router;
}
