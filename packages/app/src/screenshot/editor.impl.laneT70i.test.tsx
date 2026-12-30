/** @vitest-environment jsdom */
import React, { forwardRef } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { persistAttachmentFromBytes, manipulate } = vi.hoisted(() => ({
  persistAttachmentFromBytes: vi.fn(),
  manipulate: vi.fn(),
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
vi.mock("@/attachments/service", () => ({ persistAttachmentFromBytes }));
vi.mock("expo-image-manipulator", () => ({
  ImageManipulator: { manipulate },
  SaveFormat: { PNG: "png" },
}));
vi.mock("lucide-react-native", () => {
  const Icon = () => null;
  return {
    ArrowUpRight: Icon,
    Check: Icon,
    Crop: Icon,
    Pencil: Icon,
    RotateCcw: Icon,
    Square: Icon,
    Type: Icon,
    Undo2: Icon,
    X: Icon,
  };
});
vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: unknown) =>
      typeof factory === "function"
        ? factory({
            colors: {
              surface0: "#fff",
              surface3: "#eee",
              foreground: "#111",
              foregroundMuted: "#777",
              border: "#ddd",
              palette: { red: { 300: "#f00" } },
              destructive: "#b00",
            },
            fontFamily: { mono: "monospace" },
            spacing: { 1: 4, 2: 8, 3: 12, 4: 16 },
            borderRadius: { full: 999, md: 8, sm: 4 },
            fontSize: { base: 14, sm: 12 },
            fontWeight: { medium: "500" },
            borderWidth: { 1: 1 },
            opacity: { 50: 0.5 },
          })
        : factory,
  },
  withUnistyles: (Component: React.ComponentType<Record<string, unknown>>) => Component,
}));
vi.mock("@/components/ui/text-input", () => ({
  EditingTextInput: forwardRef(function EditingTextInput(
    props: {
      testID?: string;
      onChangeText?: (value: string) => void;
      value?: string;
      placeholder?: string;
    },
    ref: React.ForwardedRef<{ getText: () => string; blur: () => void }>,
  ) {
    const value = props.value ?? "";
    React.useImperativeHandle(ref, () => ({ getText: () => value, blur: () => undefined }), [
      value,
    ]);
    return <input data-testid={props.testID} placeholder={props.placeholder} value={value} />;
  }),
}));

interface NativeViewProps {
  children?: React.ReactNode;
  testID?: string;
  onPanResponderGrant?: (event: { nativeEvent: { locationX: number; locationY: number } }) => void;
  onPanResponderMove?: (event: { nativeEvent: { locationX: number; locationY: number } }) => void;
  onPanResponderRelease?: () => void;
  onPanResponderTerminate?: () => void;
}

function NativeView({
  children,
  testID,
  onPanResponderGrant,
  onPanResponderMove,
  onPanResponderRelease,
  onPanResponderTerminate,
}: NativeViewProps) {
  const grant = React.useCallback(
    () => onPanResponderGrant?.({ nativeEvent: { locationX: 20, locationY: 20 } }),
    [onPanResponderGrant],
  );
  const move = React.useCallback(
    () => onPanResponderMove?.({ nativeEvent: { locationX: 90, locationY: 60 } }),
    [onPanResponderMove],
  );
  const release = React.useCallback(() => onPanResponderRelease?.(), [onPanResponderRelease]);
  const terminate = React.useCallback(() => onPanResponderTerminate?.(), [onPanResponderTerminate]);
  return (
    <div
      data-testid={testID}
      onPointerDown={grant}
      onPointerMove={move}
      onPointerUp={release}
      onPointerCancel={terminate}
      onMouseDown={grant}
      onMouseMove={move}
      onMouseUp={release}
    >
      {children}
    </div>
  );
}

