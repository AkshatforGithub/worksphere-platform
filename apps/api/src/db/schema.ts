/**
 * Database schema. Every tenant-owned table carries `org_id`, and every query in
 * the repositories filters on it, so one organization can never read another's
 * rows. Ids are prefixed text (e.g. `prj_...`) so they are readable in logs.
 */
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  vector,
} from "drizzle-orm/pg-core";

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

export const organizations = pgTable(
  "organizations",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique(),
    plan: text("plan").notNull().default("free"),
    createdAt: createdAt(),
  },
  (t) => [check("organizations_plan_check", sql`${t.plan} in ('free', 'team', 'business')`)],
);

export const users = pgTable(
  "users",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    isPlatformAdmin: boolean("is_platform_admin").notNull().default(false),
    // Null until the person sets a password; such accounts can't sign in.
    passwordHash: text("password_hash"),
    // Email about assignments and due dates (Assessment 08). In-app notifications are always on.
    emailNotifications: boolean("email_notifications").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("users_email_unique").on(sql`lower(${t.email})`)],
);

export const memberships = pgTable(
  "memberships",
  {
    orgId: text("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.userId] }),
    index("memberships_user_idx").on(t.userId),
    check("memberships_role_check", sql`${t.role} in ('org_owner', 'project_manager', 'member', 'auditor')`),
  ],
);

export const invitations = pgTable(
  "invitations",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: text("role").notNull(),
    status: text("status").notNull().default("pending"),
    invitedBy: text("invited_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    // One pending invitation per email per organization.
    uniqueIndex("invitations_pending_email_unique").on(t.orgId, sql`lower(${t.email})`).where(sql`${t.status} = 'pending'`),
    check("invitations_role_check", sql`${t.role} in ('project_manager', 'member', 'auditor')`),
    check("invitations_status_check", sql`${t.status} in ('pending', 'revoked', 'accepted')`),
  ],
);

export const teams = pgTable(
  "teams",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("teams_org_name_unique").on(t.orgId, sql`lower(${t.name})`)],
);

export const teamMembers = pgTable(
  "team_members",
  {
    teamId: text("team_id").notNull().references(() => teams.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    orgId: text("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.teamId, t.userId] })],
);

export const projects = pgTable(
  "projects",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    status: text("status").notNull().default("active"),
    dueDate: date("due_date"),
    nextTaskNumber: integer("next_task_number").notNull().default(1),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("projects_org_key_unique").on(t.orgId, t.key),
    index("projects_org_created_idx").on(t.orgId, t.createdAt),
    check("projects_status_check", sql`${t.status} in ('active', 'on_hold', 'completed')`),
    check("projects_key_check", sql`${t.key} ~ '^[A-Z]{2,6}$'`),
  ],
);

export const milestones = pgTable(
  "milestones",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    dueDate: date("due_date"),
    status: text("status").notNull().default("open"),
    createdAt: createdAt(),
  },
  (t) => [
    index("milestones_project_idx").on(t.projectId),
    check("milestones_status_check", sql`${t.status} in ('open', 'done')`),
  ],
);

export const tasks = pgTable(
  "tasks",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    parentId: text("parent_id"),
    milestoneId: text("milestone_id").references(() => milestones.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    status: text("status").notNull().default("todo"),
    priority: text("priority").notNull().default("medium"),
    assigneeId: text("assignee_id").references(() => users.id, { onDelete: "set null" }),
    dueDate: date("due_date"),
    // Bumped on every update; clients send it back to detect concurrent edits.
    version: integer("version").notNull().default(1),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("tasks_project_number_unique").on(t.projectId, t.number),
    index("tasks_org_project_status_idx").on(t.orgId, t.projectId, t.status),
    index("tasks_org_assignee_idx").on(t.orgId, t.assigneeId),
    index("tasks_parent_idx").on(t.parentId),
    check("tasks_status_check", sql`${t.status} in ('todo', 'in_progress', 'review', 'done')`),
    check("tasks_priority_check", sql`${t.priority} in ('low', 'medium', 'high')`),
  ],
);

export const comments = pgTable(
  "comments",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    taskId: text("task_id").notNull().references(() => tasks.id, { onDelete: "cascade" }),
    authorId: text("author_id").notNull().references(() => users.id),
    body: text("body").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [index("comments_task_created_idx").on(t.taskId, t.createdAt)],
);

export const activityEvents = pgTable(
  "activity_events",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    projectId: text("project_id").references(() => projects.id, { onDelete: "cascade" }),
    taskId: text("task_id").references(() => tasks.id, { onDelete: "cascade" }),
    actorId: text("actor_id").notNull().references(() => users.id),
    type: text("type").notNull(),
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    requestId: text("request_id"),
    // Transactional outbox: written with the change, set once the worker has handed it to the queues.
    dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index("activity_org_project_created_idx").on(t.orgId, t.projectId, t.createdAt),
    index("activity_task_created_idx").on(t.taskId, t.createdAt),
    index("activity_undispatched_idx").on(t.createdAt, t.id).where(sql`${t.dispatchedAt} is null`),
  ],
);

