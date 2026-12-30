import { X509Certificate } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  app,
  dialog,
  session,
  type BrowserWindow,
  type MenuItemConstructorOptions,
} from "electron";
import {
  DEV_ASSETS,
  devOrigin,
  devRendererUrl,
  isDevResource,
  parseDevProfile,
  resolveDevRenderer,
  type DevProfile,
} from "./dev-profile.js";

function profilePath(): string {
  return path.join(app.getPath("userData"), "dev-renderer-selection");
}

export async function readDevProfile(): Promise<DevProfile | null> {
  try {
    return resolveDevRenderer(await readFile(profilePath(), "utf8"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return resolveDevRenderer(undefined);
    }
    dialog.showErrorBox("Dev 前端配置不可用", "已切换到内置前端。请从 Dev 菜单重新选择服务器。");
    return null;
  }
}

async function changePairing(action: "import" | "bundled" | "live"): Promise<void> {
  try {
    let selectionText = "bundled";
    if (action === "import") {
      const selection = await dialog.showOpenDialog({
        title: "导入可信开发服务器的配对文件",
        properties: ["openFile"],
        filters: [{ name: "QianDaoLake Dev", extensions: ["json"] }],
      });
      if (selection.canceled) {
        return;
      }
      const profile = parseDevProfile(await readFile(selection.filePaths[0], "utf8"));
      const answer = await dialog.showMessageBox({
        type: "warning",
        message: `信任 ${devOrigin(profile)} 的前端代码？`,
        detail: `该服务器可以调用本机的桌面功能。只导入自己生成的文件，确认服务器和证书无误后再继续。\n\n证书 SHA-256：${profile.certificateSha256}`,
        buttons: ["取消", "信任并重启 Dev"],
        defaultId: 0,
        cancelId: 0,
      });
      if (answer.response !== 1) {
        return;
      }
      selectionText = JSON.stringify(profile);
    }
    if (action === "live") {
      await rm(profilePath(), { force: true });
    } else {
      const temp = `${profilePath()}.tmp`;
      await writeFile(temp, selectionText, { mode: 0o600 });
      await rename(temp, profilePath());
    }
    app.relaunch();
    app.quit();
  } catch {
    dialog.showErrorBox("Dev 配对未更改", "请检查配对文件和本机目录权限，然后从 Dev 菜单重试。");
  }
}

export function devMenu(profile: DevProfile | null): MenuItemConstructorOptions {
  return {
    label: "Dev",
    submenu: [
      { label: `测试版本 ${app.getVersion()}`, enabled: false },
      { label: profile ? `前端地址 ${devOrigin(profile)}` : "内置前端", enabled: false },
      {
        label: `连接默认开发服务器 ${DEV_ASSETS.ip} 并重启`,
        click: () => void changePairing("live"),
      },
      { label: "导入配对文件…", click: () => void changePairing("import") },
      {
        label: "断开配对并重启到内置前端",
        enabled: !!profile,
        click: () => void changePairing("bundled"),
      },
    ],
  };
}

export function createDevSession(profile: DevProfile): Electron.Session {
  const origin = devOrigin(profile);
  const isolated = session.fromPartition(
    profile.accessToken
      ? `persist:dev-${profile.certificateSha256}`
      : "persist:qiandaolake-dev-renderer",
    {
      cache: false,
    },
  );
  isolated.setCertificateVerifyProc((request, done) => {
    if (request.hostname !== profile.ip) {
      done(-3);
      return;
    }
    try {
      const cert = new X509Certificate(request.certificate.data);
      const matches =
        cert.fingerprint256.replaceAll(":", "").toLowerCase() === profile.certificateSha256 &&
        cert.checkIP(profile.ip) === profile.ip &&
        Date.now() >= Date.parse(cert.validFrom) &&
        Date.now() < Date.parse(cert.validTo);
      done(matches ? 0 : -2);
    } catch {
      done(-2);
    }
  });
  isolated.webRequest.onBeforeRequest((details, done) => {
    // Never attach the desktop preload to a redirect or an external document.
    const executable = details.resourceType === "mainFrame" || details.resourceType === "script";
    const trusted = details.url.startsWith(`${origin}/`) || details.url.startsWith("paseo://app/");
    // Shared Dev is read-only: allow only GET static assets and the exact /hot socket.
    const shared =
      !profile.accessToken &&
      (details.url.startsWith(`${origin}/`) ||
        details.url.startsWith(`${origin.replace("https:", "wss:")}/`));
    done({
      cancel:
        (executable && !trusted) ||
        (shared && (details.method !== "GET" || !isDevResource(profile, details.url))),
    });
  });
  isolated.webRequest.onBeforeSendHeaders((details, done) => {
    const { requestHeaders } = details;
    for (const name of Object.keys(requestHeaders)) {
      if (name.toLowerCase() === "x-qdl-dev") {
        delete requestHeaders[name];
      }
    }
    if (isDevResource(profile, details.url)) {
      if (profile.accessToken) {
        requestHeaders["X-Qdl-Dev"] = profile.accessToken;
      } else {
        for (const key of Object.keys(requestHeaders)) {
          if (/^(authorization|cookie|referer)$/i.test(key)) {
            delete requestHeaders[key];
          }
        }
      }
    } else if (details.url.startsWith("ws://") || details.url.startsWith("wss://")) {
      // Outbound daemon and relay WebSockets must carry the desktop app origin (`paseo://app`)
      // rather than the remote HTTPS asset server origin so direct TCP daemons and relays accept them.
      for (const key of Object.keys(requestHeaders)) {
        if (key.toLowerCase() === "origin") {
          delete requestHeaders[key];
        }
      }
      requestHeaders.Origin = "paseo://app";
    }
    done({ requestHeaders });
  });
  isolated.webRequest.onHeadersReceived((details, done) => {
    done({
      cancel:
        details.resourceType === "mainFrame" &&
        details.url.startsWith(`${origin}/`) &&
        details.statusCode !== 200,
    });
  });
  return isolated;
}

const pendingRenderers = new Map<number, () => void>();
export function markDevRendererReady(id: number): void {
  pendingRenderers.get(id)?.();
}

export async function loadDevRenderer(
  win: BrowserWindow,
  profile: DevProfile,
  route: string | null | undefined,
  bundledUrl: string,
): Promise<void> {
  const origin = devOrigin(profile);
  function guard(event: Electron.Event & { url: string }) {
    if (!event.url.startsWith(`${origin}/`) && !event.url.startsWith("paseo://app/")) {
      event.preventDefault();
    }
  }
  win.webContents.on("will-redirect", guard);
  const id = win.webContents.id;
  let confirmReady!: () => void;
  let rejectReady!: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    confirmReady = resolve;
    rejectReady = reject;
  });
  pendingRenderers.set(id, confirmReady);
  const timer = setTimeout(() => rejectReady(new Error("Dev renderer startup timed out")), 30_000);
  win.once("closed", confirmReady);
  try {
    await Promise.all([win.loadURL(devRendererUrl(profile, route)), ready]);
  } catch {
    if (win.isDestroyed()) {
      return;
    }
    win.webContents.stop();
    await win.loadURL(bundledUrl);
    void dialog.showMessageBox(win, {
      type: "warning",
      message: "开发服务器连接失败，已加载内置前端",
      detail: `请确认 ${origin} 在线且证书有效。恢复后从 Dev 菜单重新连接。`,
    });
  } finally {
    clearTimeout(timer);
    pendingRenderers.delete(id);
    win.off("closed", confirmReady);
  }
}

export async function setupDevEdition() {
  const profile = await readDevProfile();
  const preview = profile
    ? {
        session: createDevSession(profile),
        origin: devOrigin(profile),
        ready(id: number) {
          markDevRendererReady(id);
        },
        load(win: BrowserWindow, route: string | null | undefined, fallback: string) {
          return loadDevRenderer(win, profile, route, fallback);
        },
      }
    : null;
  return { menu: devMenu(profile), preview };
}

export type DevEdition = Awaited<ReturnType<typeof setupDevEdition>>;
