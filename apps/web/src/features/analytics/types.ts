/** Shapes returned by the analytics routes (computed in services/analytics). */
export type HealthStatus = "healthy" | "at_risk" | "critical";

export type HealthReason = { code: string; message: string; impact: number; taskKeys: string[] };

export type ProjectHealth = {
  asOf: string;
  score: number;
  status: HealthStatus;
  reasons: HealthReason[];
  counts: { total: number; open: number; done: number; overdue: number; dueSoon: number; unassigned: number };
  completionRate: number | null;
  throughput: { week: string; completed: number }[];
  cycleTime: { count: number; medianDays: number | null; p90Days: number | null };
  forecast: { completedPerWeek: number; finishDate: string | null; projectDueDate: string | null };
};

export type BriefingItem = { evidence: string[] };
export type Briefing = {
  summary: string;
  risks: (BriefingItem & { title: string; detail: string; severity: "high" | "medium" | "low" })[];
  suggestions: (BriefingItem & { text: string })[];
  generated: boolean;
  notice: string;
  model: string | null;
  mode: "model" | "fallback_model" | "rules";
  degradedReason: string | null;
  confidence: { level: "high" | "medium" | "low"; score: number; why: string };
  evidence: { ref: string; sourceType: string; score: number }[];
  latencyMs: number;
};

export type HealthResult = { state: "ok"; health: ProjectHealth } | { state: "unavailable"; message: string };
