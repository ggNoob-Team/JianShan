import type {
  DreamDirectionActivity,
  DreamDirectionNode,
} from "@getpaseo/protocol/dream-evolution";

export type DreamDirectionVerdict = "approved" | "rejected" | "blocked" | "neutral";
export type DreamDirectionCategory = "fork" | "human" | "agent" | "system" | "other";

export function resolveDirectionVerdict(node: DreamDirectionNode): DreamDirectionVerdict {
  const decision = node.last_decision.trim().toLowerCase();
  const status = node.status.trim().toLowerCase();
  if (
    status === "rejected" ||
    status === "contradicted" ||
    decision.includes("reject") ||
    decision === "stop_subdirection" ||
    decision === "terminal"
  ) {
    return "rejected";
  }
  if (
    node.direction_source === "human" &&
    (status === "challenged" || decision === "request_human")
  ) {
    return "rejected";
  }
  if (node.fork_origin_progress_id || node.direction_source === "human") return "approved";
  if (
    status === "verified" ||
    status === "supported" ||
    ["approved", "continue", "deliver", "merge_approved"].includes(decision)
  ) {
    return "approved";
  }
  if (status === "challenged" || decision === "request_human") return "blocked";
  return "neutral";
}

export function resolveDirectionDisplayVerdict(routeActive: boolean): DreamDirectionVerdict {
  return routeActive ? "approved" : "rejected";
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
