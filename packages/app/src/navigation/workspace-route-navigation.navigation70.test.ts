import { PrivateValueStore } from "expo-router/build/react-navigation/core/types";
import type {
  NavigationAction,
  NavigationContainerRef,
  NavigationContainerRefWithCurrent,
  NavigationState,
} from "expo-router/react-navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  navigateToHostWorkspaceRoute,
  registerWorkspaceRouteNavigationRef,
} from "./workspace-route-navigation";

type RootParamList = ReactNavigation.RootParamList;
type RootNavigationRef = NavigationContainerRef<RootParamList>;
type RootNavigationRefWithCurrent = NavigationContainerRefWithCurrent<RootParamList>;
type RootRoute = NavigationState["routes"][number];

class TestNavigationRef extends PrivateValueStore<[RootParamList, unknown, unknown]> {
  current: RootNavigationRef | null = null;
  dispatch: RootNavigationRef["dispatch"];
  private readonly rootState: NavigationState;

  constructor(rootState: NavigationState, dispatch: RootNavigationRef["dispatch"]) {
    super();
    this.rootState = rootState;
    this.dispatch = dispatch;
    this.current = this;
  }

  addListener: RootNavigationRef["addListener"] = () => () => undefined;
  removeListener: RootNavigationRef["removeListener"] = () => undefined;
  resetRoot: RootNavigationRef["resetRoot"] = () => undefined;
  navigate: RootNavigationRef["navigate"] = () => undefined;
  navigateDeprecated: RootNavigationRef["navigateDeprecated"] = () => undefined;
  preload: RootNavigationRef["preload"] = () => undefined;
  reset: RootNavigationRef["reset"] = () => undefined;
  goBack: RootNavigationRef["goBack"] = () => undefined;
  isFocused: RootNavigationRef["isFocused"] = () => true;
  canGoBack: RootNavigationRef["canGoBack"] = () => false;
  getId: RootNavigationRef["getId"] = () => undefined;
  getState: RootNavigationRef["getState"] = () => this.rootState;
  setParams: RootNavigationRef["setParams"] = () => undefined;
  replaceParams: RootNavigationRef["replaceParams"] = () => undefined;
  emit: RootNavigationRef["emit"] = () => {
    throw new Error("emit is not part of this fixture");
  };
  getParent<T = undefined>(): T {
    throw new Error("getParent is not part of this fixture");
  }
  getRootState(): NavigationState {
    return this.rootState;
  }
  getCurrentRoute(): undefined {
    return undefined;
  }
  getCurrentOptions(): undefined {
    return undefined;
  }
  isReady(): boolean {
    return true;
  }
  setOptions(): never {
    throw new Error("setOptions is not part of this fixture");
  }
}

function state(key: string, routes: RootRoute[], index = routes.length - 1): NavigationState {
  return {
    key,
    index,
    routeNames: routes.map((route) => route.name),
    routes,
    stale: false,
    type: "stack",
  };
}

function ref(rootState: NavigationState) {
  const dispatch: RootNavigationRef["dispatch"] =
    vi.fn<
      (action: NavigationAction | ((state: Readonly<NavigationState>) => NavigationAction)) => void
    >();
  const navigationRef: RootNavigationRefWithCurrent = new TestNavigationRef(rootState, dispatch);
  return { navigationRef, dispatch };
}

describe("workspace route navigation edge cases", () => {
  beforeEach(() => {
    registerWorkspaceRouteNavigationRef(ref(state("empty", [])).navigationRef)();
  });

  it("falls back for a malformed workspace route instead of dispatching a partial POP_TO", () => {
    const { navigationRef, dispatch } = ref(
      state(
        "root",
        [
          { key: "host", name: "h/[serverId]", params: { serverId: "server-1" } },
          { key: "settings", name: "settings/[section]", params: { section: "general" } },
        ],
        1,
      ),
    );
    registerWorkspaceRouteNavigationRef(navigationRef);
    const dismissTo = vi.fn();

    navigateToHostWorkspaceRoute("/h/server-1/workspace", { dismissTo });

    expect(dispatch).not.toHaveBeenCalled();
    expect(dismissTo).toHaveBeenCalledExactlyOnceWith("/h/server-1/workspace");
  });

  it("finds a mounted host stack nested below a root route", () => {
    const nestedHostStack = state(
      "nested-host-stack",
      [
        { key: "host", name: "h/[serverId]", params: { serverId: "server-1" } },
        { key: "new", name: "new" },
      ],
      1,
    );
    const { navigationRef, dispatch } = ref(
      state("root", [{ key: "shell", name: "shell", state: nestedHostStack }]),
    );
    registerWorkspaceRouteNavigationRef(navigationRef);

    navigateToHostWorkspaceRoute("/h/server-1/workspace/workspace%2Fspecial");

    expect(dispatch).toHaveBeenCalledWith({
      type: "POP_TO",
      target: "nested-host-stack",
      payload: {
        name: "h/[serverId]",
        params: {
          serverId: "server-1",
          screen: "workspace/[workspaceId]/index",
          params: { serverId: "server-1", workspaceId: "b64_d29ya3NwYWNlL3NwZWNpYWw" },
          pop: true,
        },
      },
    });
  });
});
