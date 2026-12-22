import { applyViewOrientation } from "@excalidraw/common";

import type { ViewpointFlip } from "@excalidraw/common";
import type { Radians } from "@excalidraw/math";

import type { Zoom } from "../types";

export const applyZoomAndViewpointFlip = (
  context: CanvasRenderingContext2D,
  appState: {
    width: number;
    height: number;
    zoom: Zoom;
    viewpointFlip: ViewpointFlip;
    viewpointRotation: Radians;
  },
) => {
  context.scale(appState.zoom.value, appState.zoom.value);

  if (appState.viewpointFlip.horizontal) {
    context.translate(appState.width / appState.zoom.value, 0);
  }
  if (appState.viewpointFlip.vertical) {
    context.translate(0, appState.height / appState.zoom.value);
  }

  applyViewOrientation(context, appState);
};
