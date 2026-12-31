import type { ComponentProps } from "react";
import { getIsElectron } from "@/constants/platform";
import { BrowserPane as ElectronPane } from "./index.electron";
import { BrowserPane as WebPane } from "./index.web";

export function BrowserPane(props: ComponentProps<typeof WebPane>) {
  const Pane = getIsElectron() ? ElectronPane : WebPane;
  return <Pane {...props} />;
}
