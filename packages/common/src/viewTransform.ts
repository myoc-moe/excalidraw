import { normalizeRadians } from "@excalidraw/math";

import type { GlobalCoord, Radians } from "@excalidraw/math";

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
// is the orientation of the view: first its flips, then its rotation (clockwise).
// Use the helpers below for `V`, and `getViewpointAwareResizeCursor` for a
// cursor. An inverse undoes the rotation first, then the flips.
// -----------------------------------------------------------------------------

type Vector = { x: number; y: number };

export type ViewOrientation = {
  viewpointFlip?: ViewpointFlip;
  viewpointRotation: Radians;
};

export type ViewportTransformState = ViewOrientation & {
  zoom: Zoom;
  offsetLeft: number;
  offsetTop: number;
  scrollX: number;
  scrollY: number;
  width?: number;
  height?: number;
};

/** The same angle in the range of `viewpointRotation`, (-pi, pi]. */
export const normalizeViewRotation = (angle: Radians): Radians => {
  const normalized = normalizeRadians(angle);
  return (
    normalized > Math.PI
      ? normalized - 2 * Math.PI
      : // no -0
        normalized || 0
  ) as Radians;
};

/**
 * The angle in the scene of an element that is level on screen, in the range
 * [0, 2pi) of an element's angle. The view flips the element before it turns
 * it, so with one flip the angle has the sign of the rotation. With both flips
 * the element shows upside down, as it does in a view that is not turned.
 */
export const getLevelAngle = ({
  viewpointFlip,
  viewpointRotation,
}: ViewOrientation): Radians =>
  // no -0
  (normalizeRadians(
    (viewpointRotation *
      -getViewpointFlipSign(!!viewpointFlip?.horizontal) *
      getViewpointFlipSign(!!viewpointFlip?.vertical)) as Radians,
  ) || 0) as Radians;

/**
 * The orientation on screen of an element with an angle of its own: that of a
 * view in which the element shows the same without its angle.
 */
export const getElementOrientation = (
  angle: Radians,
  view: ViewOrientation,
): ViewOrientation => ({
  viewpointFlip: view.viewpointFlip,
  viewpointRotation: normalizeViewRotation(
    (view.viewpointRotation +
      angle *
        getViewpointFlipSign(!!view.viewpointFlip?.horizontal) *
        getViewpointFlipSign(!!view.viewpointFlip?.vertical)) as Radians,
  ),
});

const rotateVector = ({ x, y }: Vector, angle: number): Vector => {
  if (!angle) {
    return { x, y };
  }
  // without the float noise of a right angle, so that it gives exact numbers
  const denoise = (value: number) => (Math.abs(value) < 1e-12 ? 0 : value);
  const cos = denoise(Math.cos(angle));
  const sin = denoise(Math.sin(angle));
  return { x: x * cos - y * sin, y: x * sin + y * cos };
};

const flipVector = (
  { x, y }: Vector,
  viewpointFlip: ViewpointFlip | undefined,
): Vector => ({
  x: x * getViewpointFlipSign(!!viewpointFlip?.horizontal),
  y: y * getViewpointFlipSign(!!viewpointFlip?.vertical),
});

/** The screen direction of a scene vector. The length does not change. */
export const sceneToViewDirection = (
  vector: Vector,
  { viewpointFlip, viewpointRotation }: ViewOrientation,
): Vector => rotateVector(flipVector(vector, viewpointFlip), viewpointRotation);

/** The scene direction of a screen vector. The length does not change. */
export const viewToSceneDirection = (
  vector: Vector,
  { viewpointFlip, viewpointRotation }: ViewOrientation,
): Vector =>
  flipVector(rotateVector(vector, -viewpointRotation), viewpointFlip);

/**
 * The scene vector without its smaller part on screen, so that it points along
 * one axis of the screen.
 */
export const lockToViewAxis = (
  vector: Vector,
  view: ViewOrientation,
): Vector => {
  const { x, y } = sceneToViewDirection(vector, view);
  return viewToSceneDirection(
    {
      x: Math.abs(x) < Math.abs(y) ? 0 : x,
      y: Math.abs(x) > Math.abs(y) ? 0 : y,
    },
    view,
  );
};

