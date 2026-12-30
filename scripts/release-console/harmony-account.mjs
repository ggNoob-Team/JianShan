import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { agc } from "./agc.mjs";
import { InputError } from "./plan.mjs";

const setting = "harmony:account";
const aad = Buffer.from("qdl-release:harmony:v1");

export function seal(value, key, context = aad) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(context);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64");
}
export function unseal(value, key, context = aad) {
  try {
    const bytes = Buffer.from(value, "base64");
    const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    decipher.setAAD(context);
    decipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(
      Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8"),
    );
  } catch {
    throw new InputError("无法解密已保存的鸿蒙配置，请恢复原服务密钥，勿重新生成。");
  }
}
function serviceAccount(input) {
  const { key_id, sub_account, private_key } = input ?? {};
  if (
    ![key_id, sub_account].every(
      (value) => typeof value === "string" && /^[a-zA-Z0-9._-]{1,128}$/.test(value),
    ) ||
    typeof private_key !== "string"
  )
    throw new InputError(
      "请上传华为 Service Account 的 private.json，需包含 key_id、sub_account 和 private_key。",
    );
  return { key_id, sub_account, private_key };
}
function mask(id) {
  return `••••${id.length > 4 ? id.slice(-4) : ""}`;
}
function identity(account) {
  return { keyId: mask(account.key_id), serviceAccount: mask(account.sub_account) };
}
function describe(config) {
  if (!config) return { configured: false, revision: null };
  const { account, appId, groupId, groupName, revision, verifiedAt } = config;
  return {
    configured: true,
    ...identity(account),
    appId,
    groupId,
    groupName,
    revision,
    verifiedAt,
  };
}
export function hostHarmonyOptions() {
  const dir = process.env.CREDENTIALS_DIRECTORY;
  const key = dir ? readFileSync(join(dir, "harmony.key")) : null;
  const fallback = dir && join(dir, "harmony-local.json");
  const localSigning =
    fallback && existsSync(fallback) ? JSON.parse(readFileSync(fallback, "utf8")) : undefined;
  const root = "/etc/qdl-release";
  if (!existsSync(join(root, "agc-private.json"))) return { key, localSigning };
  // Retain operator-managed files as read-only. A UI reset must never reactivate a different key.
  const settings = JSON.parse(readFileSync(join(root, "harmony.json"), "utf8"));
  const account = serviceAccount(JSON.parse(readFileSync(join(root, "agc-private.json"), "utf8")));
  return {
    key,
    localSigning,
    external: {
      account,
      appId: settings.appId,
      groupId: settings.groupId,
      revision: "external",
      verifiedAt: null,
      groupName: null,
    },
  };
}
export function harmonyAccount({ get, put, busy }, options = {}) {
  function current() {
    const value = get(setting);
    return value ? unseal(value, options.key) : options.external;
  }
  function status() {
    return describe(current());
  }
  function ensureRevision(revision) {
    const config = current();
    if (revision !== (config?.revision ?? null))
      throw new InputError("鸿蒙配置已变化，请刷新后重试");
    return config;
  }
  function writable(revision) {
    ensureRevision(revision);
    if (options.external) throw new InputError("此账号由服务器配置文件管理，无法在线修改");
    if (options.key?.length !== 32) throw new InputError("服务器未配置鸿蒙凭证加密密钥，未保存");
    if (busy()) throw new InputError("正在准备发布或上传鸿蒙版本，请稍后再修改配置。");
  }
  async function validate(input) {
    const saved = ensureRevision(input.revision);
    const account = serviceAccount(input.account === undefined ? saved?.account : input.account);
    const appId = input.appId;
    const candidate = agc({ account, appId }, options.request);
    const details = await candidate.discover();
    return { account, details };
  }
  async function check(input) {
    const { account, details } = await validate(input);
    return { ...identity(account), ...details };
  }
  async function save(input, stillLogged = () => true) {
    writable(input.revision);
    const { account, details } = await validate(input);
    const group = details.groups.find((g) => g.groupId === input.groupId);
    if (!group || details.appId !== input.appId)
      throw new InputError("请选择已验证的应用和外部邀请测试群组。");
    // Recheck after the network calls; another tab may have rotated the credential.
    if (!stillLogged()) throw new InputError("登录已过期，请重新登录后再保存");
    writable(input.revision);
    const next = {
      account,
      appId: details.appId,
      ...group,
      revision: randomUUID(),
      verifiedAt: Date.now(),
    };
    put(setting, seal(next, options.key));
    return describe(next);
  }
  function remove({ revision, confirm }) {
    writable(revision);
    const saved = current();
    if (!saved || confirm !== saved.appId) throw new InputError("请输入当前 App ID 确认移除");
    put(setting, "");
    return status();
  }
  function client() {
    const saved = current();
    if (!saved)
      throw new InputError(
        "AGC 未授权：请先在「鸿蒙发布配置」导入华为 Service Account 并选择邀请测试群组。",
      );
    return agc({ ...saved, drafts: { get, put } }, options.request);
  }
  return { status, check, save, remove, client };
}
