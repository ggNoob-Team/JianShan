# Local admin console

The daemon supervisor starts a separate `paseo-admin` sidecar after the worker
is ready. The console is a standalone browser application; it does not render
the mobile or daemon web UI.

## Address and key

The sidecar uses port `6769` when the daemon uses its default port. Other daemon
ports use the first available port starting two above the daemon port. Override
the address with `PASEO_ADMIN_LISTEN`.

```bash
paseo admin url
paseo admin key
```

`admin key` creates `$PASEO_HOME/admin-key` with mode `0600` on first use. The
first-install default is `123456`; change it from **设置 → 管理密钥**. Resetting
the key signs out every browser session. The key is exchanged for an HttpOnly,
SameSite=Strict browser session and is never stored by the page. A random key
can still be generated from the CLI:

```bash
paseo admin rotate-key
```

The default key is intentionally convenient for local setup, not secure for a
machine other users can access. Replace it before exposing the console beyond
the current user's loopback session.

## Settings

**设置 → 常用 daemon 配置** exposes listening, access, Relay, MCP, browser tools
and log settings. Saving writes `$PASEO_HOME/config.json`, then asks the daemon
to reload. The result distinguishes hot-reloaded fields from changes that
require a full daemon restart. The console never restarts the daemon
automatically, so active agent work is not interrupted. If hot reload fails,
the saved config remains on disk and **重新应用** retries only the reload. Git
and worktree settings remain available in the advanced JSON editor.

**设置 → 高级配置** shows the complete non-sensitive JSON configuration.
Passwords, API keys, tokens, secrets, credentials, provider environment blocks
and request headers are omitted. Saving preserves their existing values.

New homes default both `app.baseUrl` and `daemon.cors.allowedOrigins` to
`https://paseo-app-8wq.pages.dev`.

New homes also enable the official Relay by default:

```json
{
  "daemon": {
    "relay": {
      "enabled": true,
      "endpoint": "relay.paseo.sh:443",
      "publicEndpoint": "relay-next.paseo.sh:443",
      "useTls": true,
      "publicUseTls": true
    }
  }
}
```

The daemon connects through the public relay endpoint. Pairing offers advertise
the resolvable `relay-next.paseo.sh` alias so existing mobile clients do not
rewrite it to the retired Fly hostname.

## Login startup

Autostart is scoped to the current user:

```bash
paseo daemon autostart enable
paseo daemon autostart status
paseo daemon autostart disable
```

Linux writes a user systemd unit. It starts when that user's systemd manager
starts. Windows writes a command to the current user's Startup folder.

The first successful `paseo daemon start` enables autostart. Explicit
`paseo daemon autostart disable` records the opt-out, so later daemon starts do
not turn it back on. Set `PASEO_AUTOSTART_DISABLED=1` to suppress automatic
installation. Existing startup configuration still applies.

The packaged Windows desktop app also installs the bundled CLI in the
current-user Startup folder by default. Its settings page shows the toggle.
Signing in starts the built-in daemon without opening the client window.

The desktop daemon status includes the sidecar URL. **本机管理台** in desktop
settings opens the console in an embedded, sandboxed WebView. Its toolbar shows
the current address and provides **Open in browser** for switching to the
system browser.

## Team attribution

The role name is the `--name` value supplied to `paseo daemon pair`. The optional
`--role` is `admin` or `member` and defaults to `member`. The client embeds both
values in the pairing offer and sends the name with every prompt. Team views
group questions by that name and use `createdBy` for current session ownership.
The pairing copy is only a cache. `daemon.get_status` resolves the current
session's name against `$PASEO_HOME/admin/roles.json` and returns the live role,
so changing a role in the console does not require re-pairing. The client uses
that live value for the Team entry and the Host overview badge, then syncs the
cached HostProfile. The cache remains the fallback only for older daemons that
do not report client identity.
An unnamed client cannot create a workspace or agent unless it is a CLI/MCP
workspace named `dream/...`; the daemon otherwise returns
**请联系管理员分配角色**. A named caller keeps its role. With no role name, the
`dream/` fallback attributes the workspace to the virtual role **筑梦**.
Agent-created sessions and workspaces persist `createdBy.virtual = true`.
Renaming a workspace does not change its stored owner.
Creating an agent in an existing workspace inherits that workspace's stored
owner, so an unnamed CLI/MCP caller can continue work in its virtual `筑梦`
workspace without inventing a second role.

Virtual activity whose role name matches a real role is folded into that role.
The team view creates a separate virtual member only when the name has no real
role, and it omits virtual members with no activity in the selected range.

Team statistics keep virtual activity in separate member views. A virtual
workspace without a session still appears in title attribution. Virtual
attribution never changes the role name recorded on an existing workspace.

Roles can be reordered from the admin console. The order is persisted in
`$PASEO_HOME/admin/roles.json` and is reused by both the standalone admin team
page and the client-native team page.

The admin role controls one client surface: it adds **团队** to the left sidebar.
The entry opens a client-native team page at `/h/:serverId/team`. It requests
the same team aggregation from `daemon.team.get.request`; it does not open the
admin console in a browser. The admin console still exposes its standalone
`/team` page and `/api/team/public` without the admin key. Do not expose the
admin console beyond a trusted network unless that public team view is intended.
The client gates the embedded view on `server_info.features.teamInsights`; an
online host that predates the team RPC shows an update message instead of the
generic "no connected host" error.

Transferring an owner updates `createdBy` and appends an event to
`$PASEO_HOME/admin/ownership-audit.jsonl`. Historical question attribution does
not change. The Sessions table and the title-attribution table expose the same
transfer action.

## Token usage

Each completed attributed turn is appended to
`$PASEO_HOME/agent-usage/{agentId}.json` with input, cached-input and output
tokens plus available provider cost. Data starts when this version begins
recording turns; historical turns are not reconstructed.
