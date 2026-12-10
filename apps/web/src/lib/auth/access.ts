/**
 * Route access policy: which roles may open which pages, and where each role lands.
 *
 * Used by `src/proxy.ts` (fast, optimistic redirect before rendering) and by the
 * sidebar to build role-specific navigation. Pages still re-check on the server
 * through `requireRole` in `src/server/auth/session.ts`.
 *
 * Unknown paths are denied by default: a new page is invisible until it gets a rule.
 */
import { WORKSPACE_ROLES, type Role } from "./roles";

/** Pages anyone can open, signed in or not. */
export const PUBLIC_PATHS = ["/login", "/forbidden"] as const;

type RouteRule = { prefix: string; roles: readonly Role[] };

export const ROUTE_RULES: readonly RouteRule[] = [
  { prefix: "/admin", roles: ["platform_admin"] },
  { prefix: "/members", roles: ["org_owner"] },
  { prefix: "/dashboard", roles: WORKSPACE_ROLES },
  { prefix: "/projects", roles: WORKSPACE_ROLES },
  { prefix: "/my-tasks", roles: WORKSPACE_ROLES },
  { prefix: "/integrations", roles: WORKSPACE_ROLES },
  { prefix: "/api/attachments", roles: WORKSPACE_ROLES },
  { prefix: "/api/assistant", roles: WORKSPACE_ROLES },
  { prefix: "/api/events", roles: WORKSPACE_ROLES },
];

function matches(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.some((p) => matches(pathname, p));
}

/** True when `role` may open `pathname`. Unknown paths are denied. */
export function canAccess(role: Role, pathname: string): boolean {
  if (isPublicPath(pathname)) return true;
  const rule = ROUTE_RULES.find((r) => matches(pathname, r.prefix));
  return rule ? rule.roles.includes(role) : false;
}

export function homeFor(role: Role): string {
  return role === "platform_admin" ? "/admin" : "/dashboard";
}

/**
 * Only same-site, absolute paths are accepted as a post-login destination.
 * Prevents open redirects such as `?next=//evil.example`.
 */
export function safeNextPath(next: string | null | undefined): string | null {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return null;
  return next;
}

export type NavItem = { href: string; label: string; icon: string };

const NAV: Record<Role, NavItem[]> = {
  platform_admin: [{ href: "/admin", label: "Organizations", icon: "◫" }],
  org_owner: [
    { href: "/dashboard", label: "Overview", icon: "⌂" },
    { href: "/projects", label: "Projects", icon: "▤" },
    { href: "/my-tasks", label: "My tasks", icon: "✓" },
    { href: "/members", label: "Members", icon: "☺" },
    { href: "/integrations", label: "Integrations", icon: "⇄" },
  ],
  project_manager: [
    { href: "/dashboard", label: "Overview", icon: "⌂" },
    { href: "/projects", label: "Projects", icon: "▤" },
    { href: "/my-tasks", label: "My tasks", icon: "✓" },
    { href: "/integrations", label: "Integrations", icon: "⇄" },
  ],
  member: [
    { href: "/dashboard", label: "Overview", icon: "⌂" },
    { href: "/my-tasks", label: "My tasks", icon: "✓" },
    { href: "/projects", label: "Projects", icon: "▤" },
    { href: "/integrations", label: "Integrations", icon: "⇄" },
  ],
};

/** Navigation for a role. Every item is guaranteed to pass `canAccess`. */
export function navFor(role: Role): NavItem[] {
  return NAV[role].filter((item) => canAccess(role, item.href));
}
