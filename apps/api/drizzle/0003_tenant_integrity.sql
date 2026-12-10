-- Tenant integrity enforced by the database, not only by the API.
-- A child row must belong to the same organization (or project) as the row it
-- points at, so a bug in a query can't attach one tenant's data to another's.

-- Parents expose (id, org_id) / (id, project_id) as keys children can reference.
ALTER TABLE projects ADD CONSTRAINT projects_id_org_unique UNIQUE (id, org_id);
ALTER TABLE milestones ADD CONSTRAINT milestones_id_project_unique UNIQUE (id, project_id);
ALTER TABLE tasks ADD CONSTRAINT tasks_id_org_unique UNIQUE (id, org_id);
ALTER TABLE tasks ADD CONSTRAINT tasks_id_project_unique UNIQUE (id, project_id);
ALTER TABLE teams ADD CONSTRAINT teams_id_org_unique UNIQUE (id, org_id);

ALTER TABLE milestones ADD CONSTRAINT milestones_project_same_org_fk
  FOREIGN KEY (project_id, org_id) REFERENCES projects (id, org_id) ON DELETE CASCADE;
ALTER TABLE tasks ADD CONSTRAINT tasks_project_same_org_fk
  FOREIGN KEY (project_id, org_id) REFERENCES projects (id, org_id) ON DELETE CASCADE;
-- A task's milestone and parent must be in the same project.
ALTER TABLE tasks ADD CONSTRAINT tasks_milestone_same_project_fk
  FOREIGN KEY (milestone_id, project_id) REFERENCES milestones (id, project_id) ON DELETE SET NULL (milestone_id);
ALTER TABLE tasks ADD CONSTRAINT tasks_parent_same_project_fk
  FOREIGN KEY (parent_id, project_id) REFERENCES tasks (id, project_id) ON DELETE CASCADE;
-- Only members of the organization can be assigned; leaving the organization unassigns.
ALTER TABLE tasks ADD CONSTRAINT tasks_assignee_is_member_fk
  FOREIGN KEY (org_id, assignee_id) REFERENCES memberships (org_id, user_id) ON DELETE SET NULL (assignee_id);
ALTER TABLE comments ADD CONSTRAINT comments_task_same_org_fk
  FOREIGN KEY (task_id, org_id) REFERENCES tasks (id, org_id) ON DELETE CASCADE;
ALTER TABLE attachments ADD CONSTRAINT attachments_task_same_org_fk
  FOREIGN KEY (task_id, org_id) REFERENCES tasks (id, org_id) ON DELETE CASCADE;
ALTER TABLE team_members ADD CONSTRAINT team_members_team_same_org_fk
  FOREIGN KEY (team_id, org_id) REFERENCES teams (id, org_id) ON DELETE CASCADE;
ALTER TABLE team_members ADD CONSTRAINT team_members_is_member_fk
  FOREIGN KEY (org_id, user_id) REFERENCES memberships (org_id, user_id) ON DELETE CASCADE;
ALTER TABLE assistant_answers ADD CONSTRAINT assistant_answers_project_same_org_fk
  FOREIGN KEY (project_id, org_id) REFERENCES projects (id, org_id) ON DELETE CASCADE;
ALTER TABLE document_chunks ADD CONSTRAINT document_chunks_project_same_org_fk
  FOREIGN KEY (project_id, org_id) REFERENCES projects (id, org_id) ON DELETE CASCADE;

-- Activity history outlives a deleted task: keep the event, drop the link.
ALTER TABLE activity_events DROP CONSTRAINT activity_events_task_id_tasks_id_fk;
ALTER TABLE activity_events ADD CONSTRAINT activity_task_same_org_fk
  FOREIGN KEY (task_id, org_id) REFERENCES tasks (id, org_id) ON DELETE SET NULL (task_id);
ALTER TABLE activity_events ADD CONSTRAINT activity_project_same_org_fk
  FOREIGN KEY (project_id, org_id) REFERENCES projects (id, org_id) ON DELETE CASCADE;

-- Value checks the API also performs, kept here so bad data can't get in another way.
ALTER TABLE organizations ADD CONSTRAINT organizations_name_check CHECK (char_length(name) BETWEEN 2 AND 80);
ALTER TABLE organizations ADD CONSTRAINT organizations_slug_check CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$');
ALTER TABLE users ADD CONSTRAINT users_email_check CHECK (email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$');
ALTER TABLE projects ADD CONSTRAINT projects_name_check CHECK (char_length(name) BETWEEN 2 AND 80);
ALTER TABLE tasks ADD CONSTRAINT tasks_title_check CHECK (char_length(title) BETWEEN 2 AND 200);
ALTER TABLE tasks ADD CONSTRAINT tasks_number_check CHECK (number > 0);
ALTER TABLE tasks ADD CONSTRAINT tasks_version_check CHECK (version > 0);
ALTER TABLE tasks ADD CONSTRAINT tasks_not_own_parent_check CHECK (parent_id IS NULL OR parent_id <> id);
ALTER TABLE comments ADD CONSTRAINT comments_body_check CHECK (char_length(body) BETWEEN 1 AND 5000);
ALTER TABLE invitations ADD CONSTRAINT invitations_expiry_check CHECK (expires_at > created_at);

-- Audit events can be added but never changed or removed.
CREATE FUNCTION audit_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only' USING ERRCODE = 'insufficient_privilege';
END
$$;
CREATE TRIGGER audit_events_no_change BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_events_append_only();

-- Indexes for the queries the API runs most.
CREATE INDEX tasks_open_due_idx ON tasks (org_id, due_date) WHERE status <> 'done';
CREATE INDEX invitations_org_status_idx ON invitations (org_id, status);
CREATE INDEX assistant_answers_project_idx ON assistant_answers (project_id, created_at);
CREATE INDEX comments_org_task_idx ON comments (org_id, task_id) WHERE deleted_at IS NULL;
