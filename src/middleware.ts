import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { Pool } from "pg";
import { isDeleted } from "./accounts";

/** After authenticate: refuses tokens of accounts that were just deleted (tombstone) */
export function notDeleted(db: Pool): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (req.user && (await isDeleted(db, req.user.id))) {
      res.status(401).json({ error: "account_deleted", message: "This account has been deleted" });
      return;
    }
    next();
  };
}
