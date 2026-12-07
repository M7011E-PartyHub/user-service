import type { Response } from "express";
import type { ZodError } from "zod";

export function validationError(res: Response, error: ZodError): void {
  res.status(400).json({
    error: "validation_error",
    message: "The request body is not valid",
    details: error.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
  });
}
