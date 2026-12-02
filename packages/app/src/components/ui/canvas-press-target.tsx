import { Pressable, type PressableProps } from "react-native";

/**
 * An invisible press target for graphics that own their visual rendering.
 * Hosts may leave it empty and position it over a vector shape.
 */
export function CanvasPressTarget(props: PressableProps) {
  return <Pressable {...props} accessibilityRole={props.accessibilityRole ?? "button"} />;
}
