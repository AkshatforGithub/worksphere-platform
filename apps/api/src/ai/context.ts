/** Builds what the model reads about one project, and the source list the UI shows. */
export type SourceTask = {
  key: string;
  title: string;
  status: "todo" | "in_progress" | "review" | "done";
  priority: "low" | "medium" | "high";
  assignee: string | null;
  dueDate: string | null;
  overdue: boolean;
};

/** A passage found by search: a task description, a comment or the project brief. */
export type ContextNote = { ref: string; sourceType: "project" | "task" | "comment"; text: string; score: number };

export type ProjectContext = {
  projectName: string;
  today: string;
  sources: SourceTask[];
  notes: ContextNote[];
  text: string;
};

const NOTE_MAX = 800;

type ProjectInput = { name: string; key: string; status: string; description: string; dueDate: string | null; milestone: { name: string; progress: number } | null };
type TaskInput = { key: string; title: string; status: string; priority: string; assigneeName: string | null; dueDate: string | null };

export function buildProjectContext(project: ProjectInput, tasks: TaskInput[], today: string, notes: ContextNote[] = []): ProjectContext {
  const sources = tasks
    .map((t) => ({
      key: t.key,
      title: t.title,
      status: t.status as SourceTask["status"],
      priority: t.priority as SourceTask["priority"],
      assignee: t.assigneeName,
      dueDate: t.dueDate,
      overdue: t.status !== "done" && t.dueDate !== null && t.dueDate < today,
    }))
    .sort((a, b) => a.key.localeCompare(b.key, "en", { numeric: true }));
  const lines = [
    `Project: ${project.name} (key ${project.key}), status ${project.status}`,
    `Description: ${project.description || "none"}`,
    `Due: ${project.dueDate ?? "no due date"}`,
    project.milestone ? `Milestone: ${project.milestone.name}, ${project.milestone.progress}% complete` : "Milestone: none",
    `Today: ${today}`,
    `Tasks (${sources.length}):`,
    ...sources.map(
      (s) =>
        `- [${s.key}] ${s.title} | status ${s.status} | priority ${s.priority} | assignee ${s.assignee ?? "unassigned"} | due ${s.dueDate ?? "none"}${s.overdue ? " | OVERDUE" : ""}`,
    ),
  ];
  if (notes.length) {
    lines.push(
      `Notes found for this question (${notes.length}, most relevant first):`,
      ...notes.map((n) => `- [${n.ref}] (${n.sourceType}) ${n.text.replace(/\s+/g, " ").slice(0, NOTE_MAX)}`),
    );
  }
  return { projectName: project.name, today, sources, notes, text: lines.join("\n") };
}

/** Task keys cited as [KEY-123] in an answer, split into known and unknown keys. */
export function extractCitations(answer: string, sources: SourceTask[]) {
  const known = new Set(sources.map((s) => s.key));
  const cited = [...new Set([...answer.matchAll(/\[([A-Z][A-Z0-9]{0,5}-\d+)\]/g)].map((m) => m[1]))];
  return { citations: cited.filter((k) => known.has(k)), unknownKeys: cited.filter((k) => !known.has(k)) };
}
