// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { createInstalledPlugin, disposeInstalledPlugin } from "@/test/installed-plugin";
import { pluginButtonStore } from "./store";
import { PluginHeaderButtons } from "./view";

const menuSetOpen = vi.hoisted(() => vi.fn());
const toastError = vi.hoisted(() => vi.fn());

vi.mock("@/components/ui/menu", () => {
  interface ChildrenProps {
    children?: ReactNode;
  }
  interface TriggerProps extends ChildrenProps {
    accessibilityLabel?: string;
    disabled?: boolean;
    onPress?: () => void;
  }
  interface ItemProps extends ChildrenProps {
    disabled?: boolean;
    onSelect?: () => void;
  }
  const MenuRoot = ({ children }: ChildrenProps) => children;
  const MenuTrigger = ({ children, accessibilityLabel, disabled, onPress }: TriggerProps) => (
    <button type="button" aria-label={accessibilityLabel} disabled={disabled} onClick={onPress}>
      {children}
    </button>
  );
  const MenuItem = ({ children, disabled, onSelect }: ItemProps) => (
    <button type="button" disabled={disabled} onClick={onSelect}>
      {children}
    </button>
  );
  const MenuSubTrigger = ({ children, disabled }: ItemProps) => (
    <button type="button" disabled={disabled}>
      {children}
    </button>
  );
  const MenuSeparator = () => <hr data-testid="menu-separator" />;
  return {
    MenuRoot,
    MenuTrigger,
    MenuItem,
    MenuSeparator,
    MenuSubTrigger,
    useMenuContext: () => ({ setOpen: menuSetOpen }),
    useMenuTrigger: ({ onPress }: { onPress?: () => void }) => ({
      open: false,
      ref: () => {},
      webProps: {},
      onPress,
    }),
  };
});

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children?: ReactNode }) => children,
  TooltipTrigger: ({ children }: { children?: ReactNode }) => children,
  TooltipContent: ({ children }: { children?: ReactNode }) => children,
}));

vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span data-testid="loading-spinner" />,
}));

vi.mock("@/components/ui/pill", () => ({
  PILL_ICON_SIZE: 16,
  Pill: ({
    children,
    label,
    onPress,
    disabled,
  }: {
    children?: ReactNode;
    label?: string;
    onPress?: () => void;
    disabled?: boolean;
  }) => (
    <button type="button" disabled={disabled} onClick={onPress}>
      {label ?? children}
    </button>
  ),
}));

vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ error: toastError }),
}));

vi.mock("@/constants/layout", () => ({
  useIsCompactFormFactor: () => false,
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [{ serverId: "host-view", label: "View Host" }],
}));

vi.mock("../client-state/source", () => ({
  createPluginClientStateSource: () => ({}),
}));

vi.mock("../icons", () => ({
  parsePluginIcon: (_scope: string, icon: string) => icon,
  pluginIconComponent: () =>
    function PluginTestIcon() {
      return <span data-testid="plugin-button-icon" />;
    },
}));

vi.mock("../popover", () => ({
  PluginEnvironmentProvider: ({ children }: { children?: ReactNode }) => children,
  PluginPopoverContent: ({ children }: { children?: ReactNode }) => children,
  PluginPopoverSurface: ({ children }: { children?: ReactNode }) => children,
}));

