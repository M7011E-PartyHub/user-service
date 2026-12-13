import { z } from "zod";

/**
 * Display names are plain text: letters, digits, spaces and _ . ' -  only.
 * Rejecting everything else (no < > & " ; ( ) ...) means a stored name can never carry
 * markup, which is the server-side half of the XSS protection (the React frontend escapes on output).
 */
export const DISPLAY_NAME_PATTERN = /^[\p{L}\p{N} _.'-]+$/u;
const DISALLOWED_CHARS = /[^\p{L}\p{N} _.'-]/gu;

function tidy(value: string): string {
  return value.normalize("NFC").replace(/\s+/g, " ").trim();
}

/** Shared by profiles and guest nicknames */
export const displayNameSchema = z
  .string()
  .transform(tidy)
  .pipe(
    z
      .string()
      .min(2, "Must have at least 2 characters")
      .max(30, "Must have at most 30 characters")
      .regex(DISPLAY_NAME_PATTERN, "Only letters, numbers, spaces and _ . ' - are allowed"),
  );

export const profileUpdateSchema = z
  .strictObject({
    displayName: displayNameSchema.optional(),
    avatar: z
      .string()
      .regex(/^[a-z0-9-]{1,32}$/, "Use 1-32 lowercase letters, numbers or dashes")
      .optional(),
  })
  .refine((v) => v.displayName !== undefined || v.avatar !== undefined, {
    message: "Send at least one of displayName or avatar",
  });

export type ProfileUpdate = z.infer<typeof profileUpdateSchema>;

/** First display name of a new profile, derived from the Keycloak username */
export function defaultDisplayName(username: string): string {
  const cleaned = tidy(username.replace(DISALLOWED_CHARS, "")).slice(0, 30).trim();
  return cleaned.length >= 2 ? cleaned : "Player";
}
