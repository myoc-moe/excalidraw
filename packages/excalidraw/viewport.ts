// this file contains viewport-related utilities that are stateless or
// reused throughout the codebase not just directly by App.tsx or AppViewport
//
// for editor instance specific, see App.viewport.ts

import {
  arrayToMap,
  MAX_ZOOM,
  MIN_ZOOM,
  sceneToViewDirection,
  viewportBoxToSceneBounds,
  viewportCoordsToSceneCoords,
  viewportPointToUprightPoint,
  viewportVectorToSceneVector,
  ZOOM_STEP,
} from "@excalidraw/common";
import { clamp, pointDistance, pointFrom, roundToStep } from "@excalidraw/math";

import {
  CaptureUpdateAction,
  getCommonBounds,
  getElementBounds,
  getViewportBox,
  getVisibleElements,
  isBoundsInView,
} from "@excalidraw/element";

import type { BoundsInView, SceneBounds } from "@excalidraw/element";

import type { Bounds, ViewpointFlip } from "@excalidraw/common";
import type { ExcalidrawElement } from "@excalidraw/element/types";

import { getNormalizedZoom } from "./scene";

import type {
  AppState,
  NormalizedZoomValue,
  Offsets,
  PointerCoords,
  ScrollConstraints,
  ViewportOffsets,
  Zoom,
} from "./types";

/** default rubberband overscroll give for scroll locks, in viewport px */
export const DEFAULT_OVERSCROLL = 150;

type ZoomOptions = {
  viewportX: number;
  viewportY: number;
  nextZoom: NormalizedZoomValue;
};

export type AnimationOptions = {
  duration?: number;
};

export type SetViewportRect = {
  x: number;
  y: number;
  width?: number;
  height?: number;
};

export type SetViewportOptions = {
  /**
   * what to show in the viewport: an explicit scene-coordinate box/rect,
   * element(s), or an element id / element-link URL.
   *
   * IMPORTANT: if supplying ExcalidrawElement(s), only non-deleted elements
   * that actually exist on the canvas are considered. If you want to navigate
   * to elements that's not on canvas yet, supply their bounds by using
   * `getCommonBounds` (see {@link getCommonBounds}).
   */
  target:
    | Bounds
    | SetViewportRect
    | ExcalidrawElement
    | readonly ExcalidrawElement[]
    | string;

  /**
   * @see https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/object-fit
   *
   * - `scale-down` - zoom out so the target fits the viewport, never zooming past 100%
   * - `contain` - zoom the target so it fills the viewport (may exceed 100%)
   * - `none` - keep the current zoom, only center the target in the viewport
   */
  fit?: "scale-down" | "contain" | "none";

  lock?: {
    /** constraints panning to the target box */
    scroll?: ScrollConstraints["lockScroll"];
    /** makes the resolved zoom the minimum zoom */
    zoom?: ScrollConstraints["lockZoom"];
    /**
     * Rubberband give past the lock, in viewport px (zoom-independent): how
     * far the user can pan beyond the constraint before snapping back.
     * `true` (default) uses {@link DEFAULT_OVERSCROLL}, `false` disables
     * (rigid lock), a number sets the give explicitly.
     */
    overscroll?: boolean | number;
  };

  animation?: AnimationOptions | boolean;

  /**
   * CSS-style per-side viewport insets, in viewport pixels
   * (zoom-independent) — static values, editor-UI-derived (`ui`), or a
   * combination. See {@link ViewportOffsets}.
   */
  offsets?: ViewportOffsets;

  /**
   * Multiplier applied to fit zooms to leave extra breathing room around the
   * target. Ignored for `fit: "none"`.
   */
  viewportZoomFactor?: number;

  /**
   * MyOC: the rotation and the flip of the view to go to, with the target. The
   * target is then the box that the view shows when it is upright, as
   * `getVisibleSceneBounds` returns it, so a saved view comes back as it was.
   * The view turns by the shortest way. A change of the flip does not animate.
   */
  viewpoint?: {
    /** clockwise, in radians */
    rotation: number;
    flip: ViewpointFlip;
  };
};

