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

export const DreamEvolutionForkSchema = z.object({
  source_node_id: z.string(),
  branch_id: z.string(),
  old_agent_id: z.string(),
  new_agent_id: z.string(),
  status: z.string(),
  workspace_id: z.string().optional(),
  server_id: z.string().optional(),
  deep_link: z.string().optional(),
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
    nodeId: z.string(),
  })
  .strict();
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
