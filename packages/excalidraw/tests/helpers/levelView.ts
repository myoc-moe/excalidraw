import {
  arrayToMap,
  getLevelAngle,
  sceneCoordsToViewportCoords,
  viewportCoordsToSceneCoords,
} from "@excalidraw/common";
import { getElementAbsoluteCoords } from "@excalidraw/element";
import { pointFrom, pointRotateRads } from "@excalidraw/math";

import type { ViewpointFlip } from "@excalidraw/common";
import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { GlobalPoint, Radians } from "@excalidraw/math";

import { getNormalizedZoom } from "../../scene";

import {
  mockBoundingClientRect,
  render,
  restoreOriginalGetBoundingClientRect,
  waitFor,
} from "../test-utils";

import { API } from "./api";
import { Pointer } from "./ui";

const { h } = window;

export const mouse = new Pointer("mouse");

const WIDTH = 1200;
const HEIGHT = 800;
export const ZOOM = 2;

const toRadians = (degrees: number) => ((degrees * Math.PI) / 180) as Radians;

const FLIPS: ViewpointFlip[] = [
  { horizontal: false, vertical: false },
  { horizontal: true, vertical: false },
  { horizontal: false, vertical: true },
  { horizontal: true, vertical: true },
];

export const LEVEL_VIEWS = [
  ...[30, 90].flatMap((degrees) =>
    FLIPS.map((viewpointFlip) => ({ degrees, viewpointFlip })),
  ),
  { degrees: -135, viewpointFlip: FLIPS[1] },
].map((view) => ({ ...view, viewpointRotation: toRadians(view.degrees) }));

/** the 4 directions of a drag on screen */
export const DIRECTIONS = [
  [1, 1],
  [-1, 1],
  [-1, -1],
  [1, -1],
];

export type ScreenPoint = { x: number; y: number };

export const setupLevelView = async (
  editor: React.ReactElement,
  view: { viewpointFlip: ViewpointFlip; viewpointRotation: Radians },
) => {
  mockBoundingClientRect({
    width: WIDTH,
    height: HEIGHT,
    right: WIDTH,
    bottom: HEIGHT,
  });
  await render(editor);
  await waitFor(() => expect(h.state.width).toBe(WIDTH));
  API.setAppState({
    zoom: { value: getNormalizedZoom(ZOOM) },
    scrollX: 25,
    scrollY: -30,
    ...view,
  });
};

export const toScreen = ([sceneX, sceneY]: GlobalPoint): ScreenPoint =>
  sceneCoordsToViewportCoords({ sceneX, sceneY }, h.state);

export const toScene = ({ x, y }: ScreenPoint) =>
  viewportCoordsToSceneCoords({ clientX: x, clientY: y }, h.state);

/** the corners of an element on screen: top left, top right, bottom right and
 * bottom left in its own frame */
export const getScreenCorners = (element: ExcalidrawElement) => {
  const [x1, y1, x2, y2, cx, cy] = getElementAbsoluteCoords(
    element,
    arrayToMap(h.elements),
  );
  return [
    [x1, y1],
    [x2, y1],
    [x2, y2],
    [x1, y2],
  ].map(([x, y]) =>
    toScreen(
      pointRotateRads(
        pointFrom<GlobalPoint>(x, y),
        pointFrom<GlobalPoint>(cx, cy),
        element.angle,
      ),
    ),
  );
};

/** the box on screen of an element whose edges have to be level there */
export const getLevelScreenBox = (element: ExcalidrawElement) => {
  const [topLeft, topRight, bottomRight, bottomLeft] =
    getScreenCorners(element);
  expect(topLeft.y).toBeCloseTo(topRight.y, 5);
  expect(bottomLeft.y).toBeCloseTo(bottomRight.y, 5);
  expect(topLeft.x).toBeCloseTo(bottomLeft.x, 5);
  return {
    left: Math.min(topLeft.x, bottomRight.x),
    top: Math.min(topLeft.y, bottomRight.y),
    right: Math.max(topLeft.x, bottomRight.x),
    bottom: Math.max(topLeft.y, bottomRight.y),
  };
};

export const expectBox = (
  actual: ReturnType<typeof getLevelScreenBox>,
  a: ScreenPoint,
  b: ScreenPoint,
) => {
  expect(actual.left).toBeCloseTo(Math.min(a.x, b.x), 5);
  expect(actual.top).toBeCloseTo(Math.min(a.y, b.y), 5);
  expect(actual.right).toBeCloseTo(Math.max(a.x, b.x), 5);
  expect(actual.bottom).toBeCloseTo(Math.max(a.y, b.y), 5);
};

export const drag = (from: ScreenPoint, to: ScreenPoint) => {
  mouse.downAt(from.x, from.y);
  mouse.moveTo((from.x + to.x) / 2, (from.y + to.y) / 2);
  mouse.moveTo(to.x, to.y);
};

/** an element with the level angle whose box on screen is centred at a point */
export const createLevelElement = (
  type: "rectangle" | "ellipse" | "diamond",
  center: ScreenPoint,
  width: number,
  height: number,
  props: Partial<ExcalidrawElement> = {},
) => {
  const { x, y } = toScene(center);
  return API.createElement({
    type,
    x: x - width / ZOOM / 2,
    y: y - height / ZOOM / 2,
    width: width / ZOOM,
    height: height / ZOOM,
    angle: getLevelAngle(h.state),
    ...(props as object),
  });
};

export const cleanUpLevelView = () => {
  mouse.reset();
  Pointer.resetAll();
  restoreOriginalGetBoundingClientRect();
};
