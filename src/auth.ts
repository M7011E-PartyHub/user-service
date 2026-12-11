import type { NextFunction, Request, RequestHandler, Response } from "express";
import { jwtVerify, type JWTVerifyGetKey } from "jose";

export interface AuthUser {
  /** Keycloak subject (stable user id) */
  id: string;
  username: string;
  /** Realm roles from the token (realm_access.roles) */
  roles: string[];
}

declare module "express-serve-static-core" {
  interface Request {
    user?: AuthUser;
  }
}

export interface AuthOptions {
  /** Expected "iss" claim */
  issuer: string;
  /** Key resolver: createRemoteJWKSet(...) in production, createLocalJWKSet(...) in tests */
  getKey: JWTVerifyGetKey;
}

export interface Auth {
  authenticate: RequestHandler;
  /** Allows the request if the user has at least one of the roles */
  requireRole: (...allowed: string[]) => RequestHandler;
  /** Rejects the request (403) if the user has any of the roles, e.g. denyRole("guest") */
  denyRole: (...denied: string[]) => RequestHandler;
}

function reject(res: Response, status: 401 | 403, error: string, message: string): void {
  if (status === 401) res.set("WWW-Authenticate", 'Bearer realm="partyhub"');
  res.status(status).json({ error, message });
}

export function createAuth(options: AuthOptions): Auth {
  const authenticate: RequestHandler = async (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    if (!header || !header.startsWith("Bearer ")) {
      return reject(res, 401, "unauthorized", "Missing bearer token");
    }
    const token = header.slice("Bearer ".length).trim();
    try {
      const { payload } = await jwtVerify(token, options.getKey, {
        issuer: options.issuer,
        algorithms: ["RS256"],
        clockTolerance: 5,
      });
      if (typeof payload.sub !== "string" || payload.sub.length === 0) {
        throw new Error("token without subject");
      }
      const realmAccess = payload.realm_access as { roles?: unknown } | undefined;
      const roles = Array.isArray(realmAccess?.roles)
        ? realmAccess.roles.filter((r): r is string => typeof r === "string")
        : [];
      req.user = {
        id: payload.sub,
        username: typeof payload.preferred_username === "string" ? payload.preferred_username : payload.sub,
        roles,
      };
      next();
    } catch {
      // Never reveal why verification failed (signature, issuer, expiry...)
      reject(res, 401, "unauthorized", "Invalid or expired token");
    }
  };

  const requireRole =
    (...allowed: string[]): RequestHandler =>
    (req: Request, res: Response, next: NextFunction) => {
      const roles = req.user?.roles ?? [];
      if (allowed.some((r) => roles.includes(r))) return next();
      reject(res, 403, "forbidden", "You do not have permission to do this");
    };

  const denyRole =
    (...denied: string[]): RequestHandler =>
    (req: Request, res: Response, next: NextFunction) => {
      const roles = req.user?.roles ?? [];
      if (!denied.some((r) => roles.includes(r))) return next();
      reject(res, 403, "forbidden", "This action is not available for your account type");
    };

  return { authenticate, requireRole, denyRole };
}
