/** A task the assistant was given as context, as sent in the stream's meta event. */
export type AssistantSource = {
  key: string;
  title: string;
  status: "todo" | "in_progress" | "review" | "done";
  priority: "low" | "medium" | "high";
  assignee: string | null;
  dueDate: string | null;
  overdue: boolean;
};

/** A passage search added to the context: a task description, comment or the project brief. */
export type AssistantNote = { ref: string; sourceType: "project" | "task" | "comment"; score: number };
