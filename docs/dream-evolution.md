# Dream evolution

The Dream evolution tab is a read-only view of one myAgents Dream task. Open it from the context
menu of an agent tab in a `dream/` workspace. The tab stays bound to that agent conversation.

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

The daemon advertises `server_info.features.dreamEvolution`. The context-menu entry and persisted
tab are hidden when the connected daemon does not advertise it, so a new app does not send the RPC to
an older daemon.
