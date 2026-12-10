import { z } from "zod";

export const teamBody = z.object({ name: z.string().trim().min(2, "Name must be at least 2 characters").max(60) }).strict();
