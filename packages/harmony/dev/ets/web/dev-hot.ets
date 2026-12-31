import type { BusinessError } from '@ohos.base';
import webSocket from '@ohos.net.webSocket';
import web_webview from '@ohos.web.webview';
import { authority, hotHeaders, PreviewServer } from './dev-pairing';

// ArkWeb cannot put an authorization header on the browser WebSocket handshake.
// The native bridge has a fixed destination and never returns the access token.
export class HotBridge {
  private socket: webSocket.WebSocket | null = null;
  private id: string = '';
  private profile: PreviewServer | null = null;
  private caFile: string = '';
  private controller: web_webview.WebviewController | null = null;
  private status: (label: string) => void;
  constructor(status: (label: string) => void) {
    this.status = status;
  }

  attach(controller: web_webview.WebviewController): void {
    this.controller = controller;
    controller.registerJavaScriptProxy(this, 'qdlHot', [], ['open','send','close']);
  }

  configure(pair: PreviewServer | null, caFile: string): void {
    this.close(this.id);
    this.profile = pair;
    this.caFile = caFile;
  }

  private notify(type: string, data: string = ''): void {
    if (this.controller === null) return;
    const script = `window.__qdlHotEvent?.(${JSON.stringify(this.id)},${JSON.stringify(type)},${JSON.stringify(data)})`;
    this.controller.runJavaScript(script).catch(() => {});
  }

  private disconnected(socket: webSocket.WebSocket): void {
    if (this.socket !== socket) return;
    this.notify('close');
    this.close(this.id);
    this.status('热更新已断开');
  }

  open(id: string): void {
    const profile = this.profile;
    if (!profile || typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) return;
    this.close(this.id);
    this.id = id;
    const socket = webSocket.createWebSocket();
    this.socket = socket;
    socket.on('open', () => {
      if (this.socket !== socket) return;
      this.notify('open');
      this.status(`已连接 · ${authority(profile)}`);
    });
    socket.on('close', () => this.disconnected(socket));
    socket.on('error', () => this.disconnected(socket));
    socket.on('message', (error: BusinessError, data: string | ArrayBuffer) => {
      if (this.socket !== socket) return;
      if (error || typeof data !== 'string') {
        this.disconnected(socket);
        return;
      }
      // Keep each script injection small even when Metro replaces a large module.
      const chunk = 32768;
      for (let offset = 0; offset < data.length; offset += chunk) {
        this.notify(offset + chunk < data.length ? 'part' : 'message', data.slice(offset, offset + chunk));
      }
    });
    socket.connect(`wss://${authority(profile)}/hot`, {
      caPath: this.caFile,
      proxy: 'no-proxy',
      header: hotHeaders(profile),
    }).catch(() => this.disconnected(socket));
  }

  send(id: string, data: string): void {
    const socket = this.socket;
    if (!socket || this.id !== id || typeof data !== 'string') return;
    socket.send(data).catch(() => this.disconnected(socket));
  }

  close(id: string): void {
    if (this.id !== id) return;
    const socket = this.socket;
    this.socket = null;
    this.id = '';
    if (socket) socket.close().catch(() => {});
  }
}
