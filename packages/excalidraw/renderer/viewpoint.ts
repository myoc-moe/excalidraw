import { applyViewOrientation } from "@excalidraw/common";
import { isRightAngleRads } from "@excalidraw/math";

import type { ViewpointFlip } from "@excalidraw/common";
import type { Radians } from "@excalidraw/math";

import type { Zoom } from "../types";

/** Applies the zoom, then turns the canvas about the centre of the view. */
export const applyViewTransform = (
  context: CanvasRenderingContext2D,
  appState: {
    width: number;
    height: number;
    zoom: Zoom;
    viewpointFlip: ViewpointFlip;
    viewpointRotation: Radians;
  },
) => {
  const { width, height, zoom, viewpointFlip, viewpointRotation } = appState;
  context.scale(zoom.value, zoom.value);

  if (
    !viewpointRotation &&
    !viewpointFlip.horizontal &&
    !viewpointFlip.vertical
  ) {
    return;
  }

  const centreX = width / zoom.value / 2;
  const centreY = height / zoom.value / 2;
  context.translate(centreX, centreY);
  applyViewOrientation(context, appState);
  context.translate(-centreX, -centreY);

  if (viewpointRotation && isRightAngleRads(viewpointRotation)) {
    // A quarter turn puts the scene half a device pixel off the pixel grid
    // when the view is an odd number of pixels larger in one direction. Whole
    // device pixels keep it as sharp as in an upright view.
    const { a, b, c, d, e, f } = context.getTransform();
    context.setTransform(a, b, c, d, Math.round(e), Math.round(f));
  }
};
