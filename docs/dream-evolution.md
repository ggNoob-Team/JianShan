# Dream evolution

The Dream evolution tab is a direction-branch graph of one myAgents Dream task and exposes a
direction-level fork action. Open it from the context menu of an agent tab in a `dream/` workspace.
The tab stays bound to that agent conversation.

## Data path

The app calls `dream.evolution.get.request` with the workspace and agent ids. The daemon first
recovers the task id from the workspace branch. A branch such as
`dream/dream-20261126082740-c11948e4` maps to `DREAM-20261126082740-c11948e4`.

When the branch does not encode a task id, the daemon calls myAgents MCP `dream_list` and matches the
agent id against each task's `run.agent_id` or `judge_agent_id`. It then calls myAgents MCP
`dream_evolution` and returns the validated snapshot.

If the installed MCP is stale, does not expose `dream_evolution`, or points at a different state
directory, the daemon falls back to the myAgents HTTP evolution endpoint. The MCP path remains the
primary source.

The panel never reads myAgents state files directly. myAgents owns the evolution log and the MCP
tool owns its projection.

## Direction branches

The preferred MCP projection is `dream_direction_evolution`. Its nodes are direction branches, not
individual rounds. The graph root sits at the bottom and later directions grow upward. The client
loads all direction pages before rendering; sibling branches use separate columns. Initially every
direction is collapsed and the viewport is fitted to all direction nodes. Expanding a direction lays
the latest two `progress_nodes` in a compact side stack: left-side branches grow left and right-side
branches grow right. When two rounds are visible they form one chain: the direction points to the
penultimate round, and that round points to the latest round. Older progress stays in the direction
detail instead of widening the canvas, so a task with dozens of rounds keeps the tree readable. With
more than three siblings the columns split into a balanced left/right allocation. Each progress node
represents a concrete round, uses a compact fixed-size card, and can be selected for its summary,
evidence, gap, next action, and timing. The direction node's fork anchor is chosen from the latest
forkable entry in that direction's `progress_nodes`; `source_record_ids` and
`fork_origin_progress_id` are provenance data, not fork anchors for the current direction.

The direction detail lists each round with its summary visible. The remaining round fields are
collapsed: expanding one row shows that round's decision and source badges, goal gap, next action,
blocked reason, occurrence time, and evidence. Expansion is local to the row, so opening one round
does not expose the others. The direction detail does not aggregate round evidence into a separate
section.

On web and HarmonyOS's web shell, arrows and connector lines render in a viewport overlay instead of
the zoomed node layer. They keep their screen size while the graph zooms, and the direction graph has
no maximum zoom scale.

The direction graph uses a dark grid canvas modeled on the reference evolution tree. Only the
active direction lineage uses green or teal treatment; branches outside that route use the reference
tree's brown failure card with a red cross. Hovering a node highlights only its direct relationships.
The canvas supports free panning rather than clamping the graph to the viewport edges. On wide
screens, the detail panel has a centered edge toggle that collapses it and lets the graph use the
full width.

## Forking a node

The graph header's fork action opens an adaptive modal sheet for the selected direction. The sheet
asks for the new direction and calls `dream.evolution.fork.request` with the workspace, agent,
`direction`, and the latest forkable progress record id behind that direction.
The daemon resolves the task and calls the myAgents MCP `dream_fork` tool with `task_id`, `direction`,
and `progress_id`. When `new_agent_id` is omitted, myAgents creates a new Paseo conversation from the
selected progress node's assistant-message anchor, then binds that Agent to a new evolution branch.
The response includes the new Agent and deep link; the app opens the Agent tab. Individual progress
nodes never expose a fork action.

Older daemons still receive the legacy request shape with `node_id`. The new request shape is gated by
`server_info.features.dreamEvolutionForkProgress`; a new app connects to the legacy path when that
feature is absent.

The action is available only when the daemon advertises `server_info.features.dreamEvolutionFork`.
Older daemons keep the read-only graph and do not receive the new RPC.

## Configuration

The daemon launches `myagents-mcp` from its `PATH` by default. Override that launch only when the MCP
server lives somewhere else:

| Variable                     | Value                                                                      |
| ---------------------------- | -------------------------------------------------------------------------- |
| `PASEO_MYAGENTS_MCP_COMMAND` | Executable name or absolute path.                                          |
| `PASEO_MYAGENTS_MCP_ARGS`    | JSON string array of arguments.                                            |
| `PASEO_MYAGENTS_MCP_CWD`     | Working directory for the MCP process.                                     |
| `PASEO_MYAGENTS_MCP_ENV`     | JSON string object merged into the daemon environment.                     |
| `PASEO_MYAGENTS_WEB_URL`     | Web origin for the HTTP fallback. Defaults to `https://myagents.zxyz.app`. |

The preferred path requires a myAgents build that exposes `dream_evolution`. Older builds or an MCP
process pointed at a different state directory use the HTTP fallback. Set `PASEO_MYAGENTS_WEB_URL`
when the live myAgents web origin is not `https://myagents.zxyz.app`.

## Feature gate

The daemon advertises `server_info.features.dreamEvolution`,
`server_info.features.dreamEvolutionDirection`, `server_info.features.dreamEvolutionFork`, and
`server_info.features.dreamEvolutionForkProgress`. The context-menu entry and persisted tab are hidden
when the connected daemon does not advertise the graph feature; the direction projection is hidden
unless its feature is advertised. The direction fork action is hidden unless the fork feature is
advertised. A new app uses the progress-based fork contract only when the progress feature is
advertised; otherwise it sends the legacy `node_id` request. A new app does not send these RPCs to an
older daemon.