type Viewport = Pick<AppState, "scrollX" | "scrollY" | "zoom">;

type View = Pick<
  AppState,
  "width" | "height" | "viewpointFlip" | "viewpointRotation"
>;

/**
 * MyOC: `offsets` are insets from the sides of the screen. These are the insets
 * of an upright view, which the scroll is about, that leave the same area free:
 * its bounding box when the view is turned, so an inset can then be negative.
 */
const getUprightOffsets = (
  offsets: Offsets | undefined,
  view: View,
): Required<Offsets> => {
  const { left = 0, top = 0, right = 0, bottom = 0 } = offsets ?? {};
  const { width, height, viewpointFlip, viewpointRotation } = view;
  if (
    !viewpointRotation &&
    !viewpointFlip.horizontal &&
    !viewpointFlip.vertical
  ) {
    return { left, top, right, bottom };
  }
  const [minX, minY, maxX, maxY] = viewportBoxToSceneBounds(
    { left, top, right: width - right, bottom: height - bottom },
    {
      ...view,
      // the "scene" is the upright view, in px
      zoom: { value: 1 as NormalizedZoomValue },
      scrollX: 0,
      scrollY: 0,
      offsetLeft: 0,
      offsetTop: 0,
    },
  );
  return {
    left: minX,
    top: minY,
    right: width - maxX,
    bottom: height - maxY,
  };
};

/** MyOC: the centre in the scene, and the size on screen at 100%. */
const toBoundsInView = (
  bounds: Bounds | BoundsInView,
  view: View,
): BoundsInView => {
  if (isBoundsInView(bounds)) {
    return bounds;
  }
  const [x1, y1, x2, y2] = bounds;
  const horizontal = sceneToViewDirection({ x: x2 - x1, y: 0 }, view);
  const vertical = sceneToViewDirection({ x: 0, y: y2 - y1 }, view);
  return {
    center: { x: (x1 + x2) / 2, y: (y1 + y2) / 2 },
    width: Math.abs(horizontal.x) + Math.abs(vertical.x),
    height: Math.abs(horizontal.y) + Math.abs(vertical.y),
  };
};

/**
 * Clamps a single scroll axis so the visible scene span stays inside the box.
 * The visible span is `[-scroll, -scroll + visibleSize]`; we keep it within
 * `[boxStart, boxStart + boxSize]`, expanded by `offsetStart`/`offsetEnd` at
 * the low/high edge. When the box can't cover the viewport on this axis (the
 * viewport is larger than the box) the box rests centered instead.
 * `overscroll` is pure rubberband give: it widens the allowed range by that
 * much on both sides of the resting position, regardless of the geometry.
 */
const constrainScrollAxis = (
  scroll: number,
  boxStart: number,
  boxSize: number,
  visibleSize: number,
  offsetStart: number,
  offsetEnd: number,
  overscroll: number,
): number => {
  const max = -boxStart + offsetStart;
  const min = visibleSize - (boxStart + boxSize) - offsetEnd;
  if (min > max) {
    // box can't cover the viewport: rest at center, with rubberband give
    const center = (min + max) / 2;
    return clamp(scroll, center - overscroll, center + overscroll);
  }
  return clamp(scroll, min - overscroll, max + overscroll);
};

/**
 * Clamps a proposed scroll/zoom against the active lock (`scrollConstraints`).
 * Returns the input scroll/zoom unchanged when there is no lock.
 * `overscroll` (screen px, zoom-independent) is rubberband give past the
 * resting clamp — pass 0 for a hard clamp.
 * MyOC: a turned view stays in the box with all 4 corners, so off a right
 * angle the corners of the box cannot come into view when it is zoomed in.
 */
