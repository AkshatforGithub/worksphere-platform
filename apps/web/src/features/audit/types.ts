export type AuditEvent = {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  actorId: string | null;
  actorName: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  requestId: string | null;
  createdAt: string;
};

export type AuditFilters = { action?: string; entityType?: string; actorId?: string; from?: string; to?: string; page?: number };