/**
 * One row per assistant answer: who asked, which prompt and model, how it went.
 * The question and answer text are not stored; a user's correction is.
 */
export const assistantAnswers = pgTable(
  "assistant_answers",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    requestId: text("request_id").notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    promptVersion: text("prompt_version").notNull(),
    status: text("status").notNull(),
    attempts: integer("attempts").notNull().default(1),
    latencyMs: integer("latency_ms").notNull().default(0),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    citedKeys: jsonb("cited_keys").$type<string[]>().notNull().default([]),
    errorKind: text("error_kind"),
    rating: text("rating"),
    correction: text("correction"),
    feedbackAt: timestamp("feedback_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index("assistant_answers_org_created_idx").on(t.orgId, t.createdAt),
    check("assistant_answers_status_check", sql`${t.status} in ('completed', 'failed', 'cancelled')`),
    check("assistant_answers_rating_check", sql`${t.rating} is null or ${t.rating} in ('up', 'down')`),
  ],
);

/**
 * File metadata for task attachments. The bytes live in object storage
 * (Assessment 08); `storage_key` points at them.
 */
export const attachments = pgTable(
  "attachments",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    taskId: text("task_id").notNull().references(() => tasks.id, { onDelete: "cascade" }),
    uploadedBy: text("uploaded_by").notNull().references(() => users.id),
    fileName: text("file_name").notNull(),
    contentType: text("content_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    storageKey: text("storage_key").notNull().unique(),
    sha256: text("sha256").notNull(),
    // pending: upload URL handed out; ready: bytes checked against size and sha256; rejected: they didn't match.
    status: text("status").notNull().default("pending"),
    readyAt: timestamp("ready_at", { withTimezone: true }),
    // When the stored object was removed (deleted or rejected attachments, abandoned uploads).
    purgedAt: timestamp("purged_at", { withTimezone: true }),
    createdAt: createdAt(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    index("attachments_task_idx").on(t.taskId).where(sql`${t.deletedAt} is null`),
    index("attachments_cleanup_idx").on(t.createdAt).where(sql`${t.purgedAt} is null and (${t.status} <> 'ready' or ${t.deletedAt} is not null)`),
    check("attachments_status_check", sql`${t.status} in ('pending', 'ready', 'rejected')`),
    check("attachments_size_check", sql`${t.sizeBytes} > 0 and ${t.sizeBytes} <= 26214400`),
    check("attachments_sha256_check", sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
    check("attachments_file_name_check", sql`char_length(${t.fileName}) between 1 and 255`),
  ],
);

/**
 * Append-only record of security-relevant changes (who did what, before and
 * after). A trigger rejects updates and deletes. Separate from activity_events,
 * which is the user-facing timeline.
 */
export const auditEvents = pgTable(
  "audit_events",
  {
    id: text("id").primaryKey(),
    // Null for platform-level actions that belong to no organization.
    orgId: text("org_id").references(() => organizations.id, { onDelete: "restrict" }),
    actorId: text("actor_id").references(() => users.id, { onDelete: "set null" }),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    before: jsonb("before").$type<Record<string, unknown> | null>(),
    after: jsonb("after").$type<Record<string, unknown> | null>(),
    requestId: text("request_id"),
    createdAt: createdAt(),
  },
  (t) => [
    index("audit_org_created_idx").on(t.orgId, t.createdAt),
    index("audit_entity_idx").on(t.entityType, t.entityId),
  ],
);

export const EMBEDDING_DIMENSIONS = 1536;

/**
 * Searchable pieces of project content for the assistant. Each chunk keeps the
 * tenant, the project, which roles may see it, where it came from, and which
 * embedding model and version produced its vector.
 */
export const documentChunks = pgTable(
  "document_chunks",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    sourceType: text("source_type").notNull(),
    sourceId: text("source_id").notNull(),
    // Human-readable reference shown with an answer, e.g. "WS-131" or "WS-131 comment".
    sourceRef: text("source_ref").notNull(),
    chunkIndex: integer("chunk_index").notNull(),
    content: text("content").notNull(),
    contentHash: text("content_hash").notNull(),
    embedding: vector("embedding", { dimensions: EMBEDDING_DIMENSIONS }).notNull(),
    embeddingModel: text("embedding_model").notNull(),
    embeddingVersion: integer("embedding_version").notNull(),
    allowedRoles: text("allowed_roles").array().notNull().default(sql`'{org_owner,project_manager,member}'::text[]`),
    retainUntil: timestamp("retain_until", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("chunks_source_unique").on(t.sourceType, t.sourceId, t.chunkIndex, t.embeddingVersion),
    index("chunks_org_project_idx").on(t.orgId, t.projectId).where(sql`${t.revokedAt} is null`),
    index("chunks_embedding_hnsw").using("hnsw", t.embedding.op("vector_cosine_ops")),
    check("chunks_source_type_check", sql`${t.sourceType} in ('project', 'task', 'comment', 'attachment')`),
    check("chunks_roles_check", sql`${t.allowedRoles} <@ array['org_owner', 'project_manager', 'member']::text[] and cardinality(${t.allowedRoles}) > 0`),
  ],
);

/** One sign-in on one device. Revoking it ends every token issued for it. */
export const authSessions = pgTable(
  "auth_sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    orgId: text("org_id").references(() => organizations.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull().defaultNow(),
    // Absolute limit: after this the person signs in again, however active.
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedReason: text("revoked_reason"),
    userAgent: text("user_agent"),
    ip: text("ip"),
  },
  (t) => [
    index("auth_sessions_user_idx").on(t.userId).where(sql`${t.revokedAt} is null`),
    check("auth_sessions_reason_check", sql`${t.revokedReason} is null or ${t.revokedReason} in ('logout', 'logout_all', 'refresh_reuse', 'membership_ended', 'admin')`),
  ],
);

/**
 * Refresh tokens, stored only as hashes. Each use replaces the token with a new
 * one; presenting a used token again (after a short grace period) means it
 * leaked, and the whole session is revoked.
 */
export const refreshTokens = pgTable(
  "refresh_tokens",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id").notNull().references(() => authSessions.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    replacedBy: text("replaced_by"),
  },
  (t) => [index("refresh_tokens_session_idx").on(t.sessionId)],
);

