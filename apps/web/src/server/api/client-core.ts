/**
 * Calls the WorkSphere API (apps/api) from the Next.js server. No cookie access
 * here, so the proxy can use it too; `client.ts` adds the signed-in user.
 */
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

export type Options = {
  method?: string;
  body?: unknown;
  token?: string | null;
  signal?: AbortSignal;
  /** The browser's address and user agent, so the API's rate limits and session list see the person, not this server. */
  client?: { forwardedFor?: string | null; userAgent?: string | null };
};

/** Calls the API and returns the parsed JSON body, or throws ApiError. */
export async function api<T>(path: string, { method = "GET", body, token, signal, client }: Options = {}): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (token) headers.authorization = `Bearer ${token}`;
  if (client?.forwardedFor) headers["x-forwarded-for"] = client.forwardedFor;
  if (client?.userAgent) headers["user-agent"] = client.userAgent;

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

