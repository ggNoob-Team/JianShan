// Private Metro uses ws, the shared renderer uses wss. Only the exact shell
// /hot endpoint goes through ArkTS; daemon connections retain their Web API.
(() => {
  const NativeSocket = window.WebSocket;
  const bridge = window.qdlHot;
  if (!bridge) return;
  const endpoints = new Set([`ws://${location.host}/hot`, `wss://${location.host}/hot`]);
  let current;
  class HotSocket extends EventTarget {
    constructor(url) {
      super();
      this.id = crypto.randomUUID();
      this.readyState = NativeSocket.CONNECTING;
      this.url = url;
      current?.close();
      fragments = [];
      current = this;
      bridge.open(this.id);
    }
    send(data) {
      if (this.readyState === NativeSocket.OPEN) bridge.send(this.id, data);
    }
    close() {
      if (this.readyState >= NativeSocket.CLOSING) return;
      this.readyState = NativeSocket.CLOSING;
      bridge.close(this.id);
    }
  }
  let fragments = [];
  window.__qdlHotEvent = (id, type, data) => {
    if (!current || current.id !== id) return;
    if (type === "part") {
      fragments.push(data);
      return;
    }
    if (type === "open") current.readyState = NativeSocket.OPEN;
    if (type === "close") current.readyState = NativeSocket.CLOSED;
    let event;
    if (type === "message") {
      event = new MessageEvent(type, { data: fragments.join("") + data });
    } else if (type === "close") {
      event = new CloseEvent(type, { code: 1006 });
    } else {
      event = new Event(type);
    }
    fragments = [];
    current.dispatchEvent(event);
    current[`on${type}`]?.(event);
  };
  window.WebSocket = new Proxy(NativeSocket, {
    construct(target, args) {
      const url = String(args[0]);
      return endpoints.has(url) ? new HotSocket(url) : Reflect.construct(target, args);
    },
  });
  window.addEventListener("pagehide", () => current?.close());
})();
