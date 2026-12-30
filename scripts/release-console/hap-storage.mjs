import { copyFile, mkdir, readdir, rm, stat } from "node:fs/promises";
import { constants, existsSync } from "node:fs";
import { join } from "node:path";
import { digest } from "./github.mjs";
import { InputError, tagPattern } from "./plan.mjs";

// Filenames come from the ledger, never from user-supplied paths. Keep three builds on this host.
export function hapStorage(base = process.env.HAP_DIR) {
  const root = base ?? (process.env.STATE_DIRECTORY && join(process.env.STATE_DIRECTORY, "haps"));
  function location(id) {
    if (!root || !Number.isSafeInteger(id) || id < 1) throw new InputError("HAP 保存位置未配置");
    return join(root, `${id}.hap`);
  }
  async function save(id, source) {
    const path = location(id);
    await mkdir(root, { recursive: true, mode: 0o700 });
    const size = (await stat(source)).size;
    if (!size || size > 512 * 1024 * 1024) throw new InputError("HAP 大小异常");
    await copyFile(source, path, constants.COPYFILE_EXCL);
    const hap = await digest(path);
    const expired = (await readdir(root))
      .filter((n) => /^\d+\.hap$/.test(n))
      .sort((a, b) => parseInt(b, 10) - parseInt(a, 10))
      .slice(3);
    for (const name of expired) await rm(join(root, name), { force: true });
    return { hap };
  }
  function lookup(id, tag) {
    if (!tagPattern.test(tag) || !existsSync(location(id))) return null;
    return { path: location(id), name: `QianDaoLake-${tag.slice(1)}-unsigned.hap` };
  }
  return { save, lookup };
}
