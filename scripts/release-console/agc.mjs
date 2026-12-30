import { constants, sign, createPrivateKey } from "node:crypto";
import { openAsBlob } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { digest } from "./github.mjs";
import { InputError, versionCode } from "./plan.mjs";

const bundle = "sh.paseo.app";
function jwt(account) {
  const now = Math.floor(Date.now() / 1000);
  const encode = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const message =
    encode({ kid: account.key_id, typ: "JWT", alg: "PS256" }) +
    "." +
    encode({
      aud: "https://oauth-login.cloud.huawei.com/oauth2/v3/token",
      iss: account.sub_account,
      iat: now,
      exp: now + 3600,
    });
  const key = createPrivateKey(account.private_key);
  if (key.asymmetricKeyType !== "rsa" || key.asymmetricKeyDetails.modulusLength < 2048)
    throw new InputError("无效的 RSA 私钥");
  const signature = sign("sha256", Buffer.from(message), {
    key,
    padding: constants.RSA_PKCS1_PSS_PADDING,
    saltLength: 32,
  });
  return message + "." + signature.toString("base64url");
}
// AppGallery takes epoch milliseconds; the calendar date is the Chinese storefront date.
export function invitationWindow(now = Date.now()) {
  const offset = 8 * 3600000;
  const local = new Date(now + offset);
  const year = local.getUTCFullYear(),
    month = local.getUTCMonth() + 2;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const day = Math.min(local.getUTCDate(), lastDay);
  return {
    startTime: Math.floor(now / 1000) * 1000,
    endTime: Date.UTC(year, month, day, 23, 59, 59) - offset,
  };
}
function apiError(method, path, code, message) {
  const safeCode = /^-?\d{1,16}$/.test(String(code)) ? String(code) : "异常状态";
  const prefix = `AGC ${method} ${path} 返回 ${safeCode}`;
  if (["203489281", "1"].includes(safeCode)) {
    // Never echo the vendor's free-form message: it can contain user-provided data.
    const fields = [
      "startTime",
      "endTime",
      "displayArea",
      "groupInfos",
      "groupId",
      "testDesc",
      "pkgId",
      "versionId",
      "needShareLink",
      "needNotify",
    ].filter((field) => String(message).includes(field));
    const hint = fields.length ? "：" + fields.join("、") : "，请检查必填项、长度及枚举值";
    return new InputError(`${prefix} · 字段校验失败${hint}`);
  }
  if (["204144806", "2"].includes(safeCode))
    return new InputError(`${prefix} · 未获授权，请检查服务账号的应用范围和角色`);
  return new InputError(`${prefix}，请核对该步骤的华为接口错误码和版本状态`);
}
export function agc(
  { account, appId, groupId, revision, drafts },
  request = fetch,
  uploadRequest = fetch,
) {
  let token;
  try {
    token = jwt(account);
  } catch {
    throw new InputError("无法读取服务账号私钥，请使用华为生成的 RSA 私钥 JSON。");
  }
  if (appId !== undefined && (typeof appId !== "string" || !/^\d{1,32}$/.test(appId)))
    throw new InputError("App ID 应为数字");
  async function api(
    path,
    { body, method = body ? "POST" : "GET", query = {}, headerId = false } = {},
  ) {
    const url = new URL("https://connect-api.cloud.huawei.com/api/" + path);
    const includeId = path !== "publish/v2/appid-list";
    url.search = new URLSearchParams({ ...(includeId && !headerId ? { appId } : {}), ...query });
    const response = await request(url, {
      method,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        ...(headerId ? { appId } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    }).catch(() => {
      throw new InputError("连接华为 AGC 失败，请检查网络；已提交的操作请先在华为后台核对。");
    });
    if (!response.ok)
      throw new InputError(`AGC ${path} HTTP ${response.status}，请检查授权及应用配置`);
    const result = await response.json().catch(() => {
      throw new InputError("华为 AGC 响应格式错误，请稍后再试。");
    });
    const code = result?.ret?.code ?? result?.rtnCode;
    if (String(code) !== "0")
      throw apiError(method, path, code, result?.ret?.msg ?? result?.rtnDesc);
    return result;
  }
  async function versions() {
    const { versionList } = await api("publish/v3/version/brief-info/list", {
      headerId: true,
      body: { packageName: bundle },
    });
    if (!Array.isArray(versionList)) throw new InputError("无法核对鸿蒙已有版本");
    return versionList;
  }
  async function groupsForApp() {
    const entries = [];
    for (let current = 1; current <= 100; current++) {
      const { groups = [], pageInfo } = await api("app-test/v1/test-group/list", {
        headerId: true,
        query: { groupType: 0, current, pageSize: 10 },
      });
      if (!Array.isArray(groups)) throw new InputError("华为未返回有效的测试群组列表");
      for (const item of groups) {
        if (item.groupType !== undefined && String(item.groupType) !== "0") continue;
        if (typeof item.groupId !== "string" || !item.groupId || typeof item.groupName !== "string")
          throw new InputError("AGC 返回了无效的群组信息");
        entries.push({ groupId: item.groupId, groupName: item.groupName });
      }
      if (
        pageInfo?.totalPage !== undefined
          ? current >= Number(pageInfo.totalPage)
          : groups.length < 10
      )
        return entries;
    }
    throw new InputError("群组列表超出查询范围，请核对华为应用");
  }
  async function discover() {
    const { appids } = await api("publish/v2/appid-list", {
      query: { packageName: bundle, packageTypes: 7 },
    });
    // The request is scoped to one bundle. Huawei's Pair.key is the display name, not the bundle.
    if (appids == null || (Array.isArray(appids) && appids.length === 0))
      throw new InputError(
        `华为未返回 ${bundle} 的 App ID，请核对开发者团队及该服务账号的应用访问范围。`,
      );
    if (
      !Array.isArray(appids) ||
      appids.some((pair) => typeof pair?.value !== "string" || !/^\d{1,32}$/.test(pair.value))
    )
      throw new InputError(`华为返回的 ${bundle} App ID 格式异常，未选择应用。`);
    const ids = new Set(appids.map((pair) => pair.value));
    if (!appId && ids.size > 1)
      throw new InputError(
        `华为返回了多个 App ID，请手动填写 ${bundle} 在华为应用信息页中的 App ID。`,
      );
    appId ??= appids[0].value;
    if (!ids.has(appId))
      throw new InputError(
        `填写的 App ID 不属于 ${bundle}。请清空 App ID 自动查询，不要填写凭证 ID 或密钥 ID。`,
      );
    await versions();
    return { appId, groups: await groupsForApp() };
  }
  // AGC only accepts this flag when creating the invitation. App-info can omit it,
  // so only trust a matching receipt from our own opt-out request when it is absent.
  const optOutKey = () => `harmony:no-self-check:${appId}`;
  function requireOptOut(versionId, info) {
    const flags = [info, info.appInfo, info.openTestInfo]
      .map((v) => v?.onshelfSelfDetect)
      .filter((v) => v !== undefined);
    const disabled = flags.length
      ? flags.every((v) => v === 0 || v === "0")
      : drafts?.get(optOutKey()) === versionId;
    if (!disabled)
      throw new InputError("无法确认此 AGC 草稿已关闭上架自检，请在华为后台核对。未自动提交。");
  }
  async function findDraft(list, tag) {
    const candidates = list.filter((v) => v.releaseType === 6 && v.testType === 3 && v.state === 7);
    if (!candidates.length) return null;
    if (candidates.length !== 1)
      throw new InputError("AGC 有多个待提交的邀请测试草稿，请先在华为后台核对。");
    const { versionId } = candidates[0];
    if (typeof versionId !== "string" || !/^\d{1,32}$/.test(versionId))
      throw new InputError("AGC 草稿编号异常");
    const info = await api("publish/v3/app-info", {
      query: { releaseType: 6, versionId },
    });
    const { appInfo, openTestInfo } = info;
    if (
      appInfo?.versionId !== versionId ||
      appInfo.releaseState !== 7 ||
      openTestInfo?.testDesc !== `QianDaoLake ${tag}` ||
      appInfo.versionNumber ||
      candidates[0].packageList?.length
    )
      throw new InputError(
        "AGC 已有其他版本或已关联软件包的草稿，请先在华为后台核对，不会覆盖或重复创建。",
      );
    requireOptOut(versionId, info);
    const groups = openTestInfo.testTaskInfo?.groupInfos ?? [];
    if (groups.some((g) => Number(g.bind) === 1 && g.groupId !== groupId))
      throw new InputError("该草稿已绑定其他测试群组，不会替换。");
    return versionId;
  }
  async function check(tag) {
    const list = await versions();
    const code = versionCode(tag);
    if (list.some((v) => v.packageList?.some((p) => Number(p.versionCode) >= code)))
      throw new InputError("鸿蒙已存在相同或更高的版本，请提高版本号");
    const group = (await groupsForApp()).find((g) => g.groupId === groupId);
    if (!group)
      throw new InputError("AGC 原邀请测试群组不可用，请在「鸿蒙发布配置」重新选择群组。");
    const draftVersionId = await findDraft(list, tag);
    return { appId, ...group, revision, ...(draftVersionId ? { draftVersionId } : {}) };
  }
  async function checkApproval(task) {
    const group = await check(task.tag);
    if (
      group.groupId !== task.group?.groupId ||
      group.appId !== task.group.appId ||
      group.revision !== task.group.revision ||
      group.draftVersionId !== task.group.draftVersionId
    )
      throw new InputError("AGC 服务账号、应用、草稿或测试群组已变化，请重新预检");
    return group;
  }
  async function uploadPackage(task, path) {
    const fileName = `QianDaoLake-${task.tag.slice(1)}.app`,
      file = await openAsBlob(path);
    const { urlInfo } = await api("publish/v2/upload-url/for-obs", {
      query: {
        fileName,
        contentLength: file.size,
        sha256: await digest(path),
        chineseMainlandFlag: 1,
      },
    });
    const url = new URL(urlInfo.url);
    if (url.protocol !== "https:" || urlInfo.method !== "PUT" || !urlInfo.objectId)
      throw new InputError("AGC 未返回有效上传地址");
    const upload = await uploadRequest(url, {
      method: "PUT",
      headers: urlInfo.headers,
      body: file,
      signal: AbortSignal.timeout(600000),
      redirect: "error",
    });
    if (upload.status !== 200) throw new InputError("AGC APP 上传失败");
    return { fileName, objectId: urlInfo.objectId };
  }
  async function compilePackage(versionId, file, progress) {
    const { pkgVersion } = await api("publish/v2/test/version/pkg", {
      body: { distributeMode: 2, file },
    });
    const pkgId = pkgVersion?.[0];
    if (!pkgId) throw new InputError("AGC 软件包登记失败");
    progress(`AGC 解析软件包 ${pkgId} · 测试版本 ${versionId}`, "checking");
    for (let i = 0; ; i++) {
      const { pkgStateList } = await api("publish/v3/package/compile/status", {
        query: { pkgIds: pkgId },
      });
      const compileStatus = pkgStateList?.find((item) => item.pkgId === pkgId)?.successStatus;
      if (compileStatus === 0) break;
      if (compileStatus !== 1 || i >= 120)
        throw new InputError(`AGC 包解析失败或超时，核对测试版本 ${versionId}`);
      await wait(10000);
    }
    return pkgId;
  }
  async function submit(task, path, progress) {
    await checkApproval(task);
    const file = await uploadPackage(task, path);
    const group = await checkApproval(task);
    const testDesc = `QianDaoLake ${task.tag}`;
    const versionId =
      group.draftVersionId ??
      (
        await api("publish/v2/test/app/version", {
          body: { releaseType: 6, testType: 3, testDesc, onshelfSelfDetect: 0 },
        })
      ).versionId;
    if (!versionId) throw new InputError("AGC 未返回测试版本号，请勿重复提交");
    if (!group.draftVersionId) drafts?.put(optOutKey(), versionId);
    progress(
      `${group.draftVersionId ? "复用" : "已创建"} AGC 测试版本 ${versionId}，正在核对软件包`,
    );
    const pkgId = await compilePackage(versionId, file, progress);
    if (group.draftVersionId) await checkApproval(task);
    progress(`AGC 更新邀请测试时间、展示区域和测试群组 · ${versionId}`, "checking");
    await api("publish/v2/test/app/version", {
      method: "PUT",
      body: {
        versionId,
        pkgId,
        openTestInfo: {
          ...invitationWindow(),
          testDesc,
          testTaskInfo: {
            groupInfos: [{ groupId, groupName: group.groupName, bind: 1 }],
            displayArea: "1",
            needShareLink: 1,
            needNotify: 1,
          },
        },
      },
    });
    progress(`AGC 仅提交邀请测试审核，不开启上架自检 · ${versionId}`, "checking");
    await api("publish/v2/test/app/version/submit", { body: { versionId } });
    return { versionId, appId };
  }
  async function status(receipt, tag) {
    if (receipt.appId !== appId) throw new InputError("AGC 应用已变更");
    const version = (await versions()).find(
      (v) =>
        v.versionId === receipt.versionId &&
        v.releaseType === 6 &&
        v.testType === 3 &&
        v.packageList?.some((p) => p.versionName === tag.slice(1)),
    );
    if (!version) throw new InputError("暂未匹配 AGC 版本");
    return reviewResult(version.state);
  }
  return { discover, check, submit, status };
}
export function reviewResult(state) {
  if (state === 7) return ["review", "AGC 仍显示准备提交，尚未确认进入审核，请核对草稿"];
  if (state === 0) return ["success", "AGC 已核实邀请测试生效"];
  if ([1, 8, 13].includes(state)) return ["failure", "AGC 审核未通过，请在开发者中心查看原因"];
  if ([2, 10, 11].includes(state)) return ["cancelled", "AGC 已停止或撤销测试"];
  return [
    "review",
    state === 3 ? "AGC 审核已通过，等待生效" : `AGC 已提交，等待审核结果（状态 ${state}）`,
  ];
}
