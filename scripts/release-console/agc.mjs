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
export function agc({ account, appId, groupId, revision }, request = fetch) {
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
      throw new InputError(
        `AGC ${path} 返回 ${/^-?\d{1,16}$/.test(String(code)) ? code : "异常状态"}，请核对服务账号权限和应用配置`,
      );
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
  async function check(tag) {
    const list = await versions();
    const code = versionCode(tag);
    if (list.some((v) => v.packageList?.some((p) => Number(p.versionCode) >= code)))
      throw new InputError("鸿蒙已存在相同或更高的版本，请提高版本号");
    const group = (await groupsForApp()).find((g) => g.groupId === groupId);
    if (!group)
      throw new InputError("AGC 原邀请测试群组不可用，请在「鸿蒙账号配置」重新选择群组。");
    return { appId, ...group, revision };
  }
  async function submit(task, path, progress) {
    const group = await check(task.tag);
    if (
      group.groupId !== task.group?.groupId ||
      group.appId !== task.group.appId ||
      group.revision !== task.group.revision
    )
      throw new InputError("AGC 服务账号、应用或测试群组已变化，请重新预检");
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
    const upload = await fetch(url, {
      method: "PUT",
      headers: urlInfo.headers,
      body: file,
      signal: AbortSignal.timeout(600000),
      redirect: "error",
    });
    if (upload.status !== 200) throw new InputError("AGC APP 上传失败");
    const testDesc = `QianDaoLake ${task.tag}`;
    const { versionId } = await api("publish/v2/test/app/version", {
      body: { releaseType: 6, testType: 3, testDesc },
    });
    if (!versionId) throw new InputError("AGC 未返回测试版本号，请勿重复提交");
    progress(`已创建 AGC 测试版本 ${versionId}，正在核对软件包`);
    const { pkgVersion } = await api("publish/v2/test/version/pkg", {
      body: { distributeMode: 2, file: { fileName, objectId: urlInfo.objectId } },
    });
    const pkgId = pkgVersion?.[0];
    if (!pkgId) throw new InputError("AGC 软件包登记失败");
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
    await api("publish/v2/test/app/version", {
      method: "PUT",
      body: {
        versionId,
        pkgId,
        openTestInfo: {
          testDesc,
          testTaskInfo: { groupInfos: [{ groupId, groupName: group.groupName, bind: 1 }] },
        },
      },
    });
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
  if (state === 0) return ["success", "AGC 已核实邀请测试生效"];
  if ([1, 8, 13].includes(state)) return ["failure", "AGC 审核未通过，请在开发者中心查看原因"];
  if ([2, 10, 11].includes(state)) return ["cancelled", "AGC 已停止或撤销测试"];
  return [
    "review",
    state === 3 ? "AGC 审核已通过，等待生效" : `AGC 已提交，等待审核结果（状态 ${state}）`,
  ];
}
