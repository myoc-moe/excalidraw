import {
  createViewportBoxTest,
  sceneCoordsToViewportCoords,
  viewportBoxToSceneBounds,
} from "@excalidraw/common";

import type { Bounds, ViewportTransformState } from "@excalidraw/common";

/** The `a, b, c, d, e, f` of a CSS `matrix()`. */
export type Matrix = readonly [
  a: number,
  b: number,
  c: number,
  d: number,
  e: number,
  f: number,
];

type View = Omit<ViewportTransformState, "offsetLeft" | "offsetTop">;

const atOrigin = (view: View) => ({ ...view, offsetLeft: 0, offsetTop: 0 });

/** The transform that applies `inner` first and `outer` second. */
export const multiplyMatrices = (outer: Matrix, inner: Matrix): Matrix => {
  const [a, b, c, d, e, f] = outer;
  const [a2, b2, c2, d2, e2, f2] = inner;
  return [
    a * a2 + c * b2,
    b * a2 + d * b2,
    a * c2 + c * d2,
    b * c2 + d * d2,
    a * e2 + c * f2 + e,
    b * e2 + d * f2 + f,
  ];
};

export const invertMatrix = ([a, b, c, d, e, f]: Matrix): Matrix => {
  const determinant = a * d - b * c;
  return [
    d / determinant,
    -b / determinant,
    -c / determinant,
    a / determinant,
    (c * f - d * e) / determinant,
    (b * e - a * f) / determinant,
  ];
};

/** Whether the box from 0, 0 to `width`, `height` is still inside itself after
 * the transform, to half a px. */
export const isBoxInside = (
  [a, b, c, d, e, f]: Matrix,
  { width, height }: { width: number; height: number },
) =>
  [
    [0, 0],
    [width, 0],
    [0, height],
    [width, height],
  ].every(([x, y]) => {
    const x2 = a * x + c * y + e;
    const y2 = b * x + d * y + f;
    return x2 > -0.5 && y2 > -0.5 && x2 < width + 0.5 && y2 < height + 0.5;
  });

export const matrixToCSS = (matrix: Matrix) => `matrix(${matrix.join(", ")})`;

/** Scene coords to CSS px from the top left of the editor. */
export const getViewMatrix = (view: View): Matrix => {
  const toScreen = (sceneX: number, sceneY: number) =>
    sceneCoordsToViewportCoords({ sceneX, sceneY }, atOrigin(view));
  // around the point at the top left of an upright view, so that a scene far
  // from its origin loses no precision
  const x0 = -view.scrollX;
  const y0 = -view.scrollY;
  const origin = toScreen(x0, y0);
  const x = toScreen(x0 + 1, y0);
  const y = toScreen(x0, y0 + 1);
  const a = x.x - origin.x;
  const b = x.y - origin.y;
  const c = y.x - origin.x;
  const d = y.y - origin.y;
  return [a, b, c, d, origin.x - a * x0 - c * y0, origin.y - b * x0 - d * y0];
};

/** The bounding box in the scene of what the view shows. */
export const getViewBounds = (
  view: View & { width: number; height: number },
): Bounds =>
  viewportBoxToSceneBounds(
    { left: 0, top: 0, right: view.width, bottom: view.height },
    atOrigin(view),
  );

/** Tells which bounds in the scene show, at least partly, in a view with
 * `growth` times its width and height around the same middle. */
export const createGrownViewTest = (
  view: View & { width: number; height: number },
  growth: number,
) => {
  const x = (view.width * (growth - 1)) / 2;
  const y = (view.height * (growth - 1)) / 2;
  return createViewportBoxTest(
    { left: -x, top: -y, right: view.width + x, bottom: view.height + y },
    atOrigin(view),
  );
};
