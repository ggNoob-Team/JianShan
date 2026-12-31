"use strict";

(() => {
  const scanner = document.querySelector("#scanner");
  const video = document.querySelector("video");
  const scan = document.querySelector("#scan");
  const scanLabel = document.querySelector("#scan-label");
  const result = document.querySelector("#result");
  const address = document.querySelector("#address");
  const image = document.querySelector("#image");
  const manual = document.querySelector("#manual");
  const status = document.querySelector("#status");
  const connect = document.querySelector("#connect");
  let pairing;
  let submitting = false;
  let scanning = false;
  let timer;
  // A permission prompt, a decode or a clipboard read can finish after cancellation.
  let revision = 0;

  function message(text, error = false) {
    status.textContent = text;
    status.classList.toggle("error", error);
  }

  function release(stream) {
    stream?.getTracks().forEach((track) => track.stop());
  }

  function reset() {
    revision++;
    clearTimeout(timer);
    scanning = false;
    release(video.srcObject);
    video.srcObject = null;
    scanner.classList.remove("live");
    scanLabel.textContent = "开启相机扫码";
    scan.hidden = false;
    manual.value = "";
    manual.hidden = true;
    pairing = null;
    address.textContent = "";
    result.hidden = true;
    connect.disabled = true;
    message("请仅与信任的开发服务器配对");
    return revision;
  }

  function readPairing(text) {
    if (submitting) return;
    reset();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      message("未读到配对 JSON，请重新扫码或粘贴完整内容。", true);
      return;
    }
    if (data?.kind !== "qdl-harmony-dev-v1") {
      message("这不是鸿蒙 Dev 配对信息，请检查来源。", true);
      return;
    }
    const { kind, ip, port, accessToken, ca, pin } = data;
    const validIp =
      typeof ip === "string" &&
      /^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip) &&
      ip !== "0.0.0.0" &&
      ip.split(".").every((part) => String(Number(part)) === part && Number(part) <= 255);
    if (
      !validIp ||
      !Number.isInteger(port) ||
      port < 1024 ||
      port > 65535 ||
      ![accessToken, ca, pin].every((value) => typeof value === "string" && value.trim())
    ) {
      message("配对信息不完整或地址无效，请重新获取配对码。", true);
      return;
    }
    pairing = { kind, ip, port, accessToken, ca, pin };
    address.textContent = `${ip}:${port}`;
    scan.hidden = true;
    result.hidden = false;
    connect.disabled = false;
    message(`请核对地址，点击「连接」后确认配对`);
  }

  let detector;
  try {
    detector = new window.BarcodeDetector({ formats: ["qr_code"] });
  } catch {
    // Some WebViews expose BarcodeDetector without QR support.
  }
  // ZXing defaults to a CDN. Resolve the reader relative to the local ArkWeb page.
  window.ZXingWASM?.prepareZXingModule({ overrides: { locateFile: () => "./zxing_reader.wasm" } });

  async function decode(source, canvas, tryBoth) {
    if (detector) {
      try {
        const [code] = await detector.detect(source);
        if (code?.rawValue) return code.rawValue;
        if (!tryBoth) return null;
      } catch {
        detector = null;
      }
    }
    // Keep the sensor resolution for dense codes. Crop the camera to the center
    // of the viewfinder, but search the entire image for gallery screenshots.
    const camera = source === video;
    const width = camera ? video.videoWidth : source.width;
    const height = camera ? video.videoHeight : source.height;
    const w = camera ? Math.min(width, height) : width;
    const h = camera ? w : height;
    const scale = Math.min(1, (camera ? 1200 : 2560) / Math.max(w, h));
    if (canvas.width !== Math.round(w * scale)) canvas.width = Math.round(w * scale);
    if (canvas.height !== Math.round(h * scale)) canvas.height = Math.round(h * scale);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(
      source,
      (width - w) / 2,
      (height - h) / 2,
      w,
      h,
      0,
      0,
      canvas.width,
      canvas.height,
    );
    const [code] = await window.ZXingWASM.readBarcodes(
      ctx.getImageData(0, 0, canvas.width, canvas.height),
      {
        formats: ["QRCode"],
        textMode: "Plain",
        maxNumberOfSymbols: 1,
      },
    );
    return code?.text;
  }

  scan.addEventListener("click", async () => {
    if (scanning) {
      reset();
      return;
    }
    const id = reset();
    scanning = true;
    scanLabel.textContent = "取消开启";
    message("正在请求相机权限…");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
      });
      if (id !== revision) {
        release(stream);
        return;
      }
      video.srcObject = stream;
      stream.getVideoTracks()[0].addEventListener("ended", () => {
        if (id !== revision) return;
        reset();
        message("相机已关闭，请重新扫码。", true);
      });
      await video.play();
    } catch {
      if (id !== revision) return;
      reset();
      message("无法开启相机，请检查权限或从相册选择配对码。", true);
      return;
    }
    if (id !== revision) return;
    scanner.classList.add("live");
    scanLabel.textContent = "停止扫码";
    message("将配对码完整放入框内，保持稳定");
    const canvas = document.createElement("canvas");
    let frame = 0;
    async function tick() {
      try {
        // Also try ZXing periodically when native detection silently misses dense codes.
        const text = await decode(video, canvas, ++frame % 5 === 0);
        if (id !== revision) return;
        if (text) readPairing(text);
        else timer = setTimeout(tick, 200);
      } catch {
        if (id !== revision) return;
        reset();
        message("扫码不可用，请粘贴配对 JSON。", true);
      }
    }
    void tick();
  });

  document.querySelector("#photo").addEventListener("click", () => {
    if (scanning) reset();
    image.click();
  });
  image.addEventListener("change", async () => {
    const file = image.files[0];
    image.value = "";
    if (!file) return;
    const id = reset();
    message("正在识别图片…");
    let bitmap;
    try {
      bitmap = await createImageBitmap(file);
      if (id !== revision) return;
      const text = await decode(bitmap, document.createElement("canvas"), true);
      if (id !== revision) return;
      if (text) readPairing(text);
      else message("未识别到二维码，请选择清晰、完整的配对码。", true);
    } catch {
      if (id === revision) message("无法识别图片，请换一张或粘贴配对 JSON。", true);
    } finally {
      bitmap?.close();
    }
  });

  document.querySelector("#paste").addEventListener("click", async () => {
    const id = reset();
    message("正在读取剪贴板…");
    let text;
    try {
      text = window.paseoClipboard
        ? await new Promise((resolve) => window.paseoClipboard.readText(resolve))
        : await navigator.clipboard.readText();
    } catch {
      // ArkWeb can deny programmatic reads while still allowing a system paste.
    }
    if (id !== revision) return;
    if (text) {
      readPairing(text);
      return;
    }
    manual.hidden = false;
    manual.focus();
    message("未读取到剪贴板，请长按输入框粘贴。", true);
  });
  document.addEventListener("paste", (event) => {
    const text = event.clipboardData?.getData("text/plain");
    if (!text) return;
    event.preventDefault();
    readPairing(text);
  });
  // Some keyboards insert the clipboard contents without firing a paste event.
  manual.addEventListener("input", () => readPairing(manual.value));

  function setSubmitting(value) {
    submitting = value;
    for (const button of document.querySelectorAll("button")) button.disabled = value;
    connect.disabled = value || !pairing;
  }

  connect.addEventListener("click", () => {
    if (!pairing || submitting) return;
    setSubmitting(true);
    message("请在系统弹窗中确认配对…");
    try {
      window.qdlPairing.submit(JSON.stringify(pairing), (reason) => {
        if (!pairing || !submitting) return;
        if (!reason) {
          pairing = null;
          message("配对成功，正在返回…");
          return;
        }
        // Only surface short native user messages, never echoed payloads or exceptions.
        const safe =
          typeof reason === "string" &&
          reason.length <= 120 &&
          !/[{}]|accessToken/i.test(reason) &&
          !reason.includes(pairing.accessToken) &&
          !reason.includes(pairing.ca) &&
          !reason.includes(pairing.pin);
        setSubmitting(false);
        message(safe ? reason : "配对失败，请检查配对信息后重试。", true);
      });
    } catch {
      setSubmitting(false);
      message("无法提交配对，请从鸿蒙 Dev 重新打开。", true);
    }
  });

  function leave(action) {
    reset();
    try {
      window.qdlPairing[action]();
    } catch {
      message("无法返回，请从鸿蒙 Dev 重新打开。", true);
    }
  }

  document.querySelector("#back").addEventListener("click", () => leave("back"));
  document.querySelector("#shared").addEventListener("click", () => leave("shared"));
  document.querySelector("#offline").addEventListener("click", () => leave("offline"));
  document.querySelector("#clear").addEventListener("click", reset);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && scanning) reset();
  });
  window.addEventListener("pagehide", reset);
  reset();
})();
