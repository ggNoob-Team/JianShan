import type {
  ViewportPoint,
  ViewportSize,
  ViewportTransform,
} from "@/components/zoomable-viewport/geometry";
import type { DreamDirectionGraphEdge } from "./direction-model";

export interface DreamDirectionOverlayCamera {
  transform: ViewportTransform;
  contentSize: ViewportSize;
  fittedContent: ViewportSize;
  viewport: ViewportSize;
}

export function projectDreamDirectionPoint(
  point: ViewportPoint,
  camera: DreamDirectionOverlayCamera,
): ViewportPoint {
  const contentScaleX =
    camera.contentSize.width > 0 ? camera.fittedContent.width / camera.contentSize.width : 1;
  const contentScaleY =
    camera.contentSize.height > 0 ? camera.fittedContent.height / camera.contentSize.height : 1;
  const centerX = camera.viewport.width / 2 + camera.transform.x;
  const centerY = camera.viewport.height / 2 + camera.transform.y;
  const fittedX = point.x * contentScaleX;
  const fittedY = point.y * contentScaleY;
  return {
    x: centerX + (fittedX - camera.fittedContent.width / 2) * camera.transform.scale,
    y: centerY + (fittedY - camera.fittedContent.height / 2) * camera.transform.scale,
  };
}

export function buildDreamDirectionOverlayPath(
  edge: DreamDirectionGraphEdge,
  camera: DreamDirectionOverlayCamera,
): string {
  const [start, controlA, controlB, end] = edge.points.map((point) =>
    projectDreamDirectionPoint(point, camera),
  );
  if (!start || !end) return "";
  if (controlA && controlB) {
    return `M ${start.x} ${start.y} C ${controlA.x} ${controlA.y}, ${controlB.x} ${controlB.y}, ${end.x} ${end.y}`;
  }
  return `M ${start.x} ${start.y} L ${end.x} ${end.y}`;
}
