import { createServer, isIPv4 } from "node:net";

export function resolveRemoteDevConfig(env, { harmony = false } = {}) {
  const ip = env.QDL_DEV_IP ?? "127.0.0.1";
  const bind = env.QDL_DEV_BIND ?? "127.0.0.1";
  const port = Number(env.QDL_DEV_PORT ?? (harmony ? 18444 : 18443));
  const metroPort = Number(env.EXPO_PORT ?? (harmony ? 18083 : 18082));
  const validAddresses = isIPv4(ip) && ip !== "0.0.0.0" && isIPv4(bind);
  const validPorts = [port, metroPort].every((p) => Number.isInteger(p) && p >= 1024 && p <= 65535);
  if (!validAddresses || !validPorts || metroPort === port) {
    throw new Error(
      "Set QDL_DEV_IP and QDL_DEV_BIND to IPv4 addresses and choose two distinct unprivileged ports.",
    );
  }
  return { ip, bind, port, metroPort };
}

// A previous Metro can serve a valid /status. Check by binding, without sending
// requests to the existing listener or asking Expo to choose a different port.
function assertPortAvailable(name, host, port) {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", (error) => {
      reject(new Error(`${name} ${host}:${port} unavailable (${error.code})`, { cause: error }));
    });
    probe.listen({ host, port, exclusive: true }, () => probe.close(resolve));
  });
}

export async function assertRemotePortsAvailable({ bind, port, metroPort }) {
  await assertPortAvailable("EXPO_PORT", "127.0.0.1", metroPort);
  await assertPortAvailable("QDL_DEV_PORT", bind, port);
}

export function createNginxEnv(env) {
  // With a private -p prefix the Lua module can't find the installation's libraries.
  return { ...env, LUA_PATH: env.LUA_PATH || "/www/server/nginx/lib/lua/?.lua;;" };
}

// ArkWeb's native proxy may request the document with Accept: */*. Only override
// the root; bundles, assets and /hot must keep their headers and raw request URI.
// Never let a redirect carry the pairing header to another endpoint.
const harmonyProxy = `proxy_set_header Accept $dev_accept;
      proxy_set_header Expo-Platform web;
      proxy_intercept_errors on;
      error_page 301 302 303 307 308 = @reject_redirect;`;

// Run under a private nginx prefix. Keep proxy_pass free of a URI suffix so
// nginx forwards the original escaping and query string, including for /hot.
export function createRemoteNginxConfig({ bind, port, metroPort, harmony, accessToken }) {
  return `
daemon off;
pid nginx.pid;
error_log stderr warn;
events {}
http {
  access_log off;
  client_body_temp_path client;
  proxy_temp_path proxy;
  fastcgi_temp_path fastcgi;
  uwsgi_temp_path uwsgi;
  scgi_temp_path scgi;
  gzip on;
  gzip_types application/javascript application/json text/javascript text/css;
  map $uri $dev_upgrade { default ''; /hot $http_upgrade; }
  map $dev_upgrade $dev_connection { default upgrade; '' close; }
  ${harmony ? "map $uri $dev_accept { default $http_accept; / text/html; }" : ""}
  server {
    listen ${bind}:${port} ssl;
    ssl_certificate server.crt;
    ssl_certificate_key server.key;
    ssl_protocols TLSv1.2 TLSv1.3;
    if ($http_x_qdl_dev != '${accessToken}') { return 403; }
    if ($request_method != GET) { return 405; }
    ${harmony ? "location @reject_redirect { return 502; }" : ""}
    location / {
      proxy_http_version 1.1;
      proxy_pass http://127.0.0.1:${metroPort};
      proxy_set_header Host localhost:${metroPort};
      proxy_set_header Origin http://localhost:${metroPort};
      proxy_set_header X-Qdl-Dev '';
      proxy_set_header Cookie '';
      proxy_set_header Authorization '';
      ${harmony ? harmonyProxy : ""}
      proxy_set_header Upgrade $dev_upgrade;
      proxy_set_header Connection $dev_connection;
      proxy_read_timeout 1d;
      proxy_buffering off;
    }
  }
}
`;
}
