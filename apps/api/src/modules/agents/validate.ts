/**
 * Every proposed action is checked before anyone sees it: known tool, known
 * overdue task, real member, sensible date, bounded text, no duplicates. The
 * model can suggest; only what passes here can ever be approved.
 */
import { z } from "zod";
import type { Facts, ProposedAction } from "./types.js";

const taskKey = z.string().regex(/^[A-Z][A-Z0-9]{0,9}-\d{1,6}$/);
const reason = z.string().trim().min(3).max(300);
const raw = z.discriminatedUnion("type", [
  z.object({ type: z.literal("reassign"), taskKey, toUserId: z.string().min(1).max(64), reason }).strict(),
  z.object({ type: z.literal("set_due_date"), taskKey, dueDate: z.iso.date(), reason }).strict(),
  z.object({ type: z.literal("comment"), taskKey, body: z.string().trim().min(3).max(500), reason }).strict(),
]);

export function validatePlan(actions: unknown[], facts: Facts, maxActions: number) {
  const valid: ProposedAction[] = [];
  const rejected: { index: number; reason: string }[] = [];
  const seen = new Set<string>();
  const minDate = new Date(Date.parse(facts.today) + 86_400_000).toISOString().slice(0, 10);
  const maxDate = new Date(Date.parse(facts.today) + 90 * 86_400_000).toISOString().slice(0, 10);

  actions.forEach((input, index) => {
    const reject = (why: string) => rejected.push({ index, reason: why });
    if (valid.length >= maxActions) return reject(`more than ${maxActions} actions`);
    const parsed = raw.safeParse(input);
    if (!parsed.success) return reject(`not a valid action: ${parsed.error.issues[0]?.path.join(".") || "shape"} ${parsed.error.issues[0]?.message ?? ""}`.trim());
    const a = parsed.data;
    const task = facts.overdue.find((t) => t.key === a.taskKey);
    if (!task) return reject(`${a.taskKey} is not one of the overdue tasks`);
    const dupe = `${a.type}:${a.taskKey}`;
    if (seen.has(dupe)) return reject(`a second ${a.type} for ${a.taskKey}`);
    const base = { id: `a${valid.length + 1}`, taskId: task.id, taskKey: task.key, title: task.title, version: task.version, reason: a.reason };
    if (a.type === "reassign") {
      const member = facts.members.find((m) => m.id === a.toUserId);
      if (!member) return reject(`${a.toUserId} is not a member of this organization`);
      if (member.id === task.assigneeId) return reject(`${a.taskKey} is already assigned to ${member.name}`);
      valid.push({ ...base, type: "reassign", toUserId: member.id, toName: member.name });
    } else if (a.type === "set_due_date") {
      if (a.dueDate < minDate || a.dueDate > maxDate) return reject(`due date ${a.dueDate} must be between ${minDate} and ${maxDate}`);
      valid.push({ ...base, type: "set_due_date", dueDate: a.dueDate });
    } else {
      if (/https?:\/\/|<script|@[\w.-]+\.\w{2,}/i.test(a.body)) return reject("comments may not contain links, markup or email addresses");
      valid.push({ ...base, type: "comment", body: a.body });
    }
    seen.add(dupe);
  });
  return { valid, rejected };
}
