import { z } from "zod";

export const createInvitationBody = z
  .object({
    email: z.string().trim().toLowerCase().email("Enter a valid email address").max(254),
    // Owners can't be invited; ownership is transferred, not granted by invitation.
    role: z.enum(["project_manager", "member", "auditor"], { message: "Choose project manager, member or auditor" }),
  })
  .strict();
