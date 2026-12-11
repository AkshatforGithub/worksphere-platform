/**
 * Roles and permissions for WorkSphere.
 *
 * This module is pure (no Next.js or server imports) so the same rules can be
 * used by the proxy, server components, server actions and client UI.
 * The UI uses it only to hide controls; the server always re-checks.
 */

export const ROLES = ["platform_admin", "org_owner", "project_manager", "member", "auditor"] as const;
export type Role = (typeof ROLES)[number];

/** Roles that live inside an organization (everyone except the platform admin). */
export const WORKSPACE_ROLES = ["org_owner", "project_manager", "member", "auditor"] as const satisfies readonly Role[];

/** Workspace roles that can change things (everyone except the read-only auditor). */
export const EDITOR_ROLES = ["org_owner", "project_manager", "member"] as const satisfies readonly Role[];
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];

/** Roles an organization owner may hand out through an invitation. */
export const INVITABLE_ROLES = ["project_manager", "member", "auditor"] as const satisfies readonly Role[];

export const ROLE_LABELS: Record<Role, string> = {
  platform_admin: "Platform admin",
  org_owner: "Organization owner",
  project_manager: "Project manager",
  member: "Team member",
  auditor: "Auditor (read-only)",
};

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

export const PERMISSIONS = {
  "platform:read": ["platform_admin"],
  "project:read": ["org_owner", "project_manager", "member", "auditor"],
  "project:create": ["org_owner", "project_manager"],
  "member:read": ["org_owner"],
  "member:invite": ["org_owner"],
  "task:read": ["org_owner", "project_manager", "member", "auditor"],
  "workspace:write": ["org_owner", "project_manager", "member"],
  "workflow:manage": ["org_owner", "project_manager"],
  "audit:read": ["org_owner", "auditor"],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export function can(role: Role, permission: Permission): boolean {
  return (PERMISSIONS[permission] as readonly Role[]).includes(role);
}
