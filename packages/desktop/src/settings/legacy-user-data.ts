import path from "node:path";

/**
 * Electron derives userData from the product name. JianShan already preferred
 * Paseo when both existed, so preserve that order for upgraded profiles.
 */
export function resolveLegacyUserDataPath(input: {
  appDataPath: string;
  currentName: string;
  pathExists: (candidate: string) => boolean;
}): string | null {
  if (input.currentName !== "QianDaoLake") return null;
  for (const name of ["Paseo", "JianShan"]) {
    const legacyPath = path.join(input.appDataPath, name);
    if (input.pathExists(legacyPath)) return legacyPath;
  }
  return null;
}
