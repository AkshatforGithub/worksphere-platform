export const TOKEN_SCOPES = [
  { scope: "tasks:read", label: "read projects and tasks" },
  { scope: "knowledge:read", label: "search project notes" },
  { scope: "calendar:read", label: "read upcoming deadlines" },
  { scope: "tasks:propose", label: "propose new tasks (you confirm them here)" },
  { scope: "comments:propose", label: "propose comments (you confirm them here)" },
] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number]["scope"];

export type ApiToken = { id: string; name: string; scopes: TokenScope[]; createdAt: string; expiresAt: string; lastUsedAt: string | null };
export type NewApiToken = { id: string; name: string; scopes: TokenScope[]; expiresAt: string; token: string };

export type IntegrationsOverview = {
  emailNotifications: boolean;
  email: { driver: "off" | "log" | "smtp" | "resend" };
  storage: { driver: "off" | "local" | "s3"; maxBytes: number };
  calendarFeed: { active: boolean; createdAt: string | null; lastUsedAt: string | null };
  mcp: { enabled: boolean; url: string };
  tokens: ApiToken[];
};

/** A change the assistant (in the app or through an MCP client) proposed for this person. */
export type PendingAction = {
  id: string;
  tool: string;
  status: "proposed" | "confirmed" | "rejected" | "blocked" | "undone";
  summary: string;
  source: "assistant" | "mcp";
  projectId: string;
  result: { taskId?: string; key?: string; commentId?: string } | null;
  expiresAt: string;
  createdAt: string;
  decidedAt: string | null;
  undoneAt: string | null;
  undoUntil: string | null;
};
