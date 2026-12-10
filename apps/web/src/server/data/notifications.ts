import "server-only";
import { apiAsUser, ApiError } from "@/server/api/client";

/** Unread count for the bell's first paint; 0 when notifications can't be read right now. */
export async function getUnreadCount(): Promise<number> {
  try {
    return (await apiAsUser<{ data: { unread: number } }>("/notifications/unread-count")).data.unread;
  } catch (err) {
    if (err instanceof ApiError && err.status !== 401) return 0;
    throw err;
  }
}
