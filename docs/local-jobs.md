# Local jobs

Local jobs let a remote agent run a command on another connected daemon. The
remote agent remains the orchestrator. The target daemon executes the command through its terminal
manager and returns a bounded snapshot.

## Agent flow

For computers shared through Settings → Devices, start with `device_list`. It shows shared registrations only. `controllable` reflects the current caller's routing policy, link grants and enabled tools, not whether a project or provider is ready. `device_info` queries a specific device. The `device` selector requires an exact name, remark or server ID; there is no default device. A shared route stays bound to its registration, even when a separately saved connection points to the same server.

For machine-level commands use `device_exec` with `scope: "system"`. The target must advertise `localSystemJobs`. Each command starts in its own temporary directory with the daemon user's permissions. This changes the working directory, not the security boundary. No project is registered. Empty directories are removed on exit; use explicit paths for files you want to keep.

For project work set `scope: "workspace"`. Without a scope or selectors, `device_exec` uses system scope only on an empty device. A missing or ambiguous project never falls back to system scope. `device_delegate` still needs a workspace. Select one by ID or a unique title, folder name or path.

`device_exec` returns a job snapshot after up to ten seconds by default. `waitMs` bounds that wait, while `timeoutMs` bounds execution. Use `device_job_status` with the same device and job ID for later output. Terminal output combines stdout and stderr.

### Lower-level host tools

The remote agent discovers daemons with `list_hosts`, then calls `inspect_local_runtime` with the
target `serverId`, device name, or admin-set device remark. The response lists the target platform,
workspace IDs, and the `local.jobs` capability.

For open-ended work such as building, installing, launching, or testing on another device, prefer
`create_agent` with the target host's `serverId` and workspace ID. Describe the desired outcome,
constraints, and success criteria, then let the local agent inspect the machine and choose its own
commands. The caller is notified when that child agent finishes, fails, or needs permission, and can
read its activity for the result. Use local jobs when the caller already knows the exact deterministic
command it needs to run.

Use `start_local_job` with one of those workspace IDs. It runs asynchronously and returns a `jobId`.
The agent can then:

- `wait_local_job` for up to 60 seconds and receive the final snapshot, or the still-running snapshot
  when the wait expires.
- `get_local_job` for a one-shot status and output-tail read.
- `cancel_local_job` to stop the process and wait for it to exit.

These tools are host-aware. Omitting `serverId` targets the current daemon; passing a server ID,
device name, or device remark routes the same request through the existing connected-host channel.
Device names and remarks are matched case-insensitively. If more than one device matches, choose
the `serverId` reported by `list_hosts`.

## Result contract

Each snapshot includes the target workspace, command, status, exit code, signal, bounded output tail,
and an error message. Statuses are `running`, `succeeded`, `failed`, and `canceled`. Output is kept
to the last 200 display lines so command logs cannot grow a tool result without bound.

The remote agent receives snapshots as structured tool content. User interfaces can read the same
snapshots through `local.jobs` on `PaseoApi`.

## Lifecycle limits

Jobs are daemon-memory state. A daemon restart loses the job records and in-flight processes. The
service retains at most 100 jobs and evicts completed records first.

The current feature gates remote access on `server_info.features.localJobs`. Commands require
`workspace.write`, while inspection, status, and waiting require `workspace.read`. A command can run
anything the daemon user can run, so callers should only enable these tools for agents trusted with
that workspace's terminal authority.