vi.mock("react-native", () => ({
  ActivityIndicator: () => <span data-testid="activity-indicator" />,
  Keyboard: { dismiss: vi.fn() },
  Platform: {
    OS: "ios",
    select: (options: {
      ios?: string;
      macos?: string;
      android?: string;
      web?: string;
      default?: string;
    }) => options.ios ?? options.default,
  },
  Modal: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  PanResponder: { create: (config: Record<string, unknown>) => ({ panHandlers: config }) },
  Pressable: ({
    children,
    onPress,
    disabled,
    testID,
    accessibilityLabel,
  }: {
    children?: React.ReactNode;
    onPress?: (event: { nativeEvent: { locationX: number; locationY: number } }) => void;
    disabled?: boolean;
    testID?: string;
    accessibilityLabel?: string;
  }) => {
    const handlePress = React.useCallback(() => {
      onPress?.({ nativeEvent: { locationX: 30, locationY: 20 } });
    }, [onPress]);
    return (
      <button
        type="button"
        data-testid={testID}
        aria-label={accessibilityLabel}
        disabled={disabled}
        onClick={handlePress}
      >
        {children}
      </button>
    );
  },
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  useWindowDimensions: () => ({ width: 420, height: 760 }),
  View: NativeView,
}));
vi.mock("@shopify/react-native-skia", () => ({
  Canvas: forwardRef(function Canvas(
    { children }: { children?: React.ReactNode },
    ref: React.ForwardedRef<{
      makeImageSnapshot: () => { encodeToBytes: (format: string) => Uint8Array };
    }>,
  ) {
    React.useImperativeHandle(
      ref,
      () => ({ makeImageSnapshot: () => ({ encodeToBytes: () => new Uint8Array([1, 2, 3]) }) }),
      [],
    );
    return <div data-testid="native-canvas">{children}</div>;
  }),
  Image: () => null,
  Paragraph: () => null,
  Path: () => null,
  Rect: () => null,
  ImageFormat: { PNG: "png" },
  Skia: {
    Path: { Make: () => ({ moveTo: vi.fn(), lineTo: vi.fn() }) },
    ParagraphBuilder: {
      Make: () => ({
        pushStyle: vi.fn().mockReturnThis(),
        addText: vi.fn().mockReturnThis(),
        build: () => ({}),
      }),
    },
  },
  useCanvasRef: () =>
    React.useRef({ makeImageSnapshot: () => ({ encodeToBytes: () => new Uint8Array([1, 2, 3]) }) }),
  useImage: () => ({ width: () => 200, height: () => 100 }),
}));

import { ScreenshotEditor } from "./editor.impl";

const attachment = {
  id: "native-shot",
  mimeType: "image/png",
  storageType: "native-file" as const,
  storageKey: "native-shot",
  createdAt: 1,
};

afterEach(() => {
  cleanup();
  persistAttachmentFromBytes.mockReset();
  manipulate.mockReset();
});

describe("native screenshot editor lane T behavior", () => {
  it("draws a shape through the pan responder and supports undo/reset", () => {
    const view = render(
      <ScreenshotEditor sourceUri="file:///capture.png" onCancel={vi.fn()} onComplete={vi.fn()} />,
    );
    fireEvent.click(view.getByTestId("screenshot-tool-rectangle"));
    const canvasHost = view.getByTestId("native-canvas").parentElement;
    if (!canvasHost) throw new Error("Expected native canvas host");
    fireEvent.pointerDown(canvasHost);
    fireEvent.pointerMove(canvasHost);
    fireEvent.pointerUp(canvasHost);
    expect(view.getByTestId("screenshot-tool-undo").hasAttribute("disabled")).toBe(false);
    fireEvent.click(view.getByTestId("screenshot-tool-undo"));
    expect(view.getByTestId("screenshot-tool-undo").hasAttribute("disabled")).toBe(true);
    fireEvent.pointerDown(canvasHost);
    fireEvent.pointerMove(canvasHost);
    fireEvent.pointerUp(canvasHost);
    expect(view.getByTestId("screenshot-tool-undo").hasAttribute("disabled")).toBe(false);
    fireEvent.click(view.getByTestId("screenshot-tool-reset"));
    expect(view.getByTestId("screenshot-tool-undo").hasAttribute("disabled")).toBe(true);
  });

  it("saves a canvas snapshot and reports the attachment", async () => {
    persistAttachmentFromBytes.mockResolvedValue(attachment);
    const onComplete = vi.fn();
    const view = render(
      <ScreenshotEditor
        sourceUri="file:///capture.png"
        onCancel={vi.fn()}
        onComplete={onComplete}
      />,
    );
    await act(async () => {
      fireEvent.click(view.getByTestId("screenshot-editor-send"));
      await Promise.resolve();
    });
    expect(persistAttachmentFromBytes).toHaveBeenCalledWith({
      bytes: new Uint8Array([1, 2, 3]),
      mimeType: "image/png",
      fileName: expect.stringMatching(/^paseo-screenshot-\d+\.png$/),
    });
    expect(onComplete).toHaveBeenCalledWith(attachment);
  });

  it("keeps the editor actionable after crop failure and releases both resources", async () => {
    const rendered = { saveAsync: vi.fn(), release: vi.fn() };
    const context = {
      crop: vi.fn(),
      renderAsync: vi.fn().mockRejectedValue(new Error("crop failed")),
      release: vi.fn(),
    };
    manipulate.mockReturnValue(context);
    const view = render(
      <ScreenshotEditor sourceUri="file:///capture.png" onCancel={vi.fn()} onComplete={vi.fn()} />,
    );
    fireEvent.click(view.getByTestId("screenshot-tool-crop"));
    fireEvent.click(view.getByTestId("screenshot-editor-apply-crop"));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(view.container.textContent).toContain("screenshot.errors.crop");
    expect(view.getByTestId("screenshot-editor-apply-crop").textContent).toContain(
      "screenshot.applyCrop",
    );
    expect(rendered.release).not.toHaveBeenCalled();
    expect(context.release).toHaveBeenCalledOnce();
  });
});
