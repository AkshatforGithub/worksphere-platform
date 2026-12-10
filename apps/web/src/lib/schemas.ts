/**
 * Input schemas shared by forms (client-side feedback) and server actions
 * (the authoritative check). The server never trusts that the client ran them.
 */
import { z } from "zod";
import { INVITABLE_ROLES } from "@/lib/auth/roles";

const trimmed = (field: string) => z.string({ error: `${field} is required` }).trim();

export const loginSchema = z.object({
  email: trimmed("Email").min(1, "Email is required").max(254).pipe(z.email("Enter a valid email address")),
  // Not trimmed: spaces can be part of a password. Length only; the API checks it.
  password: z.string({ error: "Password is required" }).min(1, "Password is required").max(128, "Passwords are at most 128 characters"),
});
export type LoginInput = z.infer<typeof loginSchema>;

const isoDate = /^\d{4}-\d{2}-\d{2}$/;

export const createProjectSchema = z.object({
  name: trimmed("Name").min(3, "Name must be at least 3 characters").max(80, "Name must be 80 characters or fewer"),
  key: trimmed("Key")
    .toUpperCase()
    .regex(/^[A-Z]{2,6}$/, "Key must be 2–6 letters, e.g. WS"),
  // Optional fields: browsers and form libraries may send "", null or nothing; all mean "not set".
  description: z.preprocess(
    (v) => v ?? "",
    z.string().trim().max(500, "Description must be 500 characters or fewer"),
  ),
  dueDate: z
    .preprocess((v) => v ?? "", z.string({ error: "Enter a valid date" }).trim())
    .refine((v) => v === "" || (isoDate.test(v) && !Number.isNaN(Date.parse(v))), "Enter a valid date")
    .transform((v) => (v === "" ? null : v)),
});
export type CreateProjectInput = z.input<typeof createProjectSchema>;
export type CreateProjectValues = z.output<typeof createProjectSchema>;

export const inviteMemberSchema = z.object({
  email: trimmed("Email").min(1, "Email is required").max(254).toLowerCase().pipe(z.email("Enter a valid email address")),
  role: z.enum(INVITABLE_ROLES, { error: "Choose a role" }),
});
export type InviteMemberInput = z.input<typeof inviteMemberSchema>;
export type InviteMemberValues = z.output<typeof inviteMemberSchema>;
