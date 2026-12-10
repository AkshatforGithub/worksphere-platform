import { z } from "zod";

export const commentBody = z.object({ body: z.string().trim().min(1, "Write something first").max(5000, "Keep comments under 5000 characters") }).strict();
