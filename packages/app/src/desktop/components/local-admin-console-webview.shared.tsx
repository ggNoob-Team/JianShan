import type { ComponentProps } from "react";
import { getIsElectron } from "@/constants/platform";
import { LocalAdminConsoleWebview as ElectronConsole } from "./local-admin-console-webview.electron";

export function LocalAdminConsoleWebview(props: ComponentProps<typeof ElectronConsole>) {
  return getIsElectron() ? <ElectronConsole {...props} /> : null;
}
