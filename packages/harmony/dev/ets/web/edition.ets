import web_webview from '@ohos.web.webview';
import { authority, certificateFile, decodeText, PreviewServer, fetchPreview, loadPreviewServer } from './dev-pairing';
import { HotBridge } from './dev-hot';
import type { Preview } from './preview';
import { ENTRY_URL, mimeTypeFor } from './rawfile-assets';

export const IS_DEV_EDITION: boolean = true;

class MetroPreview implements Preview {
  private pair: PreviewServer | null = null;
  private caFile: string = '';
  private epoch: number = 0;
  private controller: web_webview.WebviewController | null = null;
  private socket: HotBridge;
  private configured: string | null = null;
  private startupTimer: number = -1;
  private dir: string;
  private status: (label: string) => void;
  constructor(dir: string, status: (label: string) => void) {
    this.dir = dir;
    this.status = status;
    this.socket = new HotBridge((label: string) => {
      clearTimeout(this.startupTimer);
      this.status(label);
    });
  }

  attach(controller: web_webview.WebviewController): void {
    this.controller = controller;
    this.socket.attach(controller);
  }

  update(): boolean {
    try {
      const pair = loadPreviewServer(this.dir);
      const configured = pair ? JSON.stringify(pair) : '';
      if (configured === this.configured) return false;
      this.configured = configured;
      this.start(pair);
    } catch (error) {
      this.stop();
      this.configured = null;
      this.status('配对无效 · 已回退');
    }
    return true;
  }

  private start(pair: PreviewServer | null): void {
    this.stop();
    if (!pair) {
      this.status('内置前端');
      return;
    }
    this.caFile = certificateFile(this.dir, pair);
    this.pair = pair;
    this.socket.configure(pair, this.caFile);
    this.status(`连接中 · ${authority(pair)}`);
    const epoch = this.epoch;
    this.startupTimer = setTimeout(() => this.fallback(epoch), 100000);
  }

  stop(): void {
    this.epoch++;
    clearTimeout(this.startupTimer);
    this.socket.configure(null, '');
    this.pair = null;
  }

  reload(): void {
    this.configured = null;
    this.stop();
    this.status('内置前端');
    this.update();
    this.loadRoot();
  }

  private loadRoot(): void {
    if (this.controller) {
      this.controller.loadUrl(`${ENTRY_URL}?launch=${Date.now()}`);
    }
  }

  private fallback(epoch: number): void {
    if (epoch !== this.epoch) return;
    this.stop();
    this.configured = null;
    this.status('连接失败 · 已回退');
    this.loadRoot();
  }

  intercept(event: OnInterceptRequestEvent): WebResourceResponse | null {
    const pair = this.pair;
    const url = event.request.getRequestUrl();
    if (!pair || !url.startsWith(ENTRY_URL)) return null;
    const path = url.slice(ENTRY_URL.length - 1).split('#')[0];
    const file = path.split('?')[0];
    if (file === '/dev-hot.js') return null;
    const isPage = event.request.isMainFrame();
    const isBundle = file.endsWith('.bundle');
    const epoch = this.epoch;
    const response = new WebResourceResponse();
    response.setResponseIsReady(false);
    const headers: Header[] = [{headerKey:'Cache-Control',headerValue:'no-store'}];
    if (isPage) {
      // Metro needs eval for Fast Refresh. External pages cannot supply scripts.
      headers.push({ headerKey: 'Content-Security-Policy',
        headerValue: pair.accessToken
          ? "script-src 'self' 'unsafe-eval' 'unsafe-inline' blob:; base-uri 'none'; object-src 'none'"
          : "script-src 'self' 'unsafe-eval'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'" });
    }
    response.setResponseHeader(headers);
    response.setResponseMimeType(isPage ? 'text/html' : isBundle ? 'application/javascript' : mimeTypeFor(file));
    fetchPreview(pair, this.caFile, isPage ? '/' : path, isPage).then((body: ArrayBuffer) => {
      if (epoch !== this.epoch) throw new Error('Stale response');
      if (isPage) {
        const html = decodeText(body);
        if (!html.includes('<head>') || !html.includes('.bundle?')) throw new Error('Not a web entry');
        response.setResponseData(html.replace('<head>', '<head><script src="/dev-hot.js"></script>'));
      } else {
        response.setResponseData(body);
      }
      response.setResponseCode(200);
      response.setReasonMessage('OK');
      response.setResponseIsReady(true);
    }).catch(() => {
      response.setResponseCode(502);
      response.setReasonMessage('Bad Gateway');
      response.setResponseData('');
      response.setResponseIsReady(true);
      if (isPage || isBundle) this.fallback(epoch);
    });
    return response;
  }
}

export function createPreview(filesDir: string, status: (label: string) => void): Preview {
  return new MetroPreview(filesDir, status);
}
