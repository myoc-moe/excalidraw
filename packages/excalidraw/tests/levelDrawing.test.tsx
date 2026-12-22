import React from "react";

import {
  CLASSES,
  getLevelAngle,
  KEYS,
  normalizeViewRotation,
} from "@excalidraw/common";
import {
  deepCopyElement,
  getCommonBounds,
  transformElements,
} from "@excalidraw/element";
import { pointFrom } from "@excalidraw/math";

import type {
  ExcalidrawElement,
  ExcalidrawLinearElement,
  NonDeletedExcalidrawElement,
} from "@excalidraw/element/types";
import type { LocalPoint, Radians } from "@excalidraw/math";

import { convertElementTypePopupAtom } from "../components/ConvertElementTypePopup";
import { editorJotaiStore } from "../editor-jotai";
import { Excalidraw } from "../index";

import { API } from "./helpers/api";
import {
  cleanUpLevelView,
  createLevelElement,
  DIRECTIONS,
  drag,
  expectBox,
  getLevelScreenBox,
  LEVEL_VIEWS,
  mouse,
  setupLevelView,
  toScene,
  toScreen,
  ZOOM,
} from "./helpers/levelView";
import { Keyboard, UI } from "./helpers/ui";
import { TEXT_EDITOR_SELECTOR } from "./queries/dom";
import { act, GlobalTestState } from "./test-utils";

import type { ScreenPoint } from "./helpers/levelView";

const { h } = window;

afterEach(cleanUpLevelView);

