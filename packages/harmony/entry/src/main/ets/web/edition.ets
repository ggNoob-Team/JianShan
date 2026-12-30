import type { Preview } from "./preview";

export const IS_DEV_EDITION: boolean = false;

export function createPreview(
  filesDir: string,
  status: (label: string) => void,
): Preview | null {
  return null;
}