/** The screen vector, in px, of a scene vector. */
export const sceneVectorToViewportVector = (
  vector: Vector,
  view: ViewOrientation & { zoom: Zoom },
): Vector => {
  const { x, y } = sceneToViewDirection(vector, view);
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
  const { x, y } = viewToSceneDirection(vector, view);
  return { x: x / view.zoom.value, y: y / view.zoom.value };
};

type ViewBox = Pick<ViewportTransformState, "width" | "height"> &
  ViewOrientation;

const rotateAboutViewCentre = (
  point: Vector,
  { width, height }: ViewBox,
  angle: number,
): Vector => {
  if (!angle || width === undefined || height === undefined) {
    return point;
  }
  const { x, y } = rotateVector(
    { x: point.x - width / 2, y: point.y - height / 2 },
    angle,
  );
  return { x: x + width / 2, y: y + height / 2 };
};

const flipAboutViewCentre = (
  { x, y }: Vector,
  { width, height, viewpointFlip }: ViewBox,
): Vector => ({
  x: viewpointFlip?.horizontal && width !== undefined ? width - x : x,
  y: viewpointFlip?.vertical && height !== undefined ? height - y : y,
});

/**
 * Where a screen point would be if the view was upright. The point is relative
 * to the top left of the view, and the view turns about its centre.
 */
export const viewportPointToUprightPoint = (
  point: Vector,
  view: ViewBox,
): Vector =>
  flipAboutViewCentre(
    rotateAboutViewCentre(point, view, -view.viewpointRotation),
    view,
  );

/** The inverse of `viewportPointToUprightPoint`. */
export const uprightPointToViewportPoint = (
  point: Vector,
  view: ViewBox,
): Vector =>
  rotateAboutViewCentre(
    flipAboutViewCentre(point, view),
    view,
    view.viewpointRotation,
  );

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
  const { x, y } = uprightPointToViewportPoint(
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
  const a = viewportCoordsToSceneCoords({ clientX: left, clientY: top }, view);
  const b = viewportCoordsToSceneCoords({ clientX: right, clientY: top }, view);
  const c = viewportCoordsToSceneCoords(
    { clientX: right, clientY: bottom },
    view,
  );
  const d = viewportCoordsToSceneCoords(
    { clientX: left, clientY: bottom },
    view,
  );
  return [
    Math.min(a.x, b.x, c.x, d.x),
    Math.min(a.y, b.y, c.y, d.y),
    Math.max(a.x, b.x, c.x, d.x),
    Math.max(a.y, b.y, c.y, d.y),
  ];
};

/**
 * The screen bounding box, in client coords, of a scene box
 * `[minX, minY, maxX, maxY]`.
 */
export const sceneBoundsToViewportBox = (
  [x1, y1, x2, y2]: readonly [
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
  ],
  view: ViewportTransformState,
): { left: number; top: number; right: number; bottom: number } => {
  const corners = [
    [x1, y1],
    [x2, y1],
    [x2, y2],
    [x1, y2],
  ].map(([sceneX, sceneY]) =>
    sceneCoordsToViewportCoords({ sceneX, sceneY }, view),
  );
  const xs = corners.map(({ x }) => x);
  const ys = corners.map(({ y }) => y);
  return {
    left: Math.min(...xs),
    top: Math.min(...ys),
    right: Math.max(...xs),
    bottom: Math.max(...ys),
  };
};

/**
 * Tells which scene bounds are at least partly in a screen box, in client
 * coords. The scene bounds of the box alone are not enough in a turned view:
 * they are larger than what it shows.
 */
