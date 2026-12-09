import { z } from "zod";

/**
 * Read-only data returned by myAgents' `dream_evolution` MCP tool. Strings stay
 * open enums so newer myAgents decision and phase names remain displayable.
 */
export const DreamEvolutionTaskSchema = z.object({
  id: z.string(),
  title: z.string(),
  goal: z.string(),
  direction: z.string(),
  status: z.string(),
  current_round: z.number().int().nonnegative(),
  updated_at: z.string(),
});
export type DreamEvolutionTask = z.infer<typeof DreamEvolutionTaskSchema>;

export const DreamEvolutionEventSchema = z.object({
  record_id: z.string(),
  phase: z.string(),
  source: z.string(),
  summary: z.string(),
  decision: z.string(),
  evidence: z.array(z.string()),
  next_action: z.string(),
  blocked_reason: z.string(),
  occurred_at: z.string(),
  forkable: z.boolean().optional(),
  fork_error: z.string().optional(),
});
export type DreamEvolutionEvent = z.infer<typeof DreamEvolutionEventSchema>;

export const DreamEvolutionNodeSchema = z.object({
  node_id: z.string(),
  parent_node_id: z.string(),
  branch_id: z.string(),
  round: z.number().int().nonnegative(),
  phase: z.string(),
  source: z.string(),
  summary: z.string(),
  direction: z.string(),
  goal_gap: z.string(),
  direction_aligned: z.boolean().nullable(),
  progress: z.string(),
  decision: z.string(),
  evidence: z.array(z.string()),
  next_action: z.string(),
  blocked_reason: z.string(),
  from_status: z.string(),
  to_status: z.string(),
  run_id: z.string(),
  occurred_at: z.string(),
  events: z.array(DreamEvolutionEventSchema),
  forkable: z.boolean().optional(),
  fork_anchor_status: z.string().optional(),
  fork_error: z.string().optional(),
  is_context: z.boolean().optional(),
});
export type DreamEvolutionNode = z.infer<typeof DreamEvolutionNodeSchema>;

export const DreamEvolutionEdgeSchema = z.object({
  from_node_id: z.string(),
  to_node_id: z.string(),
  kind: z.string(),
  label: z.string(),
});
export type DreamEvolutionEdge = z.infer<typeof DreamEvolutionEdgeSchema>;

export const DreamEvolutionPaginationSchema = z.object({
  page: z.number().int().nonnegative(),
  page_size: z.number().int().positive(),
  total_nodes: z.number().int().nonnegative(),
  total_pages: z.number().int().nonnegative(),
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  has_older: z.boolean(),
  has_newer: z.boolean(),
});
export type DreamEvolutionPagination = z.infer<typeof DreamEvolutionPaginationSchema>;

export const DreamEvolutionSnapshotSchema = z.object({
  task: DreamEvolutionTaskSchema,
  nodes: z.array(DreamEvolutionNodeSchema),
  context_nodes: z.array(DreamEvolutionNodeSchema),
  edges: z.array(DreamEvolutionEdgeSchema),
  pagination: DreamEvolutionPaginationSchema,
  generated_at: z.string(),
  history_note: z.string().optional(),
  history_policy: z.string().optional(),
});
export type DreamEvolutionSnapshot = z.infer<typeof DreamEvolutionSnapshotSchema>;

export const DreamDirectionTaskSchema = z.object({
  id: z.string(),
  title: z.string(),
  goal: z.string(),
  direction: z.string(),
  status: z.string(),
  current_round: z.number().int().nonnegative(),
  updated_at: z.string().optional(),
});
export type DreamDirectionTask = z.infer<typeof DreamDirectionTaskSchema>;

