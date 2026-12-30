"use strict";
// Keep the credential in the file input only. Every write rechecks with Huawei on the server.
function setupHarmony() {
  const fields = $("accountFields"),
    file = $("credentials"),
    app = $("appId"),
    groups = $("testGroup"),
    save = $("saveAccount"),
    check = $("checkAccount");
  let saved;
  let verifiedApp;
  let working = false;
  function controls() {
    const external = saved?.revision === "external";
    fields.disabled = working || !saved;
    file.disabled = app.disabled = external;
    groups.disabled = external || !verifiedApp || groups.options.length < 2;
    save.disabled = working || groups.disabled || !groups.value;
    $("resetAccount").disabled = working;
    $("removeAccount").hidden = !saved?.configured || external;
    $("removeAccount").disabled = working;
  }
  function invalidate() {
    verifiedApp = null;
    groups.replaceChildren(new Option("验证账号后选择", ""));
    $("verified").textContent = "";
    $("notice").textContent = "";
    error("");
    controls();
  }
  function render(config) {
    saved = config;
    file.value = "";
    app.value = config.appId ?? "";
    $("accountBadge").textContent = config.configured ? "已配置" : "未配置";
    $("accountBadge").className = `status ${config.configured ? "success" : "review"}`;
    $("savedApp").textContent = config.appId ?? "—";
    $("savedKey").textContent = config.keyId ?? "—";
    $("savedAccount").textContent = config.serviceAccount ?? "—";
    $("savedGroup").textContent = config.groupName ?? config.groupId ?? "—";
    $("savedAt").textContent = config.verifiedAt ? time(config.verifiedAt) : "—";
    $("fileHint").textContent = config.configured
      ? "留空可复用当前凭证。选择新文件并保存后才会更换账号。"
      : "请选择华为下载的服务账号 JSON，无需华为个人账号密码。";
    if (config.revision === "external")
      $("fileHint").textContent = "当前凭证由服务器文件管理，只能验证，不能在线修改。";
    save.textContent = config.configured ? "更新配置" : "保存配置";
    invalidate();
  }
  async function requestFields() {
    const payload = { revision: saved.revision };
    const selectedFile = file.files[0];
    if (selectedFile) {
      if (selectedFile.size > 65536) throw new Error("文件过大，请选择华为提供的 private.json。");
      try {
        const { key_id, sub_account, private_key } = JSON.parse(await selectedFile.text());
        payload.account = { key_id, sub_account, private_key };
      } catch {
        throw new Error("凭证文件无法解析，请检查是否为有效的 JSON 文件。");
      }
    } else if (!saved.configured) throw new Error("请先选择华为 Service Account 凭证文件。");
    if (app.value) payload.appId = app.value;
    if (new Blob([JSON.stringify(payload)]).size > 7600)
      throw new Error("凭证字段过长，请使用华为原始凭证。");
    return payload;
  }
  async function run(button, prompt, action) {
    if (working) return;
    working = true;
    controls();
    error("");
    $("notice").textContent = "";
    const labelText = button.textContent;
    button.textContent = prompt;
    try {
      await action();
    } catch (e) {
      error(e.message);
    } finally {
      if (button.textContent === prompt) button.textContent = labelText;
      working = false;
      controls();
    }
  }
  function loadAccount() {
    return run($("resetAccount"), "读取中…", async () => render(await api("harmony/status")));
  }
  check.addEventListener("click", () => {
    invalidate();
    if (!app.reportValidity()) return;
    void run(check, "正在验证…", async () => {
      const result = await api("harmony/check", await requestFields());
      verifiedApp = result.appId;
      app.value = result.appId;
      groups.replaceChildren(new Option("请选择外部测试群组", ""));
      for (const group of result.groups)
        groups.add(new Option(`${group.groupName} · ${group.groupId}`, group.groupId));
      if (
        !file.files.length &&
        saved.groupId &&
        result.groups.some((g) => g.groupId === saved.groupId)
      )
        groups.value = saved.groupId;
      $("verified").textContent =
        `查询验证通过 · ${result.serviceAccount} · App ID ${result.appId} · ${result.groups.length} 个外部群组`;
      if (!result.groups.length)
        error("没有可用的外部群组。请在华为开发者中心创建群组后重新验证。");
    });
  });
  file.addEventListener("change", invalidate);
  app.addEventListener("input", invalidate);
  groups.addEventListener("change", controls);
  $("harmonyForm").addEventListener("submit", (event) => {
    event.preventDefault();
    if (save.disabled || app.value !== verifiedApp) return;
    void run(save, "正在复核并保存…", async () => {
      const input = await requestFields();
      input.groupId = groups.value;
      render(await api("harmony/save", input));
      $("notice").textContent = "配置已验证并保存。可返回发布管理重新预检。";
    });
  });
  $("resetAccount").addEventListener("click", loadAccount);
  $("removeAccount").addEventListener("click", () => {
    formDialog(
      "移除鸿蒙服务账号",
      `<p class="warn">仅移除发布后台的配置，不撤销华为密钥。移除后将无法自动送审或跟踪审核。</p><label>输入 App ID ${escapeText(saved.appId)} 确认<input name="confirm" required autocomplete="off"></label>`,
      "确认移除",
      async ({ confirm }) => {
        const config = await api("harmony/remove", { revision: saved.revision, confirm });
        $("dialog").close();
        render(config);
        $("notice").textContent = "已移除本机鸿蒙服务账号，签名配置不受影响。";
      },
    );
  });
  $("close").addEventListener("click", () => $("dialog").close());
  $("logout").addEventListener("click", async () => {
    await api("logout", {});
    location.replace("./");
  });
  window.addEventListener("pagehide", () => {
    file.value = "";
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) location.reload();
  });
  void loadAccount();
}
setupHarmony();

