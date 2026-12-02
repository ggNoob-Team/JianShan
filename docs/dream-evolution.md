# Dream evolution

The Dream evolution tab is a read-only view of one myAgents Dream task. Open it from the context
menu of an agent tab in a `dream/` workspace. The tab stays bound to that agent conversation.

## Data path

The app calls `dream.evolution.get.request` with the workspace and agent ids. The daemon treats the
agent id as the conversation identity:

1. It calls myAgents MCP `dream_list`.
2. It matches the agent id against each task's `run.agent_id` or `judge_agent_id`.
3. If no task matches, it recovers the task id from the workspace branch. A branch such as
   `dream/dream-20261126082740-c11948e4` maps to `DREAM-20261126082740-c11948e4`.
4. It calls myAgents MCP `dream_evolution` and returns the validated snapshot.

The panel never reads myAgents state files directly. myAgents owns the evolution log and the MCP
tool owns its projection.

## Configuration

The daemon launches `myagents-mcp` from its `PATH` by default. Override that launch only when the MCP
server lives somewhere else:

| Variable                     | Value                                                  |
| ---------------------------- | ------------------------------------------------------ |
| `PASEO_MYAGENTS_MCP_COMMAND` | Executable name or absolute path.                      |
| `PASEO_MYAGENTS_MCP_ARGS`    | JSON string array of arguments.                        |
| `PASEO_MYAGENTS_MCP_CWD`     | Working directory for the MCP process.                 |
| `PASEO_MYAGENTS_MCP_ENV`     | JSON string object merged into the daemon environment. |

The myAgents build must expose the `dream_evolution` MCP tool. Older myAgents builds expose only the
control tools, so the panel reports the missing-tool error from the MCP process.

## Feature gate

The daemon advertises `server_info.features.dreamEvolution`. The context-menu entry and persisted
tab are hidden when the connected daemon does not advertise it, so a new app does not send the RPC to
an older daemon.