export const constrainScrollState = (
  state: Viewport & View & Pick<AppState, "scrollConstraints">,
  overscroll = 0,
): Viewport => {
  const { scrollConstraints, width, height } = state;

  if (!scrollConstraints) {
    return { scrollX: state.scrollX, scrollY: state.scrollY, zoom: state.zoom };
  }

  const minZoom = scrollConstraints.lockZoom
    ? scrollConstraints.zoom
    : MIN_ZOOM;
  const zoomValue = getNormalizedZoom(
    clamp(state.zoom.value, minZoom, MAX_ZOOM),
  );

  if (!scrollConstraints.lockScroll) {
    return {
      scrollX: state.scrollX,
      scrollY: state.scrollY,
      zoom: { value: zoomValue },
    };
  }

  const give = Math.max(overscroll, 0) / zoomValue;
  const offsets = getUprightOffsets(scrollConstraints.offsets, state);
  const offsetTop = offsets.top / zoomValue;
  const offsetRight = offsets.right / zoomValue;
  const offsetBottom = offsets.bottom / zoomValue;
  const offsetLeft = offsets.left / zoomValue;

  return {
    scrollX: constrainScrollAxis(
      state.scrollX,
      scrollConstraints.x,
      scrollConstraints.width,
      width / zoomValue,
      offsetLeft,
      offsetRight,
      give,
    ),
    scrollY: constrainScrollAxis(
      state.scrollY,
      scrollConstraints.y,
      scrollConstraints.height,
      height / zoomValue,
      offsetTop,
      offsetBottom,
      give,
    ),
    zoom: { value: zoomValue },
  };
};

/** MyOC: a scene point, and where it has to be on screen */
export type ViewPivot = {
  sceneX: number;
  sceneY: number;
  clientX: number;
  clientY: number;
};

export const getPivotAt = (
  { clientX, clientY }: { clientX: number; clientY: number },
  state: AppState,
): ViewPivot => {
  const { x, y } = viewportCoordsToSceneCoords({ clientX, clientY }, state);
  return { sceneX: x, sceneY: y, clientX, clientY };
};

/** MyOC: the scroll that puts a scene point where it has to be on screen */
export const getScrollForPivot = (
  { sceneX, sceneY, clientX, clientY }: ViewPivot,
  state: AppState,
): Pick<AppState, "scrollX" | "scrollY"> => {
  const { x, y } = viewportPointToUprightPoint(
    { x: clientX - state.offsetLeft, y: clientY - state.offsetTop },
    state,
  );
  return {
    scrollX: x / state.zoom.value - sceneX,
    scrollY: y / state.zoom.value - sceneY,
  };
};

/** private helper. Use {@link getViewportForZoomWithScrollConstraints} instead */
const getViewportForZoom = (
  { viewportX, viewportY, nextZoom }: ZoomOptions,
  appState: AppState,
): Viewport => {
  const { x: appLayerX, y: appLayerY } = viewportPointToUprightPoint(
    {
      x: viewportX - appState.offsetLeft,
      y: viewportY - appState.offsetTop,
    },
    appState,
  );

  const currentZoom = appState.zoom.value;

  // get original scroll position without zoom
  const baseScrollX = appState.scrollX + (appLayerX - appLayerX / currentZoom);
  const baseScrollY = appState.scrollY + (appLayerY - appLayerY / currentZoom);

  // get scroll offsets for target zoom level
  const zoomOffsetScrollX = -(appLayerX - appLayerX / nextZoom);
  const zoomOffsetScrollY = -(appLayerY - appLayerY / nextZoom);

  return {
    scrollX: baseScrollX + zoomOffsetScrollX,
    scrollY: baseScrollY + zoomOffsetScrollY,
    zoom: {
      value: nextZoom,
    },
  };
};

/**
 * Resolves a focal-point zoom against the active scroll constraints while
 * preserving the current rubberband displacement in screen pixels. This lets
 * zoom and scroll-constraint snap-back compose without either visually
 * cancelling the other.
 */
export const getViewportForZoomWithScrollConstraints = (
  opts: ZoomOptions,
  state: AppState,
): Viewport => {
  const restingViewport = constrainScrollState(state);
  const overscrollX =
    (state.scrollX - restingViewport.scrollX) * state.zoom.value;
  const overscrollY =
    (state.scrollY - restingViewport.scrollY) * state.zoom.value;

  const zoomedViewport = constrainScrollState({
    ...state,
    ...getViewportForZoom(opts, state),
  });

  if (!state.scrollConstraints?.lockScroll || (!overscrollX && !overscrollY)) {
    return zoomedViewport;
  }

  const zoom = zoomedViewport.zoom.value;
  return constrainScrollState(
    {
      ...state,
      ...zoomedViewport,
      scrollX: zoomedViewport.scrollX + overscrollX / zoom,
      scrollY: zoomedViewport.scrollY + overscrollY / zoom,
    },
    state.scrollConstraints.overscroll,
  );
};

