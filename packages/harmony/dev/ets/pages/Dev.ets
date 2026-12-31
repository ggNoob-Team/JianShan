import abilityAccessCtrl from '@ohos.abilityAccessCtrl';
import common from '@ohos.app.ability.common';
import type { BusinessError } from '@ohos.base';
import web_webview from '@ohos.web.webview';
import { authority, connectPairing, DevPairing, parsePairing, PreviewChoice, selectPreview } from '../web/dev-pairing';
import { ENTRY_URL, mimeTypeFor, rawFilePathForUrl, readRawFile } from '../web/rawfile-assets';

const SCANNER_URL: string = `${ENTRY_URL}dev-pair.html`;

// Keep the pairing bridge off the main renderer, even when it is paired.
class PairingBridge {
  private submitPair: (raw: string, done: (error: string) => void) => void;
  private exit: (source: PreviewChoice | null) => void;
  constructor(submitPair: (raw: string, done: (error: string) => void) => void,
    exit: (source: PreviewChoice | null) => void) {
    this.submitPair = submitPair;
    this.exit = exit;
  }

  submit(raw: string, done: (error: string) => void): void {
    this.submitPair(raw, done);
  }
  offline(): void { this.exit('bundled'); }
  shared(): void { this.exit('shared'); }
  back(): void { this.exit(null); }
}

@Entry
@Component
struct Dev {
  private controller: web_webview.WebviewController = new web_webview.WebviewController();
  private busy: boolean = false;
  private bridge: PairingBridge = new PairingBridge((text: string, done: (error: string) => void) => {
    this.confirm(text, done);
  }, (source: PreviewChoice | null) => {
    if (this.busy) return;
    if (source) {
      try {
        selectPreview(this.context().filesDir, source);
      } catch (err) {
        this.getUIContext().getPromptAction().showToast({message:'无法切换前端，请重试'});
        return;
      }
    }
    this.getUIContext().getRouter().back();
  });

  private context(): common.UIAbilityContext {
    return this.getUIContext().getHostContext() as common.UIAbilityContext;
  }

  private confirm(text: string, done: (error: string) => void): void {
    if (this.busy) return;
    let pair: DevPairing;
    try {
      pair = parsePairing(text);
    } catch (err) {
      done('配对码无效，请使用鸿蒙 Dev 专用配对码。');
      return;
    }
    this.busy = true;
    this.getUIContext().showAlertDialog({
      title: `信任 ${authority(pair)}？`,
      message: `该服务器的前端能访问本应用中的会话和设备功能。仅连接你信任的代码。\n\n公钥指纹 SHA-256：\n${pair.pin}`,
      autoCancel: false,
      primaryButton: {value:'取消', action: () => { this.busy = false; done('已取消配对'); }},
      secondaryButton: {value:'信任并连接', action: () => {
        connectPairing(this.context().filesDir, pair).then(() => {
          this.busy = false;
          done('');
          this.getUIContext().getRouter().back();
        }).catch((error: BusinessError) => {
          this.busy = false;
          done('连接未成功，请检查网络、证书和配对码。原配对未更改。');
        });
      }},
    });
  }

  private localOnly(event: OnInterceptRequestEvent): WebResourceResponse {
    const path = rawFilePathForUrl(event.request.getRequestUrl());
    const allowed = ['dev-pair.html','dev-pair.js','dev-pair.css','zxing-reader.js','zxing_reader.wasm'];
    const file = path !== null && allowed.includes(path) ? path : '';
    const body = file ? readRawFile(this.context().resourceManager, file) : null;
    const response = new WebResourceResponse();
    response.setResponseCode(body ? 200 : 403);
    response.setReasonMessage(body ? 'OK' : 'Forbidden');
    response.setResponseMimeType(mimeTypeFor(file));
    response.setResponseHeader([{headerKey:'Cache-Control',headerValue:'no-store'}]);
    response.setResponseData(body ?? '');
    return response;
  }

  private async camera(request: PermissionRequest): Promise<void> {
    try {
      if (this.controller.getUrl() === SCANNER_URL &&
        request.getAccessibleResource().includes(ProtectedResourceType.VIDEO_CAPTURE)) {
        const result = await abilityAccessCtrl.createAtManager().requestPermissionsFromUser(
          this.context(), ['ohos.permission.CAMERA'],
        );
        if (result.authResults[0] === 0 && this.controller.getUrl() === SCANNER_URL) {
          request.grant([ProtectedResourceType.VIDEO_CAPTURE]);
          return;
        }
      }
    } catch (error) {
      // Returning a rejection lets the scanner offer image import and paste.
    }
    request.deny();
  }

  build() {
    Column() {
      Web({src:SCANNER_URL, controller:this.controller})
      .javaScriptAccess(true)
      .cacheMode(CacheMode.None)
      .fileAccess(false)
      .onShowFileSelector(() => false)
      .onControllerAttached(() => {
        this.controller.registerJavaScriptProxy(this.bridge,'qdlPairing',[],['submit','shared','offline','back']);
      })
      .onLoadIntercept((event) => event.data.isMainFrame() && event.data.getRequestUrl() !== SCANNER_URL)
      .onInterceptRequest((event) => this.localOnly(event))
      .onPermissionRequest((event) => {
        if (event) this.camera(event.request);
      })
      .width('100%')
      .height('100%')
    }
    .width('100%')
    .height('100%')
  }

  onBackPress(): boolean { return this.busy; }
}