/**
 * What the assistant proposed and what happened to it. Every tool call the
 * model makes is recorded here, including blocked ones; only the person who
 * asked can confirm or dismiss a proposal.
 */
export const assistantActions = pgTable(
  "assistant_actions",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    projectId: text("project_id").notNull(),
    // Null for proposals made through an external client (MCP) rather than an answer in the app.
    answerId: text("answer_id").references(() => assistantAnswers.id, { onDelete: "cascade" }),
    source: text("source").notNull().default("assistant"),
    // Optional key from the caller: retrying the same call returns the same proposal.
    idempotencyKey: text("idempotency_key"),
    proposedFor: text("proposed_for").notNull().references(() => users.id, { onDelete: "cascade" }),
    tool: text("tool").notNull(),
    // Validated arguments for proposals; for blocked calls, a trimmed copy of what the model sent.
    args: jsonb("args").$type<Record<string, unknown>>().notNull(),
    summary: text("summary").notNull(),
    status: text("status").notNull(),
    blockReason: text("block_reason"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    decidedBy: text("decided_by").references(() => users.id, { onDelete: "set null" }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    result: jsonb("result").$type<Record<string, unknown> | null>(),
    // Compensating action: a confirmed change taken back by the person who confirmed it.
    undoneAt: timestamp("undone_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({ columns: [t.projectId, t.orgId], foreignColumns: [projects.id, projects.orgId], name: "assistant_actions_project_same_org_fk" }).onDelete("cascade"),
    index("assistant_actions_user_idx").on(t.proposedFor, t.createdAt),
    uniqueIndex("assistant_actions_idempotency_unique").on(t.orgId, t.proposedFor, t.idempotencyKey).where(sql`${t.idempotencyKey} is not null`),
    check("assistant_actions_status_check", sql`${t.status} in ('proposed', 'confirmed', 'rejected', 'blocked', 'undone')`),
    check("assistant_actions_decision_check", sql`(${t.status} in ('confirmed', 'rejected', 'undone')) = (${t.decidedAt} is not null)`),
    check("assistant_actions_undo_check", sql`(${t.status} = 'undone') = (${t.undoneAt} is not null)`),
    check("assistant_actions_source_check", sql`${t.source} in ('assistant', 'mcp')`),
  ],
);

/**
 * In-app notifications. `dedupe_key` is unique, so a job that runs twice (retry,
 * worker restart, duplicate delivery) can never notify someone twice.
 */
export const notifications = pgTable(
  "notifications",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    projectId: text("project_id"),
    taskId: text("task_id"),
    eventId: text("event_id"),
    dedupeKey: text("dedupe_key").notNull(),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("notifications_dedupe_unique").on(t.dedupeKey),
    index("notifications_user_unread_idx").on(t.userId, t.createdAt).where(sql`${t.readAt} is null`),
    index("notifications_user_created_idx").on(t.userId, t.createdAt),
    foreignKey({ columns: [t.orgId, t.userId], foreignColumns: [memberships.orgId, memberships.userId], name: "notifications_member_fk" }).onDelete("cascade"),
  ],
);

/** Jobs that failed every attempt. Kept for inspection and a controlled retry. */
export const deadLetterJobs = pgTable(
  "dead_letter_jobs",
  {
    id: text("id").primaryKey(),
    queue: text("queue").notNull(),
    jobName: text("job_name").notNull(),
    jobId: text("job_id").notNull(),
    orgId: text("org_id").references(() => organizations.id, { onDelete: "cascade" }),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    error: text("error").notNull(),
    attempts: integer("attempts").notNull(),
    status: text("status").notNull().default("dead"),
    failedAt: timestamp("failed_at", { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedBy: text("resolved_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    uniqueIndex("dead_letter_job_unique").on(t.queue, t.jobId),
    index("dead_letter_org_status_idx").on(t.orgId, t.status, t.failedAt),
    check("dead_letter_status_check", sql`${t.status} in ('dead', 'retried', 'discarded')`),
  ],
);

/** One health reading per project per day, taken by a scheduled job (trend lines, alerts). */
export const projectHealthSnapshots = pgTable(
  "project_health_snapshots",
  {
    orgId: text("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    projectId: text("project_id").notNull(),
    day: date("day").notNull(),
    score: integer("score").notNull(),
    status: text("status").notNull(),
    openTasks: integer("open_tasks").notNull(),
    overdueTasks: integer("overdue_tasks").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.day] }),
    foreignKey({ columns: [t.projectId, t.orgId], foreignColumns: [projects.id, projects.orgId], name: "health_snapshots_project_same_org_fk" }).onDelete("cascade"),
    check("health_snapshots_score_check", sql`${t.score} between 0 and 100`),
  ],
);

/**
 * A run of a bounded agent workflow (Assessment 07). `status` is the node the
 * run is in; `state` is its typed, checkpointed working memory. `version` guards
 * against two workers advancing the same run.
 */
export const agentRuns = pgTable(
  "agent_runs",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    projectId: text("project_id").notNull(),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    status: text("status").notNull(),
    goal: text("goal").notNull().default(""),
    state: jsonb("state").$type<Record<string, unknown>>().notNull().default({}),
    iterations: integer("iterations").notNull().default(0),
    error: text("error"),
    approvedBy: text("approved_by").references(() => users.id, { onDelete: "set null" }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    version: integer("version").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    foreignKey({ columns: [t.projectId, t.orgId], foreignColumns: [projects.id, projects.orgId], name: "agent_runs_project_same_org_fk" }).onDelete("cascade"),
    index("agent_runs_project_idx").on(t.orgId, t.projectId, t.createdAt),
    check(
      "agent_runs_status_check",
      sql`${t.status} in ('queued', 'gathering', 'planning', 'awaiting_approval', 'executing', 'completed', 'escalated', 'failed', 'cancelled', 'expired')`,
    ),
  ],
);

/** Each step an agent run took. `idempotency_key` makes re-running a step after a crash a no-op. */
export const agentSteps = pgTable(
  "agent_steps",
  {
    id: text("id").primaryKey(),
    runId: text("run_id").notNull().references(() => agentRuns.id, { onDelete: "cascade" }),
    orgId: text("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    node: text("node").notNull(),
    tool: text("tool"),
    status: text("status").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    input: jsonb("input").$type<Record<string, unknown>>().notNull().default({}),
    output: jsonb("output").$type<Record<string, unknown> | null>(),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("agent_steps_idempotency_unique").on(t.idempotencyKey),
    index("agent_steps_run_idx").on(t.runId, t.seq),
    check("agent_steps_status_check", sql`${t.status} in ('running', 'done', 'skipped', 'failed')`),
  ],
);

/**
 * Outgoing email (Assessment 08). One row per message we mean to send; the
 * unique `dedupe_key` means a retried job or a re-processed event can never
 * queue the same email twice, and the row id doubles as the provider's
 * idempotency key, so a retry after a lost response is not sent twice either.
 */
export const emailDeliveries = pgTable(
  "email_deliveries",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    // Null for people who aren't users yet (invitations).
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    toAddress: text("to_address").notNull(),
    subject: text("subject").notNull(),
    textBody: text("text_body").notNull(),
    htmlBody: text("html_body").notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    status: text("status").notNull().default("queued"),
    provider: text("provider"),
    providerMessageId: text("provider_message_id"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    // Last delivery report from the provider's webhook.
    reportedAt: timestamp("reported_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("email_deliveries_dedupe_unique").on(t.dedupeKey),
    uniqueIndex("email_deliveries_provider_msg_unique").on(t.provider, t.providerMessageId).where(sql`${t.providerMessageId} is not null`),
    index("email_deliveries_org_created_idx").on(t.orgId, t.createdAt),
    check("email_deliveries_status_check", sql`${t.status} in ('queued', 'sent', 'delivered', 'bounced', 'complained', 'failed', 'suppressed', 'skipped')`),
  ],
);

/** Addresses we stop emailing after a hard bounce or a spam complaint. */
export const emailSuppressions = pgTable(
  "email_suppressions",
  {
    email: text("email").primaryKey(),
    reason: text("reason").notNull(),
    createdAt: createdAt(),
  },
  (t) => [check("email_suppressions_reason_check", sql`${t.reason} in ('bounced', 'complained')`), check("email_suppressions_lower_check", sql`${t.email} = lower(${t.email})`)],
);

/**
 * Every webhook delivery we accepted, keyed by the sender's event id. Inserted
 * in the same transaction as its effect: a redelivered event hits the primary
 * key and is acknowledged without being applied again.
 */
export const webhookEvents = pgTable(
  "webhook_events",
  {
    provider: text("provider").notNull(),
    eventId: text("event_id").notNull(),
    type: text("type").notNull(),
    // What we did with it: applied, or ignored (an event type or message we don't track).
    outcome: text("outcome").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.provider, t.eventId] }), check("webhook_events_outcome_check", sql`${t.outcome} in ('applied', 'ignored')`)],
);

/**
 * Personal calendar subscription (ICS). The URL is the credential, so only its
 * hash is stored; rotating or revoking it ends the old link at once.
 */
export const calendarFeeds = pgTable(
  "calendar_feeds",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id").notNull(),
    userId: text("user_id").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    createdAt: createdAt(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    foreignKey({ columns: [t.orgId, t.userId], foreignColumns: [memberships.orgId, memberships.userId], name: "calendar_feeds_member_fk" }).onDelete("cascade"),
    uniqueIndex("calendar_feeds_active_unique").on(t.orgId, t.userId).where(sql`${t.revokedAt} is null`),
  ],
);

/**
 * Personal access tokens for external AI clients (the MCP server). Scoped:
 * a token can do at most what its scopes allow AND what the person's current
 * role allows. Stored hashed; shown once.
 */
export const apiTokens = pgTable(
  "api_tokens",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id").notNull(),
    userId: text("user_id").notNull(),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    scopes: text("scopes").array().notNull(),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    foreignKey({ columns: [t.orgId, t.userId], foreignColumns: [memberships.orgId, memberships.userId], name: "api_tokens_member_fk" }).onDelete("cascade"),
    index("api_tokens_user_idx").on(t.orgId, t.userId),
    check("api_tokens_name_check", sql`char_length(${t.name}) between 1 and 60`),
    check("api_tokens_scopes_check", sql`${t.scopes} <@ array['tasks:read', 'knowledge:read', 'calendar:read', 'tasks:propose', 'comments:propose']::text[] and cardinality(${t.scopes}) > 0`),
  ],
);

