import React from "react";

import { KEYS } from "@excalidraw/common";
import { pointFrom } from "@excalidraw/math";

import type { ExcalidrawLinearElement } from "@excalidraw/element/types";
import type { LocalPoint, Radians } from "@excalidraw/math";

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

    it("lines a new frame up with the canvas", () => {
      UI.clickTool("frame");
      drag({ x: 600, y: 400 }, { x: 800, y: 500 });
      mouse.up();
      expect(h.elements[0].type).toBe("frame");
      expect(h.elements[0].angle).toBe(0);
    });
  },
);