export const DreamDirectionActivitySchema = z.object({
  record_id: z.string(),
  round_id: z.string(),
  round: z.number().int().nonnegative(),
  phase: z.string(),
  source: z.string(),
  summary: z.string(),
  direction: z.string(),
  goal_gap: z.string(),
  progress: z.string(),
  decision: z.string(),
  evidence: z.array(z.string()),
  next_action: z.string(),
  blocked_reason: z.string(),
  run_id: z.string(),
  occurred_at: z.string(),
  direction_node_id: z.string().optional(),
  forkable: z.boolean().optional(),
  fork_error: z.string().optional(),
});
export type DreamDirectionActivity = z.infer<typeof DreamDirectionActivitySchema>;

export const DreamDirectionNodeSchema = z.object({
  node_id: z.string(),
  parent_node_id: z.string(),
  branch_id: z.string(),
  semantic_type: z.string(),
  type_label: z.string(),
  title: z.string(),
  statement: z.string(),
  rationale: z.string(),
  status: z.string(),
  confidence: z.number(),
  session_refs: z.array(z.string()),
  source_record_ids: z.array(z.string()),
  evidence: z.array(z.string()),
  next_action: z.string(),
  source: z.string(),
  node_unit: z.string(),
  direction: z.string(),
  direction_source: z.string(),
  first_round: z.number().int().nonnegative().nullable(),
  last_round: z.number().int().nonnegative().nullable(),
  round_count: z.number().int().nonnegative(),
  run_count: z.number().int().nonnegative(),
  evidence_count: z.number().int().nonnegative(),
  last_decision: z.string(),
  progress_nodes: z.array(DreamDirectionActivitySchema),
  events: z.array(DreamDirectionActivitySchema),
  revision: z.number().int().nonnegative(),
  created_at: z.string(),
  updated_at: z.string(),
  is_context: z.boolean().optional(),
  forkable: z.boolean().optional(),
  fork_node_id: z.string().optional(),
  fork_progress_id: z.string().optional(),
  fork_origin_node_id: z.string().optional(),
  fork_origin_progress_id: z.string().optional(),
  fork_error: z.string().optional(),
});
export type DreamDirectionNode = z.infer<typeof DreamDirectionNodeSchema>;

export const DreamDirectionEdgeSchema = z.object({
  from_node_id: z.string(),
  to_node_id: z.string(),
  relation: z.string(),
});
export type DreamDirectionEdge = z.infer<typeof DreamDirectionEdgeSchema>;

export const DreamDirectionSummarySchema = z.object({
  node_count: z.number().int().nonnegative(),
  curated_count: z.number().int().nonnegative(),
  inferred_count: z.number().int().nonnegative(),
  by_type: z.record(z.string(), z.number().int().nonnegative()),
  by_status: z.record(z.string(), z.number().int().nonnegative()),
});
export type DreamDirectionSummary = z.infer<typeof DreamDirectionSummarySchema>;

export const DreamDirectionCuratorSchema = z.object({
  agent_id: z.string(),
  last_error: z.string(),
  last_curated_at: z.string().nullable(),
  direction_mode_started_at: z.string().nullable(),
});
export type DreamDirectionCurator = z.infer<typeof DreamDirectionCuratorSchema>;

export const DreamDirectionSnapshotSchema = z.object({
  mode: z.string(),
  granularity: z.string(),
  task: DreamDirectionTaskSchema,
  nodes: z.array(DreamDirectionNodeSchema),
  context_nodes: z.array(DreamDirectionNodeSchema),
  edges: z.array(DreamDirectionEdgeSchema),
  pagination: DreamEvolutionPaginationSchema,
  summary: DreamDirectionSummarySchema,
  curator: DreamDirectionCuratorSchema,
  history_policy: z.string().optional(),
  history_note: z.string().optional(),
  generated_at: z.string(),
});
export type DreamDirectionSnapshot = z.infer<typeof DreamDirectionSnapshotSchema>;

export const DreamDirectionEvolutionGetRequestSchema = z
  .object({
    type: z.literal("dream.direction.evolution.get.request"),
    requestId: z.string(),
    workspaceId: z.string(),
    agentId: z.string(),
    includeInferred: z.boolean().optional(),
    page: z.number().int().nonnegative().optional(),
    pageSize: z.number().int().min(1).max(200).optional(),
  })
  .strict();
