/**
 * Server-side client for the WorkSphere API (apps/api). The browser never talks
 * to the API directly: pages, server actions and route handlers call it here
 * with the signed-in user's token from the httpOnly cookie.
 */
import "server-only";
import { cookies } from "next/headers";
import { SESSION_COOKIE } from "@/lib/auth/config";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, string>,
    readonly requestId?: string,
  ) {
    super(message);
  }
}

export function apiUrl(path: string): string {
  const base = (process.env.API_URL ?? "http://127.0.0.1:4000").replace(/\/+$/, "");
  return `${base}/api/v1${path}`;
}

type Options = { method?: string; body?: unknown; token?: string | null; signal?: AbortSignal };

/** The session token from the cookie, if any. */
export async function sessionToken(): Promise<string | null> {
  return (await cookies()).get(SESSION_COOKIE)?.value ?? null;
}

/** Calls the API and returns the parsed JSON body, or throws ApiError. */
export async function api<T>(path: string, { method = "GET", body, token, signal }: Options = {}): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (token) headers.authorization = `Bearer ${token}`;

  let res: Response;
  try {
    res = await fetch(apiUrl(path), { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: "no-store", signal });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new ApiError(503, "UNAVAILABLE", "WorkSphere is having trouble reaching its server. Try again in a moment.");
  }
  if (res.status === 204) return undefined as T;
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const e = json?.error;
    throw new ApiError(res.status, e?.code ?? "INTERNAL", e?.message ?? "Something went wrong. Try again.", e?.details, e?.requestId);
  }
  return json as T;
}

/** Same as `api`, as the signed-in user. */
export async function apiAsUser<T>(path: string, options: Omit<Options, "token"> = {}): Promise<T> {
  return api<T>(path, { ...options, token: await sessionToken() });
}
