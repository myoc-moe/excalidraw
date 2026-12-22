import type { GlobalCoord } from "@excalidraw/math";

import type { Zoom } from "@excalidraw/excalidraw/types";

export type ViewpointFlip = Readonly<{
  horizontal: boolean;
  vertical: boolean;
}>;

const getViewpointFlipSign = (flipped: boolean) => (flipped ? -1 : 1);

// -----------------------------------------------------------------------------
// MyOC: the view transform
//
// On screen, a scene point shows at `centre + zoom * V(point - c)`. `centre` is
// the centre of the view on screen, `c` is the same point in the scene, and `V`
// is the orientation of the view (its flips). Use the helpers below for `V`, and
// `getViewpointAwareResizeCursor` for a cursor. Not done yet: the side insets of
// fit and scroll constraints (`viewport.ts`) are still those of an upright view.
// -----------------------------------------------------------------------------

type Vector = { x: number; y: number };

export type ViewOrientation = { viewpointFlip?: ViewpointFlip };

export type ViewportTransformState = ViewOrientation & {
  zoom: Zoom;
  offsetLeft: number;
  offsetTop: number;
  scrollX: number;
  scrollY: number;
  width?: number;
  height?: number;
};

/**
 * Turns a scene vector to its screen direction, or a screen vector to its scene
 * direction: a flip is its own inverse. The length does not change.
 */
export const flipVector = (
  { x, y }: Vector,
  { viewpointFlip }: ViewOrientation,
): Vector => ({
  x: x * getViewpointFlipSign(!!viewpointFlip?.horizontal),
  y: y * getViewpointFlipSign(!!viewpointFlip?.vertical),
});

/** The screen vector, in px, of a scene vector. */
export const sceneVectorToViewportVector = (
  vector: Vector,
  view: ViewOrientation & { zoom: Zoom },
): Vector => {
  const { x, y } = flipVector(vector, view);
  return { x: x * view.zoom.value, y: y * view.zoom.value };
};

/**
 * The scene vector of a screen vector in px, such as a pointer delta. To move
 * the content by a screen vector, add the result to the scroll.
 */
export const viewportVectorToSceneVector = (
  vector: Vector,
  view: ViewOrientation & { zoom: Zoom },
): Vector => {
  const { x, y } = flipVector(vector, view);
  return { x: x / view.zoom.value, y: y / view.zoom.value };
};

/**
 * Where a screen point would be if the view was upright. The point is relative
 * to the top left of the view, and the view turns about its centre.
 */
export const viewportPointToUprightPoint = (
  { x, y }: Vector,
  {
    width,
    height,
    viewpointFlip,
  }: Pick<ViewportTransformState, "width" | "height" | "viewpointFlip">,
): Vector => ({
  x: viewpointFlip?.horizontal && width !== undefined ? width - x : x,
  y: viewpointFlip?.vertical && height !== undefined ? height - y : y,
});

export const viewportCoordsToSceneCoords = (
  { clientX, clientY }: { clientX: number; clientY: number },
  view: ViewportTransformState,
) => {
  const { x, y } = viewportPointToUprightPoint(
    { x: clientX - view.offsetLeft, y: clientY - view.offsetTop },
    view,
  );

  return {
    x: x / view.zoom.value - view.scrollX,
    y: y / view.zoom.value - view.scrollY,
  } as GlobalCoord;
};

export const sceneCoordsToViewportCoords = (
  { sceneX, sceneY }: { sceneX: number; sceneY: number },
  view: ViewportTransformState,
) => {
  // a flip is its own inverse
  const { x, y } = viewportPointToUprightPoint(
    {
      x: (sceneX + view.scrollX) * view.zoom.value,
      y: (sceneY + view.scrollY) * view.zoom.value,
    },
    view,
  );
  return { x: x + view.offsetLeft, y: y + view.offsetTop };
};

/**
 * The scene bounding box `[minX, minY, maxX, maxY]` of a screen box, in client
 * coords.
 */
export const viewportBoxToSceneBounds = (
  {
    left,
    top,
    right,
    bottom,
  }: { left: number; top: number; right: number; bottom: number },
  view: ViewportTransformState,
): [minX: number, minY: number, maxX: number, maxY: number] => {
  // two opposite corners are enough: a flip keeps the sides on the axes
  const a = viewportCoordsToSceneCoords({ clientX: left, clientY: top }, view);
  const b = viewportCoordsToSceneCoords(
    { clientX: right, clientY: bottom },
    view,
  );
  return [
    Math.min(a.x, b.x),
    Math.min(a.y, b.y),
    Math.max(a.x, b.x),
    Math.max(a.y, b.y),
  ];
};

/** The corner of a scene box that shows at its top left on screen. */
export const getSceneBoxVisualTopLeft = (
  {
    x,
    y,
    width,
    height,
  }: { x: number; y: number; width: number; height: number },
  { viewpointFlip }: ViewOrientation,
): Vector => ({
  x: viewpointFlip?.horizontal ? x + width : x,
  y: viewpointFlip?.vertical ? y + height : y,
});

/**
 * Mirrors the axes of a canvas context with the view. On a canvas that the view
 * mirrors already, this cancels it: a flip is its own inverse.
 */
export const applyViewOrientation = (
  context: CanvasRenderingContext2D,
  { viewpointFlip }: ViewOrientation,
) => {
  if (viewpointFlip?.horizontal || viewpointFlip?.vertical) {
    context.scale(
      getViewpointFlipSign(viewpointFlip.horizontal),
      getViewpointFlipSign(viewpointFlip.vertical),
    );
  }
};

/** `applyViewOrientation` as a CSS transform. Empty for an upright view. */
export const getViewOrientationCSS = ({ viewpointFlip }: ViewOrientation) =>
  viewpointFlip?.horizontal || viewpointFlip?.vertical
    ? `scale(${getViewpointFlipSign(
        viewpointFlip.horizontal,
      )}, ${getViewpointFlipSign(viewpointFlip.vertical)})`
    : "";