export type DreamDirectionEvolutionGetRequest = z.infer<
  typeof DreamDirectionEvolutionGetRequestSchema
>;

export const DreamDirectionEvolutionGetResponseSchema = z.object({
  type: z.literal("dream.direction.evolution.get.response"),
  payload: z.object({
    requestId: z.string(),
    snapshot: DreamDirectionSnapshotSchema.nullable(),
    error: z.string().nullable(),
  }),
});
export type DreamDirectionEvolutionGetResponse = z.infer<
  typeof DreamDirectionEvolutionGetResponseSchema
>;

export const DreamEvolutionForkSchema = z.object({
  source_node_id: z.string(),
  branch_id: z.string(),
  old_agent_id: z.string(),
  new_agent_id: z.string(),
  agent_id: z.string().optional(),
  agent_reused: z.boolean().optional(),
  status: z.string(),
  workspace_id: z.string().optional(),
  server_id: z.string().optional(),
  deep_link: z.string().optional(),
  source_progress_id: z.string().optional(),
  source_semantic_node_id: z.string().optional(),
});
export type DreamEvolutionFork = z.infer<typeof DreamEvolutionForkSchema>;

export const DreamEvolutionGetRequestSchema = z
  .object({
    type: z.literal("dream.evolution.get.request"),
    requestId: z.string(),
    workspaceId: z.string(),
    agentId: z.string(),
    includeHeartbeats: z.boolean().optional(),
    page: z.number().int().nonnegative().optional(),
    pageSize: z.number().int().min(1).max(200).optional(),
  })
  .strict();
export type DreamEvolutionGetRequest = z.infer<typeof DreamEvolutionGetRequestSchema>;

export const DreamEvolutionGetResponseSchema = z.object({
  type: z.literal("dream.evolution.get.response"),
  payload: z.object({
    requestId: z.string(),
    snapshot: DreamEvolutionSnapshotSchema.nullable(),
    error: z.string().nullable(),
  }),
});
export type DreamEvolutionGetResponse = z.infer<typeof DreamEvolutionGetResponseSchema>;

export const DreamEvolutionForkRequestSchema = z
  .object({
    type: z.literal("dream.evolution.fork.request"),
    requestId: z.string(),
    workspaceId: z.string(),
    agentId: z.string(),
    direction: z.string().min(1).optional(),
    directionNodeId: z.string().min(1).optional(),
    progressId: z.string().min(1).optional(),
    nodeId: z.string().min(1).optional(),
  })
  .strict()
  .superRefine((message, context) => {
    const targets = [message.directionNodeId, message.progressId, message.nodeId].filter(Boolean);
    if (targets.length === 0) {
      context.addIssue({
        code: "custom",
        message: "directionNodeId、progressId 或 nodeId 必须指定一个",
        path: ["directionNodeId"],
      });
    }
    if (targets.length > 1) {
      context.addIssue({
        code: "custom",
        message: "directionNodeId、progressId 与 nodeId 只能指定一个",
        path: ["directionNodeId"],
      });
    }
    if ((message.directionNodeId || message.progressId) && !message.direction) {
      context.addIssue({
        code: "custom",
        message: "directionNodeId 或 progressId 必须同时提供 direction",
        path: ["direction"],
      });
    }
  });
export type DreamEvolutionForkRequest = z.infer<typeof DreamEvolutionForkRequestSchema>;

export const DreamEvolutionForkResponseSchema = z.object({
  type: z.literal("dream.evolution.fork.response"),
  payload: z.object({
    requestId: z.string(),
    fork: DreamEvolutionForkSchema.nullable(),
    error: z.string().nullable(),
  }),
});
export type DreamEvolutionForkResponse = z.infer<typeof DreamEvolutionForkResponseSchema>;
