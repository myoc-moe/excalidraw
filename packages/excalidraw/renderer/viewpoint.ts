import { applyViewOrientation } from "@excalidraw/common";

import type { ViewpointFlip } from "@excalidraw/common";

import type { Zoom } from "../types";

export const applyZoomAndViewpointFlip = (
  context: CanvasRenderingContext2D,
  appState: {
    width: number;
    height: number;
    zoom: Zoom;
    viewpointFlip: ViewpointFlip;
  },
) => {
  context.scale(appState.zoom.value, appState.zoom.value);

  // turn about the centre of the view
  const centerX = appState.width / 2 / appState.zoom.value;
  const centerY = appState.height / 2 / appState.zoom.value;
  context.translate(centerX, centerY);
  applyViewOrientation(context, appState);
  context.translate(-centerX, -centerY);
};