function setupSigning() {
  const form = $("signForm");
  const save = $("saveSign");
  let current;
  let uploadId;
  const extraFields = ["keystorePwd", "keyAlias", "keyPwd"];
  function clearExtra() {
    uploadId = undefined;
    $("signExtra").hidden = true;
    for (const name of extraFields) {
      const field = $(name);
      field.value = "";
      field.disabled = true;
      field.required = false;
      field.parentElement.hidden = true;
    }
    message("");
    if (current) save.textContent = current.revision ? "自动验证并替换" : "自动验证并保存";
  }
  function reveal(name) {
    const field = $(name);
    $("signExtra").hidden = false;
    field.parentElement.hidden = false;
    field.disabled = false;
    field.required = true;
    field.value = "";
    field.focus();
    save.textContent = "继续验证并保存";
  }
  form.addEventListener("reset", clearExtra);
  for (const id of ["p12", "cer", "p7b"]) $(id).addEventListener("change", clearExtra);
  function tab() {
    const signing = location.hash === "#signing";
    $("accountPanel").hidden = signing;
    $("signPanel").hidden = !signing;
    $(signing ? "signLink" : "accountLink").setAttribute("aria-current", "page");
    $(signing ? "accountLink" : "signLink").removeAttribute("aria-current");
    if (!signing) form.reset();
  }
  function message(text, bad = false) {
    $("signMessage").className = bad ? "bad" : "good";
    $("signMessage").textContent = text;
  }
  function render(config) {
    current = config;
    form.reset();
    $("signFields").disabled = save.disabled = false;
    $("removeSign").hidden = !config.revision;
    $("signBadge").className = `status ${config.configured ? "success" : "review"}`;
    const missing = config.revision ? "已过期" : "未配置";
    $("signBadge").textContent = $("signFlag").textContent = config.configured ? "已配置" : missing;
    $("signDate").textContent = config.verifiedAt ? time(config.verifiedAt) : "—";
    $("expires").textContent = config.expiresAt ? time(config.expiresAt) : "—";
    $("fingerprint").textContent = config.fingerprint ?? "—";
  }
  async function readFile(ext) {
    const file = $(ext).files[0];
    if (!file?.name.toLowerCase().endsWith("." + ext) || !file.size || file.size > 131072)
      throw new Error(`请上传有效的 .${ext} 文件，单个文件不超过 128 KiB`);
    const bytes = new Uint8Array(await file.arrayBuffer());
    let data = "";
    for (let i = 0; i < bytes.length; i += 8192)
      data += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(data);
  }
  async function sendSigning(supplied) {
    if (uploadId) return api("harmony/signing/complete", { uploadId, ...supplied });
    const [p12, cer, p7b] = await Promise.all(["p12", "cer", "p7b"].map(readFile));
    return api("harmony/signing/save", { revision: current.revision, p12, cer, p7b });
  }
  async function checkUnconfirmed(reason) {
    // Only re-read status. The request could already have saved and consumed the upload.
    const status = await api("harmony/signing").catch(() => null);
    if (status && status.revision !== current.revision) {
      render(status);
      message(`${reason} 后台配置已变化，请核对当前签名的指纹与验证时间。`, true);
      return;
    }
    message(
      `${reason} ${status ? "签名配置暂未变化，已保留表单，请稍后重试。" : "未能确认保存结果，请先核对当前签名。"}`,
      true,
    );
  }
  async function submit() {
    const original = save.textContent;
    const supplied = Object.fromEntries(
      extraFields.filter((id) => !$(id).disabled).map((id) => [id, $(id).value]),
    );
    let needed;
    $("signFields").disabled =
      save.disabled =
      $("clearSign").disabled =
      $("removeSign").disabled =
        true;
    save.textContent = "正在核对证书、密钥与 Profile…";
    message("");
    try {
      render(await sendSigning(supplied));
      message("签名验证通过，已加密保存。返回发布管理重新勾选鸿蒙即可使用。");
    } catch (e) {
      save.textContent = original;
      if (e.unconfirmed) {
        await checkUnconfirmed(e.message);
        return;
      }
      if (e.status === 410) clearExtra();
      if (extraFields.includes(e.field) && e.uploadId) {
        needed = e.field;
        uploadId = e.uploadId;
      }
      message(e.message, true);
    } finally {
      $("signFields").disabled =
        save.disabled =
        $("clearSign").disabled =
        $("removeSign").disabled =
          false;
      if (needed) reveal(needed);
    }
  }
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!current || save.disabled) return;
    if (!current.revision) {
      void submit();
      return;
    }
    formDialog(
      "替换当前发布签名",
      '<p class="warn">验证新文件通过后才会替换现有签名。请确认已备份原文件。</p>',
      "验证并替换",
      async () => {
        $("dialog").close();
        await submit();
      },
    );
  });
  $("removeSign").addEventListener("click", () =>
    formDialog(
      "移除鸿蒙签名",
      '<p class="warn">不会删除服务账号。移除后只能打未签名 HAP。</p><label>输入 sh.paseo.app 确认<input name="confirm" required autocomplete="off"></label>',
      "确认移除",
      async ({ confirm }) => {
        render(await api("harmony/signing/remove", { revision: current.revision, confirm }));
        $("dialog").close();
        message("已移除服务器保存的签名。");
      },
    ),
  );
  window.addEventListener("hashchange", tab);
  window.addEventListener("pagehide", () => form.reset());
  tab();
  void api("harmony/signing")
    .then(render)
    .catch((e) => {
      message(e.message, true);
      $("signFlag").textContent = "读取失败";
    });
}
setupSigning();
