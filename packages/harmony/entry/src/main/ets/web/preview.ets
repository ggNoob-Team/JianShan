import web_webview from "@ohos.web.webview";

// Both editions use the same Web origin. Only the Dev build provides a
// renderer source other than the bundled files.
export interface Preview {
  update(): boolean;
  attach(controller: web_webview.WebviewController): void;
  intercept(event: OnInterceptRequestEvent): WebResourceResponse | null;
  reload(): void;
  stop(): void;
}
