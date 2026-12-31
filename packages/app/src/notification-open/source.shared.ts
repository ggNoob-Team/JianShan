import { getIsElectron } from "@/constants/platform";
import { createNotificationOpenSource as createDesktopSource } from "./source.electron";
import { createNotificationOpenSource as createWebSource } from "./source.web";

export function createNotificationOpenSource() {
  return getIsElectron() ? createDesktopSource() : createWebSource();
}