vi.mock("../surface-error-boundary", () => ({
  SurfaceErrorBoundary: ({ children }: { children?: ReactNode }) => children,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const registrations: Array<{ remove: () => void }> = [];
const installations: Array<ReturnType<typeof createInstalledPlugin>> = [];

function installation() {
  const plugin = createInstalledPlugin("host-view");
  installations.push(plugin);
  return plugin;
}

function registerAction(
  id: string,
  onPress: () => void | Promise<void>,
  workspaceId = "workspace-view",
) {
  const registration = pluginButtonStore.addHeaderButton(installation(), {
    id,
    workspaceId,
    button: { title: id, icon: "Scan", behavior: { kind: "action", onPress } },
  });
  registrations.push(registration);
  return registration;
}

afterEach(async () => {
  cleanup();
  for (const registration of registrations.splice(0)) registration.remove();
  for (const plugin of installations.splice(0)) await disposeInstalledPlugin(plugin);
  menuSetOpen.mockReset();
  toastError.mockReset();
});

it("renders visible menu entries in order, removes redundant separators, and runs the selected action", async () => {
  let calls = 0;
  const registration = pluginButtonStore.addHeaderButton(installation(), {
    id: "menu-actions",
    workspaceId: "workspace-view",
    button: {
      title: "Menu actions",
      icon: "Scan",
      behavior: {
        kind: "menu",
        items: [
          { kind: "separator", id: "leading" },
          { kind: "separator", id: "duplicate-leading" },
          {
            kind: "item",
            id: "hidden",
            title: "Hidden action",
            visible: false,
            behavior: { kind: "action", onPress: () => {} },
          },
          {
            kind: "item",
            id: "run",
            title: "Run action",
            behavior: {
              kind: "action",
              onPress: () => {
                calls += 1;
              },
            },
          },
          { kind: "separator", id: "trailing" },
        ],
      },
    },
  });
  registrations.push(registration);

  render(<PluginHeaderButtons serverId="host-view" workspaceId="workspace-view" />);

  expect(screen.queryByRole("button", { name: "Hidden action" })).toBeNull();
  expect(screen.getByRole("button", { name: "Run action" }).textContent).toBe("Run action");
  expect(screen.queryAllByTestId("menu-separator")).toHaveLength(0);

  fireEvent.click(screen.getByRole("button", { name: "Run action" }));
  await waitFor(() => expect(calls).toBe(1));
});

it("shows pending state during an action and recovers with a toast after rejection", async () => {
  let resolveAction!: () => void;
  const pending = new Promise<void>((resolve) => {
    resolveAction = resolve;
  });
  const pendingRegistration = registerAction("pending-action", () => pending);

  render(<PluginHeaderButtons serverId="host-view" workspaceId="workspace-view" />);
  const button = screen.getByRole("button", { name: "pending-action" });

  fireEvent.click(button);
  await waitFor(() =>
    expect(screen.getByTestId("loading-spinner").getAttribute("data-testid")).toBe(
      "loading-spinner",
    ),
  );
  expect(screen.getByRole("button", { name: "pending-action" }).hasAttribute("disabled")).toBe(
    true,
  );

  act(() => resolveAction());
  await waitFor(() => expect(screen.queryByTestId("loading-spinner")).toBeNull());
  pendingRegistration.remove();
  cleanup();

  registerAction("failing-action", async () => {
    throw new Error("button failed");
  });
  render(<PluginHeaderButtons serverId="host-view" workspaceId="workspace-view" />);
  fireEvent.click(screen.getByRole("button", { name: "failing-action" }));

  await waitFor(() => expect(toastError).toHaveBeenCalledWith("button failed"));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "failing-action" }).hasAttribute("disabled")).toBe(
      false,
    ),
  );
});

it("renders overflow actions with toolbar labeling and the first action visible", async () => {
  registerAction("first", () => {});
  registerAction("second", () => {});
  registerAction("third", () => {});
  registerAction("fourth", () => {});

  render(<PluginHeaderButtons serverId="host-view" workspaceId="workspace-view" />);

  expect(screen.getByRole("toolbar").getAttribute("aria-label")).toBe(
    "workspace.header.actions.workspaceActions",
  );
  expect(
    screen
      .getByRole("button", { name: "workspace.git.actions.moreActions" })
      .getAttribute("aria-label"),
  ).toBe("workspace.git.actions.moreActions");
  expect(screen.getByRole("button", { name: "first" }).getAttribute("aria-label")).toBe("first");
});
