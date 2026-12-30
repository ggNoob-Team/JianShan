/** @vitest-environment jsdom */
import React, { useEffect, useRef, type ComponentRef } from "react";
import { View } from "react-native";
import { fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useWorkspaceFileDragSource } from "./use-workspace-file-drag-source.web";
import { WORKSPACE_FILE_DRAG_MIME, parseWorkspaceFileDragPayload } from "./workspace-file-drag";

function DragProbe({ enabled, disabled }: { enabled: boolean; disabled: boolean }) {
  const ref = useWorkspaceFileDragSource({
    enabled,
    disabled,
    serverId: "server-1",
    workspaceId: "workspace-1",
    path: "src/app.ts",
    selection: { kind: "line_range", startLine: 12, endLine: 24 },
  });
  const hostRef = useRef<ComponentRef<typeof View> | null>(null);
  useEffect(() => {
    ref(hostRef.current);
    return () => {
      void ref(null);
    };
  }, [ref]);
  return <View ref={hostRef} testID="drag-source" />;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("workspace file drag source upstream behavior", () => {
  it("serializes the workspace and selection on drag start, then cleans up", () => {
    const view = render(<DragProbe enabled disabled={false} />);
    const source = view.getByTestId("drag-source");
    const payloads: string[] = [];
    const dataTransfer = {
      effectAllowed: "none",
      setData: (type: string, value: string) => {
        if (type === WORKSPACE_FILE_DRAG_MIME) payloads.push(value);
      },
    };
    fireEvent.dragStart(source, { dataTransfer });
    expect(source.getAttribute("draggable")).toBe("true");
    expect(payloads).toHaveLength(1);
    expect(parseWorkspaceFileDragPayload(payloads[0]!)).toEqual({
      version: 1,
      serverId: "server-1",
      workspaceId: "workspace-1",
      attachment: {
        kind: "workspace_file",
        path: "src/app.ts",
        selection: { kind: "line_range", startLine: 12, endLine: 24 },
      },
    });
    view.unmount();
    expect(source.getAttribute("draggable")).toBe("false");
  });

  it("keeps disabled sources non-draggable and becomes active after enablement", () => {
    const view = render(<DragProbe enabled={false} disabled={false} />);
    const source = view.getByTestId("drag-source");
    expect(source.getAttribute("draggable")).toBe("false");
    view.rerender(<DragProbe enabled disabled />);
    expect(source.getAttribute("draggable")).toBe("false");
    view.rerender(<DragProbe enabled disabled={false} />);
    expect(source.getAttribute("draggable")).toBe("true");
  });
});
