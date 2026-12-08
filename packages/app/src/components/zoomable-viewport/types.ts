import type { ComponentType, ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import type { ViewportFitOptions, ViewportSize, ViewportTransform } from "./geometry";

export interface ZoomableViewportAction {
  icon: ComponentType<{ size?: number; color?: string }>;
  label: string;
  onPress: () => void;
  testID?: string;
}

export interface ZoomableViewportOverlayState {
  transform: ViewportTransform;
  fittedContent: ViewportSize;
  viewport: ViewportSize;
}

export interface ZoomableViewportProps {
  contentSize: ViewportSize;
  children: ReactNode;
  actions?: ZoomableViewportAction[];
  accessibilityLabel?: string;
  fit?: ViewportFitOptions;
  /** Keep pan offsets unbounded instead of clamping to the scaled content edges. */
  freePan?: boolean;
  /** Scale restored by reset. Values above 1 open on a readable detail view. */
  initialScale?: number;
  maxScale?: number;
  minScale?: number;
  onPressOutsideContent?: () => void;
  renderOverlay?: (state: ZoomableViewportOverlayState) => ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  wheelActivation?: "always" | "modifier";
  /** Zoom buttons are optional for canvases that only need gestures plus a fit action. */
  showZoomControls?: boolean;
  showResetControl?: boolean;
}