const zoomValueToFitBoundsOnViewport = (
  boundsSize: { width: number; height: number },
  viewportDimensions: { width: number; height: number },
) => {
  const zoomValueForWidth = viewportDimensions.width / boundsSize.width;
  const zoomValueForHeight = viewportDimensions.height / boundsSize.height;
  const smallestZoomValue = Math.min(zoomValueForWidth, zoomValueForHeight);

  return Math.min(smallestZoomValue, 1);
};

export const zoomToFitBounds = ({
  bounds,
  appState,
  canvasOffsets,
  fit = "scale-down",
  minZoom = -Infinity,
  maxZoom = Infinity,
  steppedZoom = false,
  viewportZoomFactor = 1,
}: {
  bounds: SceneBounds | BoundsInView;
  canvasOffsets?: Offsets;
  appState: Readonly<AppState>;
  fit?: SetViewportOptions["fit"];
  minZoom?: number;
  maxZoom?: number;
  steppedZoom?: boolean;
  viewportZoomFactor?: number;
}) => {
  const canvasOffsetLeft = canvasOffsets?.left ?? 0;
  const canvasOffsetTop = canvasOffsets?.top ?? 0;
  const canvasOffsetRight = canvasOffsets?.right ?? 0;
  const canvasOffsetBottom = canvasOffsets?.bottom ?? 0;

  const effectiveCanvasWidth =
    appState.width - canvasOffsetLeft - canvasOffsetRight;
  const effectiveCanvasHeight =
    appState.height - canvasOffsetTop - canvasOffsetBottom;

  // a turned view needs room for the box around the turned target
  const boundsInView = toBoundsInView(bounds, appState);

  let adjustedZoomValue;

  if (fit === "none") {
    // pan-only: keep the current zoom, just center the target
    adjustedZoomValue = appState.zoom.value;
  } else if (fit === "contain") {
    adjustedZoomValue = Math.min(
      effectiveCanvasWidth / boundsInView.width,
      effectiveCanvasHeight / boundsInView.height,
    );
  } else {
    adjustedZoomValue = zoomValueToFitBoundsOnViewport(boundsInView, {
      width: effectiveCanvasWidth,
      height: effectiveCanvasHeight,
    });
  }

  const scaledZoomValue =
    fit === "none" ? adjustedZoomValue : adjustedZoomValue * viewportZoomFactor;

  const targetZoomValue =
    steppedZoom && fit !== "none"
      ? roundToStep(scaledZoomValue, ZOOM_STEP, "floor")
      : scaledZoomValue;

  const newZoomValue = getNormalizedZoom(
    clamp(targetZoomValue, minZoom, maxZoom),
  );

  const centerScroll = centerScrollOn({
    scenePoint: boundsInView.center,
    view: appState,
    offsets: canvasOffsets,
    zoom: { value: newZoomValue },
  });

  return {
    appState: {
      ...appState,
      scrollX: centerScroll.scrollX,
      scrollY: centerScroll.scrollY,
      zoom: { value: newZoomValue },
    },
    captureUpdate: CaptureUpdateAction.EVENTUALLY,
  };
};

const doBoundsExceedViewport = (appState: AppState, bounds: Bounds) => {
  const { width, height } = toBoundsInView(bounds, appState);
  return (
    width * appState.zoom.value > appState.width ||
    height * appState.zoom.value > appState.height
  );
};