/** One row per tool call (assistant or MCP): outcome and latency, for monitoring. Arguments are not stored. */
export const toolInvocations = pgTable(
  "tool_invocations",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
    tool: text("tool").notNull(),
    kind: text("kind").notNull(),
    channel: text("channel").notNull(),
    outcome: text("outcome").notNull(),
    errorCode: text("error_code"),
    durationMs: integer("duration_ms").notNull(),
    requestId: text("request_id"),
    createdAt: createdAt(),
  },
  (t) => [
    index("tool_invocations_org_created_idx").on(t.orgId, t.createdAt),
    check("tool_invocations_kind_check", sql`${t.kind} in ('read', 'write')`),
    check("tool_invocations_channel_check", sql`${t.channel} in ('assistant', 'mcp')`),
    check("tool_invocations_outcome_check", sql`${t.outcome} in ('ok', 'error')`),
  ],
);

/**
 * Workflow rules: "when <trigger> happens in this project and <conditions> hold,
 * do <action>". Rules run in the background worker after the change is
 * committed, as the person who created the rule, through the normal services.
 * `conditions` and `action` are validated by zod (modules/workflows/schemas.ts)
 * before they are stored; the checks here only guard the trigger and size.
 */
export const workflowRules = pgTable(
  "workflow_rules",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    projectId: text("project_id").notNull(),
    name: text("name").notNull(),
    trigger: text("trigger").notNull(),
    conditions: jsonb("conditions").$type<Record<string, unknown>>().notNull().default({}),
    action: jsonb("action").$type<Record<string, unknown>>().notNull(),
    enabled: boolean("enabled").notNull().default(true),
    // Bumped on every edit; clients send it back so two people can't overwrite each other.
    version: integer("version").notNull().default(1),
    createdBy: text("created_by").notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    foreignKey({ columns: [t.projectId, t.orgId], foreignColumns: [projects.id, projects.orgId], name: "workflow_rules_project_same_org_fk" }).onDelete("cascade"),
    index("workflow_rules_project_idx").on(t.orgId, t.projectId, t.trigger).where(sql`${t.enabled}`),
    check("workflow_rules_trigger_check", sql`${t.trigger} in ('task.created', 'task.status_changed', 'task.assigned', 'comment.added')`),
    check("workflow_rules_name_check", sql`char_length(${t.name}) between 2 and 80`),
  ],
);

/**
 * One row per rule per event it handled. The unique key makes a retried job a
 * no-op for rules that already ran, so a rule never acts twice on one event.
 */
export const workflowRuleRuns = pgTable(
  "workflow_rule_runs",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    ruleId: text("rule_id").notNull().references(() => workflowRules.id, { onDelete: "cascade" }),
    eventId: text("event_id").notNull(),
    outcome: text("outcome").notNull(),
    detail: text("detail").notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("workflow_rule_runs_rule_event_unique").on(t.ruleId, t.eventId),
    index("workflow_rule_runs_rule_created_idx").on(t.ruleId, t.createdAt),
    check("workflow_rule_runs_outcome_check", sql`${t.outcome} in ('applied', 'skipped', 'failed')`),
  ],
);