describe.each(LEVEL_VIEWS)(
  "MyOC regression: level drawing at $degrees degrees with the flip $viewpointFlip",
  ({ viewpointFlip, viewpointRotation }) => {
    beforeEach(async () => {
      await setupLevelView(<Excalidraw handleKeyboardGlobally />, {
        viewpointFlip,
        viewpointRotation,
      });
    });

    describe("the selection box", () => {
      it("is the box of the drag, in each direction", () => {
        for (const [dx, dy] of DIRECTIONS) {
          const from = { x: 600, y: 400 };
          const to = { x: 600 + dx * 200, y: 400 + dy * 90 };
          drag(from, to);
          expectBox(getLevelScreenBox(h.state.selectionElement!), from, to);
          mouse.up();
          expect(h.state.selectionElement).toBe(null);
        }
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

    describe("a new shape", () => {
      const from = { x: 600, y: 400 };

      it.each(["rectangle", "diamond", "ellipse"] as const)(
        "%s is the box of the drag, in each direction",
        (type) => {
          for (const [dx, dy] of DIRECTIONS) {
            API.setElements([]);
            UI.clickTool(type);
            const to = { x: 600 + dx * 200, y: 400 + dy * 90 };
            drag(from, to);
            mouse.up();
            expect(h.elements.length).toBe(1);
            expect(h.elements[0].type).toBe(type);
            expectBox(getLevelScreenBox(h.elements[0]), from, to);
          }
        },
      );

      it("stays level with Shift and with Alt", () => {
        for (const [dx, dy] of DIRECTIONS) {
          const to = { x: 600 + dx * 200, y: 400 + dy * 90 };
          API.setElements([]);
          UI.clickTool("rectangle");
          Keyboard.withModifierKeys({ shift: true }, () => {
            drag(from, to);
            mouse.up();
          });
          // a square, as large as the longer side
          expectBox(getLevelScreenBox(h.elements[0]), from, {
            x: to.x,
            y: 400 + dy * 200,
          });

          API.setElements([]);
          UI.clickTool("rectangle");
          Keyboard.withModifierKeys({ alt: true }, () => {
            drag(from, to);
            mouse.up();
          });
          // from the centre
          expectBox(
            getLevelScreenBox(h.elements[0]),
            { x: 600 - dx * 200, y: 400 - dy * 90 },
            to,
          );
        }
      });

      it("is not left behind by a drag along one axis", () => {
        // also at an angle whose sine and cosine are not round
        for (const turn of [0, 7]) {
          API.setAppState({
            viewpointRotation: (viewpointRotation +
              (turn * Math.PI) / 180) as Radians,
          });
          for (const to of [
            { x: 800, y: 400 },
            { x: 600, y: 250 },
          ]) {
            UI.clickTool("rectangle");
            drag(from, to);
            mouse.up();
            expect(h.elements).toEqual([]);
          }
        }
      });

      it("has two opposite corners on the grid", () => {
        API.setAppState({ gridModeEnabled: true, gridSize: 20 });
        UI.clickTool("rectangle");
        drag(from, { x: 753, y: 517 });
        mouse.up();
        const box = getLevelScreenBox(h.elements[0]);
        const isOnGrid = (point: ScreenPoint) => {
          const { x, y } = toScene(point);
          return [x, y].every(
            (value) => Math.abs(value / 20 - Math.round(value / 20)) < 1e-6,
          );
        };
        expect(
          (isOnGrid({ x: box.left, y: box.top }) &&
            isOnGrid({ x: box.right, y: box.bottom })) ||
            (isOnGrid({ x: box.left, y: box.bottom }) &&
              isOnGrid({ x: box.right, y: box.top })),
        ).toBe(true);
      });

      it("snaps the corner at the pointer to an object, with a guide", () => {
        const to = { x: 760, y: 500 };
        const corner = toScene(to);
        // 2 to the right, in the scene, of where the pointer goes
        const reference = API.createElement({
          type: "rectangle",
          x: corner.x + 2,
          y: corner.y + 60,
          width: 10,
          height: 10,
        });
        API.setElements([reference]);
        API.setAppState({ objectsSnapModeEnabled: true });
        UI.clickTool("rectangle");
        drag(from, to);
        mouse.moveTo(to.x, to.y);
        const snapped = toScreen(pointFrom(corner.x + 2, corner.y));
        expectBox(getLevelScreenBox(h.state.newElement!), from, snapped);
        expect(
          h.state.snapLines.some(
            (line) =>
              line.type === "points" &&
              line.points.every(([x]) => Math.abs(x - (corner.x + 2)) < 0.1),
          ),
        ).toBe(true);
        mouse.up();
      });
    });

    describe("a sticky note", () => {
      it("is level after a drag, in each direction", () => {
        const from = { x: 600, y: 400 };
        for (const [dx, dy] of DIRECTIONS) {
          const dragNote = (width: number, height: number) => {
            API.setElements([]);
            UI.clickTool("stickynote");
            drag(from, { x: 600 + dx * width, y: 400 + dy * height });
            mouse.up();
            const [note] = h.elements;
            Keyboard.exitTextEditor(
              document.querySelector(TEXT_EDITOR_SELECTOR)!,
            );
            return note;
          };
          // proportional, as large as the longer side
          expectBox(getLevelScreenBox(dragNote(340, 300)), from, {
            x: 600 + dx * 340,
            y: 400 + dy * 340,
          });

          // up to the minimum, away from the origin
          const small = dragNote(30, 30);
          expect(small.width * ZOOM).toBeGreaterThan(30);
          expectBox(getLevelScreenBox(small), from, {
            x: 600 + dx * small.width * ZOOM,
            y: 400 + dy * small.height * ZOOM,
          });
        }
      });

      it("is level and centred at a click, with a label that follows it", () => {
        UI.clickTool("stickynote");
        mouse.clickAt(600, 400);
        const [note, label] = h.elements;
        const box = getLevelScreenBox(note);
        expect((box.left + box.right) / 2).toBeCloseTo(600, 5);
        expect((box.top + box.bottom) / 2).toBeCloseTo(400, 5);
        expect(label.type).toBe("text");
        expect(label.angle).toBe(note.angle);
      });
    });

    describe("an autoshape", () => {
      const sketch = (points: ScreenPoint[]) => {
        UI.clickTool("autoshape");
        mouse.downAt(points[0].x, points[0].y);
        for (const { x, y } of points.slice(1)) {
          mouse.moveTo(x, y);
        }
        mouse.up();
      };

      const path = (...corners: [number, number][]) =>
        corners.slice(1).flatMap(([x, y], index) => {
          const [fromX, fromY] = corners[index];
          return Array.from({ length: 20 }, (_, i) => ({
            x: fromX + ((x - fromX) * i) / 19,
            y: fromY + ((y - fromY) * i) / 19,
          }));
        });

      it("is the shape that shows on screen, and level", () => {
        sketch(
          path([400, 300], [700, 300], [700, 500], [400, 500], [400, 301]),
        );
        sketch(
          path([900, 200], [1000, 300], [900, 400], [800, 300], [899, 201]),
        );
        expect(h.elements.map(({ type }) => type)).toEqual([
          "rectangle",
          "diamond",
        ]);
        const [rectangle, diamond] = h.elements.map(getLevelScreenBox);
        expect(rectangle.left).toBeCloseTo(400, 0);
        expect(rectangle.bottom).toBeCloseTo(500, 0);
        expect(diamond.left).toBeCloseTo(800, 0);
        expect(diamond.bottom).toBeCloseTo(400, 0);
      });

      it("puts a line where it was drawn", () => {
        sketch(path([400, 300], [700, 380]));
        const [line] = h.elements as ExcalidrawLinearElement[];
        expect(line.type).toBe("line");
        expect(line.angle).toBe(0);
        const start = toScreen(pointFrom(line.x, line.y));
        const [, [endX, endY]] = line.points;
        const end = toScreen(pointFrom(line.x + endX, line.y + endY));
        expect(start.x).toBeCloseTo(400, 0);
        expect(start.y).toBeCloseTo(300, 0);
        expect(end.x).toBeCloseTo(700, 0);
        expect(end.y).toBeCloseTo(380, 0);
      });
    });

    describe("Shift on a line", () => {
      const getScreenAngle = (a: ScreenPoint, b: ScreenPoint) =>
        (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;

      const getPoints = (element: ExcalidrawElement) => {
        const line = element as ExcalidrawLinearElement;
        return line.points.map(([x, y]) =>
          toScreen(pointFrom(line.x + x, line.y + y)),
        );
      };

      it("locks a new line and arrow to screen directions", () => {
        // a view angle that is not a step of the lock too
        for (const turn of [0, -20]) {
          API.setAppState({
            viewpointRotation: (viewpointRotation +
              (turn * Math.PI) / 180) as Radians,
          });
          for (const type of ["line", "arrow"] as const) {
            for (const [dx, dy, degrees] of [
              [200, 8, 0],
              [-5, 200, 90],
              [-200, -190, -135],
              [200, -120, -30],
            ]) {
              API.setElements([]);
              UI.clickTool(type);
              Keyboard.withModifierKeys({ shift: true }, () => {
                drag({ x: 600, y: 400 }, { x: 600 + dx, y: 400 + dy });
                mouse.up();
              });
              const [start, end] = getPoints(h.elements[0]);
              expect(start.x).toBeCloseTo(600, 3);
              expect(start.y).toBeCloseTo(400, 3);
              expect(getScreenAngle(start, end)).toBeCloseTo(degrees, 3);
            }
          }
        }
      });

      it("locks a dragged point to screen directions", () => {
        const start = toScene({ x: 600, y: 400 });
        const end = toScene({ x: 800, y: 473 });
        const line = API.createElement({
          type: "line",
          x: start.x,
          y: start.y,
          points: [
            pointFrom<LocalPoint>(0, 0),
            pointFrom<LocalPoint>(end.x - start.x, end.y - start.y),
          ],
        });
        API.setElements([line]);
        mouse.clickAt(700, 436.5);
        Keyboard.withModifierKeys({ shift: true }, () => {
          drag({ x: 800, y: 473 }, { x: 820, y: 280 });
          mouse.up();
        });
        const [a, b] = getPoints(h.elements[0]);
        expect(getScreenAngle(a, b)).toBeCloseTo(-30, 3);
      });

      it("locks a level line to the nearest step", () => {
        const start = toScene({ x: 600, y: 400 });
        const end = toScene({ x: 800, y: 400 });
        for (const [y, degrees] of [
          [435, 15], // at 10 degrees
          [380, 0], // at -6 degrees
        ]) {
          API.setElements([
            API.createElement({
              type: "line",
              x: start.x,
              y: start.y,
              points: [
                pointFrom<LocalPoint>(0, 0),
                pointFrom<LocalPoint>(end.x - start.x, end.y - start.y),
              ],
            }),
          ]);
          API.setAppState({
            selectedElementIds: {},
            selectedLinearElement: null,
          });
          mouse.clickAt(700, 400);
          Keyboard.withModifierKeys({ shift: true }, () => {
            drag({ x: 800, y: 400 }, { x: 800, y });
            mouse.up();
          });
          const [a, b] = getPoints(h.elements[0]);
          expect(getScreenAngle(a, b)).toBeCloseTo(degrees, 3);
        }
      });
    });

    describe("a popup at a level element", () => {
      it("is at the corner that shows", () => {
        const shape = createLevelElement(
          "rectangle",
          { x: 600, y: 400 },
          300,
          80,
          { link: "https://example.com" },
        );
        API.setElements([shape]);
        API.setSelectedElements([shape]);
        const { container } = GlobalTestState.renderResult;

        API.setAppState({ showHyperlinkPopup: "info" });
        const link = container.querySelector<HTMLElement>(
          ".excalidraw-hyperlinkContainer",
        )!;
        // 380 wide, 85 above
        expect(parseFloat(link.style.left)).toBeCloseTo(600 - 190);
        expect(parseFloat(link.style.top)).toBeCloseTo(360 - 85);

        act(() =>
          editorJotaiStore.set(convertElementTypePopupAtom, { type: "panel" }),
        );
        API.setAppState({ showHyperlinkPopup: false });
        const switcher = container.querySelector<HTMLElement>(
          `.${CLASSES.CONVERT_ELEMENT_TYPE_POPUP}`,
        )!;
        // the gaps to the element
        expect(parseFloat(switcher.style.left) + 8).toBeCloseTo(450);
        expect(parseFloat(switcher.style.top) - 18 * ZOOM).toBeCloseTo(440);
        act(() => editorJotaiStore.set(convertElementTypePopupAtom, null));

        API.setElements([{ ...shape, locked: true }]);
        API.setAppState({ activeLockedId: shape.id });
        const unlock = container.querySelector<HTMLElement>(".UnlockPopup")!;
        expect(parseFloat(unlock.style.left)).toBeCloseTo(450);
        expect(h.state.height - parseFloat(unlock.style.bottom)).toBeCloseTo(
          360 - 12,
        );
      });
    });

    it("lines a new frame up with the canvas", () => {
      UI.clickTool("frame");
      drag({ x: 600, y: 400 }, { x: 800, y: 500 });
      mouse.up();
      expect(h.elements[0].type).toBe("frame");
      expect(h.elements[0].angle).toBe(0);
    });
  },
);

describe.each(
  [20, 30, 90].flatMap((degrees) =>
    [false, true].flatMap((horizontal) =>
      [false, true].map((vertical) => ({
        viewpointRotation: ((degrees * Math.PI) / 180) as Radians,
        viewpointFlip: { horizontal, vertical },
      })),
    ),
  ),
)("MyOC regression: Shift on elements in a turned view: %j", (view) => {
  const STEP = Math.PI / 12;

  beforeEach(async () => {
    await setupLevelView(<Excalidraw />, view);
  });

  /** how far an angle is from a 15 degree step on screen */
  const getDistanceToStep = (angle: number) => {
    const steps = (angle - getLevelAngle(h.state)) / STEP;
    return Math.abs(steps - Math.round(steps));
  };

  /** drags the rotation handle of the elements to an angle about their centre */
  const rotateTo = (elements: NonDeletedExcalidrawElement[], angle: number) => {
    const [x1, y1, x2, y2] = getCommonBounds(elements);
    const centre = { x: (x1 + x2) / 2, y: (y1 + y2) / 2 };
    transformElements(
      new Map(
        elements.map((element) => [element.id, deepCopyElement(element)]),
      ),
      "rotation",
      elements,
      h.app.scene,
      true,
      false,
      false,
      centre.x + Math.sin(angle) * 500,
      centre.y - Math.cos(angle) * 500,
      centre.x,
      centre.y,
      h.app.renderEnvironment,
      getLevelAngle(h.state),
    );
  };

  it("steps the angle of one element from level", () => {
    for (const angle of [0.03, 1.1, 2.7, 4.4, 6.2]) {
      const element = API.createElement({
        type: "rectangle",
        width: 200,
        height: 100,
      });
      API.setElements([element]);
      rotateTo([element], angle);
      expect(getDistanceToStep(element.angle)).toBeCloseTo(0);
      expect(
        Math.abs(normalizeViewRotation((element.angle - angle) as Radians)),
      ).toBeLessThanOrEqual(STEP / 2 + 1e-6);
    }
  });

  it("steps the slope of a line from level", () => {
    for (const elements of [1, 2]) {
      const lines = Array.from({ length: elements }, (_, index) =>
        API.createElement({
          type: "arrow",
          x: index * 300,
          width: 200,
          height: 70,
          points: [pointFrom<LocalPoint>(0, 0), pointFrom<LocalPoint>(200, 70)],
        }),
      );
      API.setElements(lines);
      rotateTo(lines, 0.4);
      for (const line of lines) {
        expect(getDistanceToStep(line.angle + Math.atan2(70, 200))).toBeCloseTo(
          0,
        );
      }
    }
  });

  it.each(["along the canvas", "level"])(
    "steps several elements that are %s from level",
    (start) => {
      const angle = start === "level" ? getLevelAngle(h.state) : (0 as Radians);
      for (const turn of [0.03, 1.1, 4.4]) {
        const elements = [0, 300].map((x) =>
          API.createElement({
            type: "rectangle",
            x,
            width: 200,
            height: 100,
            angle,
          }),
        );
        API.setElements(elements);
        rotateTo(elements, turn);
        for (const element of elements) {
          expect(getDistanceToStep(element.angle)).toBeCloseTo(0);
        }
      }
    },
  );

  it("moves an element along one axis of the screen", () => {
    for (const [dx, dy] of [
      [80, 30],
      [-20, 90],
    ]) {
      const element = API.createElement({
        type: "rectangle",
        width: 100,
        height: 100,
        backgroundColor: "red",
      });
      API.setElements([element]);
      const before = toScreen(pointFrom(50, 50));
      Keyboard.withModifierKeys({ shift: true }, () => {
        mouse.downAt(before.x, before.y);
        mouse.moveTo(before.x + dx, before.y + dy);
        mouse.upAt(before.x + dx, before.y + dy);
      });
      const [moved] = h.elements;
      const after = toScreen(pointFrom(moved.x + 50, moved.y + 50));
      const isHorizontal = Math.abs(dx) > Math.abs(dy);
      expect(after.x - before.x).toBeCloseTo(isHorizontal ? dx : 0);
      expect(after.y - before.y).toBeCloseTo(isHorizontal ? 0 : dy);
    }
  });
});