export const getClosestElementBounds = (
  elements: readonly ExcalidrawElement[],
  from: { x: number; y: number },
): Bounds => {
  if (!elements.length) {
    return [0, 0, 0, 0];
  }

  let minDistance = Infinity;
  let closestElement = elements[0];
  const elementsMap = arrayToMap(elements);
  elements.forEach((element) => {
    const [x1, y1, x2, y2] = getElementBounds(element, elementsMap);
    const distance = pointDistance(
      pointFrom((x1 + x2) / 2, (y1 + y2) / 2),
      pointFrom(from.x, from.y),
    );

    if (distance < minDistance) {
      minDistance = distance;
      closestElement = element;
    }
  });

  return getElementBounds(closestElement, elementsMap);
};

export const centerScrollOn = ({
  scenePoint,
  view,
  zoom,
  offsets: screenOffsets,
}: {
  scenePoint: PointerCoords;
  view: View;
  zoom: Zoom;
  offsets?: Offsets;
}) => {
  const offsets = getUprightOffsets(screenOffsets, view);

  let scrollX = (view.width - offsets.right) / 2 / zoom.value - scenePoint.x;

  scrollX += offsets.left / 2 / zoom.value;

  let scrollY = (view.height - offsets.bottom) / 2 / zoom.value - scenePoint.y;

  scrollY += offsets.top / 2 / zoom.value;

  return {
    scrollX,
    scrollY,
  };
};

/**
 * The scroll that brings `bounds` into the viewport — less `offsets` (screen
 * px: UI covering its edges, room to leave) — by the least movement, keeping
 * the zoom; `null` when they're in view already. Along an axis where they
 * don't fit, their start (left / top) is brought in instead, or, with
 * `tooLarge: "leave"`, that axis keeps its scroll.
 */
export const scrollBoundsIntoView = ({
  bounds,
  appState,
  offsets,
  tooLarge = "alignStart",
}: {
  bounds: Bounds | BoundsInView;
  appState: Viewport & View;
  offsets?: Offsets;
  tooLarge?: "alignStart" | "leave";
}): Pick<AppState, "scrollX" | "scrollY"> | null => {
  const { scrollX, scrollY, width, height } = appState;
  const viewLeft = offsets?.left ?? 0;
  const viewRight = width - (offsets?.right ?? 0);
  const viewTop = offsets?.top ?? 0;
  const viewBottom = height - (offsets?.bottom ?? 0);
  if (viewRight <= viewLeft || viewBottom <= viewTop) {
    return null;
  }
  // how far (screen px) to move a span to bring it within [start, end]
  const shift = (
    screenStart: number,
    screenEnd: number,
    start: number,
    end: number,
  ) => {
    if (screenEnd - screenStart > end - start) {
      return tooLarge === "alignStart" ? start - screenStart : 0;
    }
    if (screenEnd > end) {
      return end - screenEnd;
    }
    if (screenStart < start) {
      return start - screenStart;
    }
    return 0;
  };
  const box = getViewportBox(bounds, {
    ...appState,
    offsetLeft: 0,
    offsetTop: 0,
  });
  const dx = shift(box.left, box.right, viewLeft, viewRight);
  const dy = shift(box.top, box.bottom, viewTop, viewBottom);
  if (!dx && !dy) {
    return null;
  }
  const scroll = viewportVectorToSceneVector({ x: dx, y: dy }, appState);
  return {
    scrollX: scrollX + scroll.x,
    scrollY: scrollY + scroll.y,
  };
};

export const getScrollToContentState = (
  elements: readonly ExcalidrawElement[],
  appState: AppState,
): { scrollX: number; scrollY: number } => {
  elements = getVisibleElements(elements);

  if (!elements.length) {
    return {
      scrollX: 0,
      scrollY: 0,
    };
  }
  let [x1, y1, x2, y2] = getCommonBounds(elements);

  if (doBoundsExceedViewport(appState, [x1, y1, x2, y2])) {
    [x1, y1, x2, y2] = getClosestElementBounds(
      elements,
      viewportCoordsToSceneCoords(
        {
          clientX: appState.offsetLeft + appState.width / 2,
          clientY: appState.offsetTop + appState.height / 2,
        },
        appState,
      ),
    );
  }

  const centerX = (x1 + x2) / 2;
  const centerY = (y1 + y2) / 2;

  return centerScrollOn({
    scenePoint: { x: centerX, y: centerY },
    view: appState,
    zoom: appState.zoom,
  });
};
