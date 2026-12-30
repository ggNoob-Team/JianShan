import { InputError, origin, targets, plan } from "./plan.mjs";

// The agent socket can propose work, never grant the administrator's approval.
export async function agentRequest(db, op, input) {
  const history = db.history().filter((row) => row.batch !== "manual");
  const batch = input.batch ?? history[0]?.batch;
  const rows = history.filter((row) => row.batch === batch);
  const overview = (row) => ({
    id: row.id,
    tag: row.tag,
    target: row.target,
    sha: row.sha,
    batch: row.batch,
    state: row.state,
    updated: row.updated,
    runId: row.runId,
  });
  const url = origin + "/releases/";
  switch (op) {
    case "release_list":
      return {
        url,
        targets: Object.keys(targets),
        history: history.slice(0, 40).map(overview),
        drafts: db.drafts(),
      };
    case "release_status":
      return { url, batch, rows: rows.map(overview) };
    case "release_logs":
      return {
        url,
        batch,
        rows: rows.map((row) => ({ ...overview(row), events: db.events(row.id) })),
      };
    case "release_check": {
      const { tag, selected } = input;
      plan({ tag, selected, sha: "0".repeat(40) });
      const { local, remote, blocked, retry } = await db.inspect({ tag, selected });
      return {
        url,
        main: remote.main,
        version: remote.version,
        existing: remote.existing,
        unmerged: remote.pulls.length,
        ahead: local.ahead,
        behind: local.behind,
        changes: local.changes.length,
        missingWorkflows: local.missing,
        blocked,
        retry,
      };
    }
    case "release_create":
      return { ...db.propose(input), url };
    case "release_retry": {
      const failed = rows.filter((row) => row.state === "failure");
      const selected = failed.flatMap((row) => {
        if (row.target === "desktop") return ["windows", "macos"];
        return Object.hasOwn(targets, row.target) ? [row.target] : [];
      });
      if (!selected.length) throw new InputError("没有可重试的失败渠道，请在后台核对任务");
      return { ...db.propose({ tag: failed[0].tag, selected }), url };
    }
    default:
      throw new InputError("此通道不允许执行发布或重启");
  }
}
