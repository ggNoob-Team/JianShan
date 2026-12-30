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
  devOrigin,
  devRendererUrl,
  isDevResource,
  parseDevProfile,
  type DevProfile,
} from "./dev-profile.js";

function profilePath(): string {
  return path.join(app.getPath("userData"), "dev-pairing.json");
}

async function readDevProfile(): Promise<DevProfile | null> {
  try {
    return parseDevProfile(await readFile(profilePath(), "utf8"));
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
      dialog.showErrorBox(
        "Dev 配对文件不可用",
        "已切换到内置前端。请从 Dev 菜单重新导入配对文件。",
      );
    }
    return null;
  }
}

async function changePairing(action: "import" | "remove"): Promise<void> {
  try {
    if (action === "import") {
      const selection = await dialog.showOpenDialog({
        title: "导入可信开发服务器的配对文件",
        properties: ["openFile"],
        filters: [{ name: "QianDaoLake Dev", extensions: ["json"] }],
      });
      if (selection.canceled) return;
      const profile = parseDevProfile(await readFile(selection.filePaths[0], "utf8"));
      const answer = await dialog.showMessageBox({
        type: "warning",
        message: `信任 ${devOrigin(profile)} 的前端代码？`,
        detail: `该服务器可以调用本机的桌面功能。只导入自己生成的文件，确认服务器和证书无误后再继续。\n\n证书 SHA-256：${profile.certificateSha256}`,
        buttons: ["取消", "信任并重启 Dev"],
        defaultId: 0,
        cancelId: 0,
      });
      if (answer.response !== 1) return;
      const temp = `${profilePath()}.tmp`;
      await writeFile(temp, JSON.stringify(profile), { mode: 0o600 });
      await rename(temp, profilePath());
    } else {
      await rm(profilePath(), { force: true });
    }
    app.relaunch();
    app.quit();
  } catch {
    dialog.showErrorBox("Dev 配对未更改", "请检查配对文件和本机目录权限，然后从 Dev 菜单重试。");
  }
}

function devMenu(profile: DevProfile | null): MenuItemConstructorOptions {
  return {
    label: "Dev",
    submenu: [
      { label: profile ? `已配对 ${devOrigin(profile)}` : "内置前端 · 未配对", enabled: false },
      { label: "导入配对文件…", click: () => void changePairing("import") },
      {
        label: "断开配对并重启到内置前端",
        enabled: !!profile,
        click: () => void changePairing("remove"),
      },
    ],
  };
}

function createDevSession(profile: DevProfile): Electron.Session {
  // A new server certificate must not inherit another development host's storage.
  const isolated = session.fromPartition(`persist:dev-${profile.certificateSha256}`, {
    cache: false,
  });
  const origin = devOrigin(profile);
  isolated.setCertificateVerifyProc((request, done) => {
    if (request.hostname !== profile.ip) return done(-3);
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
    done({ cancel: executable && !trusted });
  });
  isolated.webRequest.onBeforeSendHeaders((details, done) => {
    const { requestHeaders } = details;
    // Chromium may carry custom headers across redirects. Strip it before
    // deciding whether this particular request belongs to the paired gateway.
    for (const name of Object.keys(requestHeaders)) {
      if (name.toLowerCase() === "x-qdl-dev") delete requestHeaders[name];
    }
    if (isDevResource(profile, details.url)) requestHeaders["X-Qdl-Dev"] = profile.accessToken;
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

// loadURL resolves even if Metro returned a 500 for the script tag. Wait for
// the same top-level renderer handshake used by desktop deep links.
const pendingRenderers = new Map<number, () => void>();
async function loadDevRenderer(
  win: BrowserWindow,
  profile: DevProfile,
  route: string | null | undefined,
  bundledUrl: string,
): Promise<void> {
  const origin = devOrigin(profile);
  function guard(event: Electron.Event & { url: string }) {
    if (!event.url.startsWith(`${origin}/`) && !event.url.startsWith("paseo://app/"))
      event.preventDefault();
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
  const timer = setTimeout(() => rejectReady(new Error("Dev renderer startup timed out")), 90_000);
  win.once("closed", confirmReady);
  try {
    await Promise.all([win.loadURL(devRendererUrl(profile, route)), ready]);
  } catch {
    if (win.isDestroyed()) return;
    win.webContents.stop();
    await win.loadURL(bundledUrl);
    void dialog.showMessageBox(win, {
      type: "warning",
      message: "开发服务器连接失败，已加载内置前端",
      detail: `请确认 ${origin} 在线、证书与配对文件匹配。恢复后重新启动 Dev，或从 Dev 菜单重新配对。`,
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
          pendingRenderers.get(id)?.();
        },
        load(win: BrowserWindow, route: string | null | undefined, fallback: string) {
          return loadDevRenderer(win, profile, route, fallback);
        },
      }
    : null;
  return { menu: devMenu(profile), preview };
}

export type DevEdition = Awaited<ReturnType<typeof setupDevEdition>>;
