import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID, X509Certificate } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { seal, unseal } from "./harmony-account.mjs";
import { InputError } from "./plan.mjs";

const execute = promisify(execFile);
const context = Buffer.from("qdl-release:signing:v1");
const setting = "harmony:signing";
const bundle = "sh.paseo.app";
const jar = process.env.HAP_SIGN_TOOL || "/opt/qdl-release/hap-sign-tool.jar";
const extensions = ["p12", "cer", "p7b"];
const keyInspector = fileURLToPath(new URL("./HarmonyKey.java", import.meta.url));
export class SigningFieldError extends InputError {
  constructor(field, message) {
    super(message);
    this.field = field;
  }
}
// Only keep the files for a follow-up. Passwords supplied by the browser are never
// part of a pending upload. A new login or a different tab cannot complete it by accident.
export function signingUploads() {
  const pending = new Map();
  const key = randomBytes(32);
  const fields = new Set(["uploadId", "keyAlias", "keystorePwd", "keyPwd"]);
  function drop(id) {
    clearTimeout(pending.get(id)?.timer);
    pending.delete(id);
  }
  function clear() {
    for (const id of pending.keys()) drop(id);
  }
  function keep(id, { p12, cer, p7b, revision }) {
    drop(id);
    if (pending.size >= 8) drop(pending.keys().next().value);
    const uploadId = randomUUID();
    const files = seal({ p12, cer, p7b, revision }, key, Buffer.from(uploadId));
    const duration = 10 * 60 * 1000;
    const timer = setTimeout(drop, duration, id);
    timer.unref();
    pending.set(id, { uploadId, files, timer, expiresAt: Date.now() + duration });
    return uploadId;
  }
  function resume(id, input) {
    const item = pending.get(id);
    if (!item || item.uploadId !== input.uploadId || item.expiresAt <= Date.now()) return null;
    if (Object.keys(input).some((name) => !fields.has(name)))
      throw new InputError("补充信息时不能替换签名文件或版本。");
    const { keyAlias, keyPwd, keystorePwd } = input;
    return {
      ...unseal(item.files, key, Buffer.from(item.uploadId)),
      keyAlias,
      keyPwd,
      keystorePwd,
    };
  }
  return { keep, resume, drop, clear };
}
function validField(value) {
  return (
    typeof value === "string" &&
    value.length <= 256 &&
    !/[\r\n]/.test(value) &&
    !value.includes("\0")
  );
}
function uploadedFiles(input) {
  const files = {};
  for (const ext of extensions) {
    const data = input[ext];
    if (
      typeof data !== "string" ||
      !data.length ||
      data.length > 174764 ||
      Buffer.from(data, "base64").toString("base64") !== data ||
      Buffer.byteLength(data, "base64") > 131072
    )
      throw new InputError(`请上传有效的 .${ext} 文件（不超过 128 KiB）`);
    files[ext] = data;
  }
  return files;
}
function parse(input, previous, localSigning) {
  const files = uploadedFiles(input);
  // A matching certificate or filename alone must never authorize use of a saved password.
  const sha256 = createHash("sha256").update(files.p12, "base64").digest("hex");
  let known;
  if (previous?.p12 === files.p12) known = previous;
  else if (localSigning?.sha256 === sha256) known = localSigning;
  const keyAlias = input.keyAlias ?? known?.keyAlias ?? "";
  const keystorePwd = input.keystorePwd ?? known?.keystorePwd ?? "";
  const reuseKey = input.keystorePwd === undefined && keyAlias === known?.keyAlias;
  const keyPwd = input.keyPwd ?? (reuseKey ? known?.keyPwd : undefined) ?? keystorePwd;
  if (![keyAlias, keystorePwd, keyPwd].every(validField))
    throw new InputError("密钥别名或密码格式错误。");
  return { ...files, keyAlias, keystorePwd, keyPwd };
}
function credentials(material) {
  return [
    "-keyAlias",
    material.keyAlias,
    ...(material.keyPwd ? ["-keyPwd", material.keyPwd] : []),
    ...(material.keystorePwd ? ["-keystorePwd", material.keystorePwd] : []),
    "-keystoreFile",
    "release.p12",
  ];
}
// Resolve the matching private-key entry before passing its alias to the SDK. The .p12
// can contain the CSR's self-signed certificate rather than the issued release certificate.
async function resolveKey(dir, material, leaf) {
  const path = join(dir, "key-input");
  const publicKey = leaf.publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const fields = [material.keystorePwd, material.keyPwd, material.keyAlias, publicKey];
  await writeFile(path, fields.join("\n") + "\n", { mode: 0o600, flag: "wx" });
  let reply;
  try {
    const { stdout } = await execute("java", ["-Xmx128m", keyInspector], {
      cwd: dir,
      timeout: 20000,
      killSignal: "SIGKILL",
      maxBuffer: 8192,
    });
    reply = stdout.trim();
  } catch {
    throw new InputError("无法读取密钥库，请检查 .p12 文件与服务器 JDK。");
  } finally {
    await rm(path, { force: true });
  }
  switch (reply) {
    case "store":
      throw new SigningFieldError(
        "keystorePwd",
        material.keystorePwd
          ? "密钥库密码未通过验证，请重新填写。"
          : "此 .p12 需要密钥库密码，请填写后继续。",
      );
    case "alias":
      throw new SigningFieldError(
        "keyAlias",
        "无法唯一确定密钥别名，请填写与发布证书匹配的 Key alias。",
      );
    case "key":
      throw new SigningFieldError(
        "keyPwd",
        "已打开密钥库，但密钥密码未通过验证。请填写该密钥的密码。",
      );
    case "mismatch":
      throw new InputError(".p12 中没有与发布证书匹配的私钥，请找回生成原 CSR 的密钥库。");
  }
  if (!reply.startsWith("ok:")) throw new InputError("无法解析 .p12，请检查密钥库文件是否完整。");
  const alias = Buffer.from(reply.slice(3), "base64").toString("utf8");
  if (!alias || !validField(alias)) throw new InputError("密钥库中的别名格式不受支持。");
  material.keyAlias = alias;
}
// The build runs untrusted project scripts as a different OS user. Signing material stays
// with the manager, in a private, short-lived directory, never inside the build checkout.
async function withFiles(material, action) {
  // PrivateTmp removes residual key files even after an abrupt service stop.
  const dir = await mkdtemp("/tmp/qdl-sign-");
  try {
    for (const ext of extensions)
      await writeFile(join(dir, "release." + ext), Buffer.from(material[ext], "base64"), {
        mode: 0o600,
        flag: "wx",
      });
    async function tool(args, message) {
      const file = join(dir, "args");
      await writeFile(
        file,
        ["-Xmx384m", "-jar", jar, ...args].map((v) => JSON.stringify(v)).join("\n"),
        { mode: 0o600 },
      );
      try {
        await execute("java", ["@" + file], {
          cwd: dir,
          timeout: 90000,
          killSignal: "SIGKILL",
          maxBuffer: 1024 * 1024,
        });
      } catch {
        throw new InputError(message);
      } finally {
        await rm(file, { force: true });
      }
    }
    return await action({ dir, tool });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
function profileInfo(result, chain) {
  const data = result?.content;
  const info = data?.["bundle-info"];
  if (
    !result?.verifiedPassed ||
    data?.type !== "release" ||
    data["app-distribution-type"] !== "app_gallery" ||
    info?.["bundle-name"] !== bundle
  )
    throw new InputError(
      "请使用 sh.paseo.app 的 AppGallery 发布 Profile，不接受调试或其他应用的文件。",
    );
  const leaf = new X509Certificate(info["distribution-certificate"]);
  const certs =
    chain.toString().match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) ?? [];
  const certificates = certs.map((pem) => new X509Certificate(pem));
  if (!certificates.some((c) => c.raw.equals(leaf.raw)))
    throw new InputError("发布证书与 Profile 中的证书不匹配，请下载同一套 .cer 和 .p7b。");
  const issuer = certificates.find((c) => c.ca && leaf.checkIssued(c) && leaf.verify(c.publicKey));
  if (
    !issuer ||
    !certificates.some((c) => c.ca && issuer.checkIssued(c) && issuer.verify(c.publicKey))
  )
    throw new InputError("请上传含完整证书链的发布证书 .cer。");
  const start = Math.max(
    data.validity?.["not-before"] * 1000,
    ...certificates.map((c) => Date.parse(c.validFrom)),
  );
  const expiresAt = Math.min(
    data.validity?.["not-after"] * 1000,
    ...certificates.map((c) => Date.parse(c.validTo)),
  );
  if (!(start <= Date.now() && expiresAt > Date.now()))
    throw new InputError("证书或 Profile 未生效或已过期。");
  const signAlg = { ec: "SHA256withECDSA", rsa: "SHA256withRSA" }[leaf.publicKey.asymmetricKeyType];
  if (!signAlg) throw new InputError("不支持的签名算法，请使用华为签发的发布证书");
  return { leaf, expiresAt, signAlg };
}
export async function validateSigning(material) {
  return withFiles(material, async ({ dir, tool }) => {
    await tool(
      ["verify-profile", "-inFile", "release.p7b", "-outFile", "verified.json"],
      "发布 Profile 无效，请检查 .p7b 文件及服务器签名工具。",
    );
    let info;
    try {
      info = profileInfo(
        JSON.parse(await readFile(join(dir, "verified.json"), "utf8")),
        Buffer.from(material.cer, "base64"),
      );
    } catch (e) {
      if (e instanceof InputError) throw e;
      throw new InputError("无法解析发布证书或 Profile，请上传原始文件。");
    }
    const { leaf, expiresAt, signAlg } = info;
    await resolveKey(dir, material, leaf);
    // A PKCS#12 may still hold its original self-signed certificate. Match the key via a
    // disposable CSR, not the subject/serial number of the original certificate.
    await tool(
      [
        "generate-csr",
        ...credentials(material),
        "-subject",
        "CN=QDL signing check",
        "-signAlg",
        signAlg,
        "-outFile",
        "check.csr",
      ],
      "密钥库已读取，但 SDK 无法生成验证请求，请检查密钥格式。",
    );
    const { stdout } = await execute(
      "openssl",
      ["req", "-in", "check.csr", "-noout", "-pubkey", "-verify"],
      { cwd: dir, timeout: 5000 },
    ).catch(() => {
      throw new InputError("未能核对签名公钥，请检查密钥库与签名工具。");
    });
    if (stdout.trim() !== leaf.publicKey.export({ type: "spki", format: "pem" }).trim())
      throw new InputError(".p12 与发布证书公钥不匹配，请找回生成原 CSR 的密钥库。");
    return { expiresAt, signAlg, fingerprint: leaf.fingerprint256 };
  });
}
async function signApp(config, dir, progress) {
  const path = join(dir, "signed.app");
  await withFiles(config.material, async ({ dir: scratch, tool }) => {
    progress("鸿蒙 · 使用已上传的发布证书签名", "running");
    await tool(
      [
        "sign-app",
        "-mode",
        "localSign",
        "-signAlg",
        config.signAlg,
        ...credentials(config.material),
        "-appCertFile",
        "release.cer",
        "-profileFile",
        "release.p7b",
        "-inFile",
        join(dir, "unsigned.app"),
        "-outFile",
        path,
      ],
      "鸿蒙 APP 签名失败，请检查发布证书、Profile 和密钥库。",
    );
    progress("鸿蒙 · 核验 APP 签名及 Profile", "checking");
    await tool(
      ["verify-app", "-inFile", path, "-outCertChain", "chain.cer", "-outProfile", "actual.p7b"],
      "鸿蒙 APP 验签失败，未送审。",
    );
    if (
      !(await readFile(join(scratch, "actual.p7b"))).equals(
        Buffer.from(config.material.p7b, "base64"),
      )
    )
      throw new InputError("鸿蒙签名 Profile 不匹配，未送审。");
  });
  return path;
}
export function harmonySigning(
  { get, put, busy },
  { key, localSigning, verifySigning = validateSigning } = {},
) {
  function current() {
    const value = get(setting);
    return value ? unseal(value, key, context) : null;
  }
  function status() {
    const saved = current();
    if (!saved) return { configured: false, revision: null };
    const { revision, expiresAt, fingerprint, verifiedAt } = saved;
    return { configured: expiresAt > Date.now(), revision, expiresAt, fingerprint, verifiedAt };
  }
  function writable(revision) {
    if (key?.length !== 32) throw new InputError("服务器未配置鸿蒙凭证加密密钥，无法保存。");
    if (busy()) throw new InputError("正在准备版本或执行鸿蒙任务，暂不可修改签名。");
    if (status().revision !== revision) throw new InputError("签名已变化，请刷新后重试。");
  }
  let validating = false;
  async function save(input, stillLogged = () => true) {
    writable(input.revision);
    if (validating) throw new InputError("正在验证签名文件，请稍后再试。");
    const material = parse(input, current()?.material, localSigning);
    validating = true;
    try {
      const details = await verifySigning(material);
      if (!stillLogged()) throw new InputError("登录已过期，请重新登录。");
      writable(input.revision);
      put(
        setting,
        seal(
          { material, ...details, revision: randomUUID(), verifiedAt: Date.now() },
          key,
          context,
        ),
      );
      return status();
    } finally {
      validating = false;
    }
  }
  function remove({ revision, confirm }) {
    writable(revision);
    if (!revision || confirm !== bundle) throw new InputError("请输入 sh.paseo.app 确认移除签名");
    put(setting, "");
    return status();
  }
  function sign(revision, dir, progress) {
    const saved = current();
    if (!saved || saved.revision !== revision || saved.expiresAt <= Date.now())
      throw new InputError("签名缺失、过期或已变化，请重新预检。");
    return signApp(saved, dir, progress);
  }
  return { status, save, remove, sign };
}
