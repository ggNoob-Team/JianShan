# Migrating workspace service URLs

Use the [workspace service port or a tunnel](../public-docs/worktrees.md#public-tunnels).
The old `<script>--<branch>--<project>.localhost` aliases and service-only listener
are no longer provisioned. The daemon warns about `daemon.serviceProxy` and
`PASEO_SERVICE_PROXY_*` but still starts, so a successful startup does not mean
old reverse proxy targets work.

Before switching hosts, check scripts, bookmarks and DNS rules that point at those
aliases. Use `$PASEO_URL` inside a service and `$PASEO_SERVICE_<NAME>_URL` from a
sibling service. If a stable public hostname is required, verify its routing
separately. A tunnel opened from the Scripts menu stops with the service.
