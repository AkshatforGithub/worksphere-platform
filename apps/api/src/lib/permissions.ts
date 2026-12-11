/**
 * Role-based permissions for workspace roles. Record-level checks live in the services.
 *
 * `auditor` is read-only: it can see projects, tasks, activity, analytics and the
 * audit log, and change nothing. Besides the permissions below, a guard
 * (middleware/read-only.ts) refuses every write request an auditor sends, so a
 * route that forgets a permission check still can't be used to change data.
 */
export type WorkspaceRole = "org_owner" | "project_manager" | "member" | "auditor";
export type Role = WorkspaceRole | "platform_admin";

const PERMISSIONS = {
  "org:update": ["org_owner"],
  "member:invite": ["org_owner"],
  "team:manage": ["org_owner", "project_manager"],
  "project:create": ["org_owner", "project_manager"],
  "project:update": ["org_owner", "project_manager"],
  "project:archive": ["org_owner"],
  "milestone:manage": ["org_owner", "project_manager"],
  "task:create": ["org_owner", "project_manager", "member"],
  "task:update_any": ["org_owner", "project_manager"],
  "task:delete": ["org_owner", "project_manager"],
  "comment:moderate": ["org_owner", "project_manager"],
  "activity:export": ["org_owner", "project_manager", "auditor"],
  "analytics:view": ["org_owner", "project_manager", "member", "auditor"],
  "analytics:workload": ["org_owner", "project_manager"],
  "agent:run": ["org_owner", "project_manager"],
  "jobs:manage": ["org_owner"],
  "workflow:manage": ["org_owner", "project_manager"],
  "audit:view": ["org_owner", "auditor"],
} as const satisfies Record<string, readonly WorkspaceRole[]>;

export type Permission = keyof typeof PERMISSIONS;

export function can(role: Role, permission: Permission): boolean {
  return (PERMISSIONS[permission] as readonly Role[]).includes(role);
}
