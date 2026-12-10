import { z } from "zod";

export const pageQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type PageQuery = z.infer<typeof pageQuery>;

export type Page<T> = { data: T[]; meta: { page: number; pageSize: number; total: number; totalPages: number } };

export function toPage<T>(rows: T[], total: number, { page, pageSize }: PageQuery): Page<T> {
  return { data: rows, meta: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) } };
}

export const offsetOf = ({ page, pageSize }: PageQuery) => (page - 1) * pageSize;
