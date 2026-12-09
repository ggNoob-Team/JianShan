import type {
  DreamDirectionActivity,
  DreamDirectionNode,
} from "@getpaseo/protocol/dream-evolution";

export type DreamDirectionVerdict = "approved" | "rejected" | "blocked" | "neutral";
export type DreamDirectionCategory = "fork" | "human" | "agent" | "system" | "other";
export type DreamDirectionStatus =
  | "active"
  | "supported"
  | "challenged"
  | "superseded"
  | "verified"
  | "rejected";

const DIRECTION_STATUSES = new Set<DreamDirectionStatus>([
  "active",
  "supported",
  "challenged",
  "superseded",
  "verified",
  "rejected",
]);

export function normalizeDirectionStatus(status: string): DreamDirectionStatus | null {
  const normalized = status.trim().toLowerCase() as DreamDirectionStatus;
  return DIRECTION_STATUSES.has(normalized) ? normalized : null;
}

export function directionStatusLabelKey(status: string): string | null {
  const normalized = normalizeDirectionStatus(status);
  return normalized ? `dreamEvolution.status.${normalized}` : null;
}

export function resolveProgressVerdict(event: DreamDirectionActivity): DreamDirectionVerdict {
  const decision = event.decision.trim().toLowerCase();
  const progress = event.progress.trim().toLowerCase();
  if (decision.includes("reject") || decision === "stop_subdirection" || progress === "regressed") {
    return "rejected";
  }
  if (decision === "request_human") return "blocked";
  if (
    progress === "improved" ||
    ["approved", "continue", "deliver", "merge_approved"].includes(decision)
  ) {
    return "approved";
  }
  return "neutral";
}

export function resolveDirectionCategory(node: DreamDirectionNode): DreamDirectionCategory {
  if (node.fork_origin_progress_id || node.title.includes("人工分叉")) return "fork";
  if (node.direction_source === "human") return "human";
  if (node.direction_source === "agent") return "agent";
  if (node.direction_source === "system") return "system";
  return "other";
}