export const createViewportBoxTest = (
  box: { left: number; top: number; right: number; bottom: number },
  view: ViewportTransformState,
) => {
  const [minX, minY, maxX, maxY] = viewportBoxToSceneBounds(box, view);
  const halfWidth = (box.right - box.left) / 2;
  const halfHeight = (box.bottom - box.top) / 2;
  const middle = {
    clientX: box.left + halfWidth,
    clientY: box.top + halfHeight,
  };
  const { x: middleX, y: middleY } = viewportCoordsToSceneCoords(middle, view);
  // Where one unit of the scene goes on the screen. Only once: the test runs for
  // each element of a scene, on each frame of a pan.
  const getStep = (x: number, y: number) => {
    const step = sceneCoordsToViewportCoords(
      { sceneX: middleX + x, sceneY: middleY + y },
      view,
    );
    return [step.x - middle.clientX, step.y - middle.clientY];
  };
  const [a, b] = getStep(1, 0);
  const [c, d] = getStep(0, 1);
  return ([x1, y1, x2, y2]: readonly [
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
  ]) => {
    if (minX > x2 || minY > y2 || maxX < x1 || maxY < y1) {
      return false;
    }
    if (!view.viewpointRotation) {
      return true;
    }
    // from the middle of the screen box to the middle of the bounds
    const x = (x1 + x2) / 2 - middleX;
    const y = (y1 + y2) / 2 - middleY;
    const width = (x2 - x1) / 2;
    const height = (y2 - y1) / 2;
    return (
      Math.abs(a * x + c * y) <=
        halfWidth + Math.abs(a) * width + Math.abs(c) * height &&
      Math.abs(b * x + d * y) <=
        halfHeight + Math.abs(b) * width + Math.abs(d) * height
    );
  };
};

/**
 * The view with its rotation rounded to a quarter turn. The axes of the scene
 * are then axes of the screen, so each side of a scene box is one side of the
 * screen: the side that it is nearest to in the turned view.
 */
export const roundViewToQuarterTurn = ({
  viewpointFlip,
  viewpointRotation,
}: ViewOrientation): ViewOrientation => ({
  viewpointFlip,
  viewpointRotation: (Math.round(viewpointRotation / (Math.PI / 2)) *
    (Math.PI / 2)) as Radians,
});

/**
 * The corner of a scene box that shows at a corner of the box on screen. In a
 * turned view, up to 45 degrees off a quarter turn.
 */
export const getSceneBoxVisualCorner = (
  {
    x,
    y,
    width,
    height,
  }: { x: number; y: number; width: number; height: number },
  corner: "topLeft" | "bottomLeft",
  view: ViewOrientation,
): Vector => {
  const direction = viewToSceneDirection(
    { x: -1, y: corner === "topLeft" ? -1 : 1 },
    roundViewToQuarterTurn(view),
  );
  return {
    x: direction.x > 0 ? x + width : x,
    y: direction.y > 0 ? y + height : y,
  };
};

/** The corner of a scene box that shows at its top left on screen. */
export const getSceneBoxVisualTopLeft = (
  box: { x: number; y: number; width: number; height: number },
  view: ViewOrientation,
): Vector => getSceneBoxVisualCorner(box, "topLeft", view);

const flipContext = (
  context: CanvasRenderingContext2D,
  viewpointFlip: ViewpointFlip | undefined,
) => {
  if (viewpointFlip?.horizontal || viewpointFlip?.vertical) {
    context.scale(
      getViewpointFlipSign(viewpointFlip.horizontal),
      getViewpointFlipSign(viewpointFlip.vertical),
    );
  }
};

/** Turns the axes of a canvas context to the orientation of the view. */
export const applyViewOrientation = (
  context: CanvasRenderingContext2D,
  { viewpointFlip, viewpointRotation }: ViewOrientation,
) => {
  // the last call is the first one to act on what is drawn
  if (viewpointRotation) {
    context.rotate(viewpointRotation);
  }
  flipContext(context, viewpointFlip);
};

/**
 * Cancels `applyViewOrientation`, to draw something upright and unmirrored on
 * a canvas that the view turns.
 */
export const undoViewOrientation = (
  context: CanvasRenderingContext2D,
  { viewpointFlip, viewpointRotation }: ViewOrientation,
) => {
  flipContext(context, viewpointFlip);
  if (viewpointRotation) {
    context.rotate(-viewpointRotation);
  }
};

/** `applyViewOrientation` as a CSS transform. Empty for an upright view. */
export const getViewOrientationCSS = ({
  viewpointFlip,
  viewpointRotation,
}: ViewOrientation) =>
  [
    viewpointRotation && `rotate(${viewpointRotation}rad)`,
    (viewpointFlip?.horizontal || viewpointFlip?.vertical) &&
      `scale(${getViewpointFlipSign(
        viewpointFlip.horizontal,
      )}, ${getViewpointFlipSign(viewpointFlip.vertical)})`,
  ]
    .filter(Boolean)
    .join(" ");
