import { z } from "zod";

export const API_TOKEN_SCOPES = ["tasks:read", "knowledge:read", "calendar:read", "tasks:propose", "comments:propose"] as const;
export type ApiTokenScope = (typeof API_TOKEN_SCOPES)[number];

export const preferencesBody = z.object({ emailNotifications: z.boolean() }).strict();

export const createTokenBody = (maxDays: number) =>
  z
    .object({
      name: z.string().trim().min(1, "Name the token, e.g. the app that will use it").max(60, "Keep the name under 60 characters"),
      scopes: z.array(z.enum(API_TOKEN_SCOPES)).min(1, "Pick at least one scope").max(API_TOKEN_SCOPES.length).transform((s) => [...new Set(s)]),
      expiresInDays: z.number().int().min(1).max(maxDays, `Tokens last at most ${maxDays} days`).default(Math.min(30, maxDays)),
    })
    .strict();
