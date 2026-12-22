import React from "react";

import {
  arrayToMap,
  getLevelAngle,
  KEYS,
  sceneCoordsToViewportCoords,
  viewportCoordsToSceneCoords,
} from "@excalidraw/common";
import { getElementAbsoluteCoords } from "@excalidraw/element";
import { pointFrom, pointRotateRads } from "@excalidraw/math";

import type { ViewpointFlip } from "@excalidraw/common";
import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { GlobalPoint, LocalPoint, Radians } from "@excalidraw/math";

import { Excalidraw } from "../index";
import { getNormalizedZoom } from "../scene";

import { API } from "./helpers/api";
import { Keyboard, Pointer } from "./helpers/ui";
import {
  mockBoundingClientRect,
  render,
  restoreOriginalGetBoundingClientRect,
  waitFor,
} from "./test-utils";

const { h } = window;
const mouse = new Pointer("mouse");

const WIDTH = 1200;
const HEIGHT = 800;
const ZOOM = 2;

const toRadians = (degrees: number) => ((degrees * Math.PI) / 180) as Radians;

const FLIPS: ViewpointFlip[] = [
  { horizontal: false, vertical: false },
  { horizontal: true, vertical: false },
  { horizontal: false, vertical: true },
  { horizontal: true, vertical: true },
];

const VIEWS = [30, 90, -135].flatMap((degrees) =>
  FLIPS.map((viewpointFlip) => ({
    degrees,
    viewpointFlip,
    viewpointRotation: toRadians(degrees),
  })),
);

/** the 4 directions of a drag on screen */
const DIRECTIONS = [
  [1, 1],
  [-1, 1],
  [-1, -1],
  [1, -1],
];

type ScreenPoint = { x: number; y: number };

const setup = async (view: {
  viewpointFlip: ViewpointFlip;
  viewpointRotation: Radians;
}) => {
  mockBoundingClientRect({
    width: WIDTH,
    height: HEIGHT,
    right: WIDTH,
    bottom: HEIGHT,
  });
  await render(<Excalidraw handleKeyboardGlobally />);
  await waitFor(() => expect(h.state.width).toBe(WIDTH));
  API.setAppState({
    zoom: { value: getNormalizedZoom(ZOOM) },
    scrollX: 25,
    scrollY: -30,
    ...view,
  });
};

const toScreen = ([sceneX, sceneY]: GlobalPoint): ScreenPoint =>
  sceneCoordsToViewportCoords({ sceneX, sceneY }, h.state);

const toScene = ({ x, y }: ScreenPoint) =>
  viewportCoordsToSceneCoords({ clientX: x, clientY: y }, h.state);

/** the corners of an element on screen: top left, top right, bottom right and
 * bottom left in its own frame */
const getScreenCorners = (element: ExcalidrawElement) => {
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
const getLevelScreenBox = (element: ExcalidrawElement) => {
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

const expectBox = (
  actual: ReturnType<typeof getLevelScreenBox>,
  a: ScreenPoint,
  b: ScreenPoint,
) => {
  expect(actual.left).toBeCloseTo(Math.min(a.x, b.x), 5);
  expect(actual.top).toBeCloseTo(Math.min(a.y, b.y), 5);
  expect(actual.right).toBeCloseTo(Math.max(a.x, b.x), 5);
  expect(actual.bottom).toBeCloseTo(Math.max(a.y, b.y), 5);
};

const drag = (from: ScreenPoint, to: ScreenPoint) => {
  mouse.downAt(from.x, from.y);
  mouse.moveTo((from.x + to.x) / 2, (from.y + to.y) / 2);
  mouse.moveTo(to.x, to.y);
};

/** an element with the level angle whose box on screen is centred at a point */
const createLevelElement = (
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

afterEach(() => {
  mouse.reset();
  Pointer.resetAll();
  restoreOriginalGetBoundingClientRect();
});

describe.each(VIEWS)(
  "MyOC regression: level drawing at $degrees degrees with the flip $viewpointFlip",
  ({ viewpointFlip, viewpointRotation }) => {
    beforeEach(async () => {
      await setup({ viewpointFlip, viewpointRotation });
    });

    describe("the selection box", () => {
      it.each(DIRECTIONS)("is the box of the drag (%s, %s)", (dx, dy) => {
        const from = { x: 600, y: 400 };
        const to = { x: 600 + dx * 200, y: 400 + dy * 90 };
        drag(from, to);
        expectBox(getLevelScreenBox(h.state.selectionElement!), from, to);
        mouse.up();
        expect(h.state.selectionElement).toBe(null);
      });

      it("picks what it covers, and not what only the box around it covers", () => {
        // on screen, the box goes from (400, 300) to (800, 500)
        const inside = createLevelElement(
          "rectangle",
          { x: 430, y: 330 },
          40,
          40,
        );
        const insideAlongCanvas = createLevelElement(
          "ellipse",
          { x: 740, y: 440 },
          60,
          60,
          { angle: 0 as Radians },
        );
        const acrossTheEdge = createLevelElement(
          "rectangle",
          { x: 800, y: 400 },
          60,
          60,
        );
        const aboveTheBox = createLevelElement(
          "diamond",
          { x: 600, y: 270 },
          40,
          40,
        );
        const besideTheBox = createLevelElement(
          "rectangle",
          { x: 840, y: 480 },
          40,
          40,
        );
        API.setElements([
          inside,
          insideAlongCanvas,
          acrossTheEdge,
          aboveTheBox,
          besideTheBox,
        ]);

        const select = (boxSelectionMode: "contain" | "overlap") => {
          API.setAppState({ boxSelectionMode, selectedElementIds: {} });
          drag({ x: 400, y: 300 }, { x: 800, y: 500 });
          mouse.up();
          return Object.keys(h.state.selectedElementIds).sort();
        };

        expect(select("contain")).toEqual(
          [inside.id, insideAlongCanvas.id].sort(),
        );
        expect(select("overlap")).toEqual(
          [inside.id, insideAlongCanvas.id, acrossTheEdge.id].sort(),
        );
      });

      it("picks the points of a line that it covers", () => {
        const start = toScene({ x: 410, y: 310 });
        const line = API.createElement({
          type: "line",
          x: start.x,
          y: start.y,
          points: [
            { x: 410, y: 310 },
            { x: 790, y: 310 },
            // above the box
            { x: 600, y: 280 },
            { x: 790, y: 490 },
          ].map((point) => {
            const { x, y } = toScene(point);
            return pointFrom<LocalPoint>(x - start.x, y - start.y);
          }),
        });
        API.setElements([line]);
        mouse.clickAt(600, 310);
        Keyboard.keyPress(KEYS.ENTER);
        expect(h.state.selectedLinearElement?.isEditing).toBe(true);
        // with Shift, a drag that starts on the line selects points
        Keyboard.withModifierKeys({ shift: true }, () => {
          drag({ x: 500, y: 307 }, { x: 800, y: 500 });
        });
        expect(h.state.selectedLinearElement?.selectedPointsIndices).toEqual([
          1, 3,
        ]);
        mouse.up();
      });
    });
  },
);
