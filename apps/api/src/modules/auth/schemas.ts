import { z } from "zod";
import { PASSWORD_MAX } from "../../lib/passwords.js";

export const loginBody = z
  .object({
    email: z.string().trim().toLowerCase().email("Enter a valid email address").max(254),
    // Length only: the hash check decides. Capped so huge inputs can't make hashing slow.
    password: z.string().min(1, "Enter your password").max(PASSWORD_MAX, `Passwords are at most ${PASSWORD_MAX} characters`),
  })
  .strict();

export const refreshBody = z.object({ refreshToken: z.string().min(20).max(200) }).strict();
