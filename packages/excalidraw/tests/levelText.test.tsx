import React from "react";
import { vi } from "vitest";

import { getLevelAngle, KEYS } from "@excalidraw/common";
import { pointFrom } from "@excalidraw/math";

import type {
  ExcalidrawArrowElement,
  ExcalidrawElement,
  ExcalidrawTextElement,
  NonDeletedExcalidrawElement,
} from "@excalidraw/element/types";
import type { LocalPoint } from "@excalidraw/math";

import { createPasteEvent, serializeAsClipboardJSON } from "../clipboard";
import { Excalidraw } from "../index";

import { API } from "./helpers/api";
import {
  cleanUpLevelView,
  createLevelElement,
  drag,
  getLevelScreenBox,
  getScreenCorners,
  LEVEL_VIEWS,
  mouse,
  setupLevelView,
  toScene,
  toScreen,
  ZOOM,
} from "./helpers/levelView";
import { mockMultipleHTMLImageElements } from "./helpers/mocks";
import { Keyboard, UI } from "./helpers/ui";
import { getTextEditor, updateTextEditor } from "./queries/dom";
import { act, GlobalTestState, waitFor } from "./test-utils";

import type { ScreenPoint } from "./helpers/levelView";

const { h } = window;

afterEach(cleanUpLevelView);

const expectNear = (a: ScreenPoint, b: ScreenPoint, digits = 3) => {
  expect(a.x).toBeCloseTo(b.x, digits);
  expect(a.y).toBeCloseTo(b.y, digits);
};

const getText = () =>
  h.elements.find(({ type }) => type === "text") as ExcalidrawTextElement;

const middle = (a: ScreenPoint, b: ScreenPoint) => ({
  x: (a.x + b.x) / 2,
  y: (a.y + b.y) / 2,
});

/** the middle of the start of the first line, on screen */
const getLineStart = (text: ExcalidrawTextElement) => {
  const [topLeft, , , bottomLeft] = getScreenCorners(text);
  const lines = text.text.split("\n").length;
  return {
    x: topLeft.x + (bottomLeft.x - topLeft.x) / lines / 2,
    y: topLeft.y + (bottomLeft.y - topLeft.y) / lines / 2,
  };
};

describe.each(LEVEL_VIEWS)(
  "MyOC regression: level text at $degrees degrees with the flip $viewpointFlip",
  ({ viewpointFlip, viewpointRotation }) => {
    /** the screen direction of the lines of a level text */
    const forward = viewpointFlip.horizontal ? -1 : 1;
    const down = viewpointFlip.vertical ? -1 : 1;

    beforeEach(async () => {
      await setupLevelView(
        <Excalidraw
          handleKeyboardGlobally
          autoFocus
          compressImageFile={async (file: File) => file}
        />,
        {
          viewpointFlip,
          viewpointRotation,
        },
      );
    });

    it("starts at the click, and stays there while the user types", async () => {
      UI.clickTool("text");
      mouse.clickAt(600, 400);
      const editor = await getTextEditor();
      expect(getText().angle).toBe(getLevelAngle(h.state));
      expectNear(getLineStart(getText()), { x: 600, y: 400 });

      for (const value of ["ab", "a much longer line", "a line\nand another"]) {
        updateTextEditor(editor, value);
        getLevelScreenBox(getText());
        expectNear(getLineStart(getText()), { x: 600, y: 400 });
      }
      const box = getLevelScreenBox(getText());
      expect(forward * ((box.left + box.right) / 2 - 600)).toBeGreaterThan(0);
      expect(down * ((box.top + box.bottom) / 2 - 400)).toBeGreaterThan(0);

      Keyboard.exitTextEditor(editor);
      expectNear(getLineStart(getText()), { x: 600, y: 400 });
    });

    it("is as wide as the drag, to each side", () => {
      for (const side of [1, -1]) {
        API.setElements([]);
        UI.clickTool("text");
        drag({ x: 600, y: 400 }, { x: 600 + side * 200, y: 430 });
        const box = getLevelScreenBox(getText());
        expect(box.left).toBeCloseTo(Math.min(600, 600 + side * 200), 3);
        expect(box.right).toBeCloseTo(Math.max(600, 600 + side * 200), 3);
        // the text goes down from the origin
        expect(down > 0 ? box.top : box.bottom).toBeCloseTo(400, 3);
        expect(getText().autoResize).toBe(false);
        mouse.up();
        Keyboard.exitTextEditor(document.querySelector("textarea")!);
      }
    });

    it("starts at the corner of the grid cell of the click", () => {
      API.setAppState({ gridModeEnabled: true, gridSize: 20 });
      UI.clickTool("text");
      mouse.clickAt(613, 407);
      const [topLeft] = getScreenCorners(getText());
      const { x, y } = toScene(topLeft);
      expect(Math.abs(x / 20 - Math.round(x / 20))).toBeLessThan(1e-6);
      expect(Math.abs(y / 20 - Math.round(y / 20))).toBeLessThan(1e-6);
      // before the click along both axes of the text, within the turned cell
      const max = 20 * ZOOM * Math.SQRT2;
      const before = forward * (613 - topLeft.x);
      const above = down * (407 - topLeft.y);
      expect(Math.hypot(before, above)).toBeLessThanOrEqual(max);
      expect(before + above).toBeGreaterThan(0);
    });

    it("sits at an arrow end, and the arrow does not move", async () => {
      // to the right, down, to the left and up on screen, off the axes
      for (const [dx, dy] of [
        [150, 40],
        [40, 150],
        [-150, -40],
        [-40, -150],
      ]) {
        const start = toScene({ x: 600, y: 400 });
        const end = toScene({ x: 600 + dx, y: 400 + dy });
        const arrow = API.createElement({
          type: "arrow",
          x: start.x,
          y: start.y,
          points: [
            pointFrom<LocalPoint>(0, 0),
            pointFrom<LocalPoint>(end.x - start.x, end.y - start.y),
          ],
          endArrowhead: "arrow",
        });
        API.setElements([arrow]);
        UI.clickTool("text");
        mouse.clickAt(600 + dx, 400 + dy);
        const editor = await getTextEditor();

        const expectLabel = () => {
          const current = h.elements.find(
            ({ id }) => id === arrow.id,
          ) as ExcalidrawArrowElement;
          expect(current.endBinding?.elementId).toBe(getText().id);
          const [endX, endY] = current.points[current.points.length - 1];
          // the binding moves it by 0.005 px, in an upright view too
          expectNear(
            toScreen(pointFrom(current.x + endX, current.y + endY)),
            { x: 600 + dx, y: 400 + dy },
            1,
          );
          // the side of the text that faces the arrow is near its end
          const box = getLevelScreenBox(getText());
          const side =
            Math.abs(dx) > Math.abs(dy)
              ? {
                  x: dx > 0 ? box.left : box.right,
                  y: (box.top + box.bottom) / 2,
                }
              : {
                  x: (box.left + box.right) / 2,
                  y: dy > 0 ? box.top : box.bottom,
                };
          expect(Math.hypot(side.x - 600 - dx, side.y - 400 - dy)).toBeLessThan(
            12 * ZOOM,
          );
          return side;
        };

        const side = expectLabel();
        updateTextEditor(editor, "a label");
        expectNear(expectLabel(), side);
        Keyboard.exitTextEditor(editor);
        expectNear(expectLabel(), side);
      }
    });

    it("follows the shape that it is in", async () => {
      const createText = async (element: NonDeletedExcalidrawElement) => {
        API.setElements([element]);
        API.setSelectedElements([element]);
        Keyboard.keyPress(KEYS.ENTER);
        const editor = await getTextEditor();
        updateTextEditor(editor, "in a shape");
        Keyboard.exitTextEditor(editor);
        const text = getText();
        expect(text.containerId).toBe(element.id);
        expect(text.angle).toBe(element.angle);
        const [a, , c] = getScreenCorners(text);
        expectNear(middle(a, c), { x: 600, y: 400 });
        return text;
      };
      getLevelScreenBox(
        await createText(
          createLevelElement("rectangle", { x: 600, y: 400 }, 400, 160),
        ),
      );
      await createText(
        createLevelElement("rectangle", { x: 600, y: 400 }, 400, 160, {
          angle: 0 as ExcalidrawElement["angle"],
        }),
      );
    });

    describe("when it is pasted", () => {
      const TEXT = "a first line\nthe second one, longer\nthird";

      beforeEach(() => {
        Object.assign(document, {
          elementFromPoint: () => GlobalTestState.canvas,
        });
      });

      afterEach(() => {
        vi.unstubAllGlobals();
      });

      const paste = async (text: string) => {
        mouse.moveTo(600, 400);
        await act(async () => {
          document.dispatchEvent(
            createPasteEvent({ types: { "text/plain": text } }),
          );
        });
        await waitFor(() => expect(h.elements.length).toBeGreaterThan(0));
      };

      const getVisible = () =>
        h.elements.filter(
          ({ isDeleted }) => !isDeleted,
        ) as ExcalidrawTextElement[];

      /** each line starts at the same place and is below the one before it */
      const expectStacked = (lines: ExcalidrawTextElement[]) => {
        const starts = lines.map((line) => {
          getLevelScreenBox(line);
          return getScreenCorners(line)[0];
        });
        for (let i = 1; i < starts.length; i++) {
          expect(starts[i].x).toBeCloseTo(starts[0].x, 3);
          expect(down * (starts[i].y - starts[i - 1].y)).toBeGreaterThan(0);
        }
        return starts[0];
      };

      it("is level and centred at the pointer, as one text or as lines", async () => {
        await paste(TEXT);
        const [single] = getVisible();
        const box = getLevelScreenBox(single);
        expect((box.left + box.right) / 2).toBeCloseTo(600, 3);
        expect((box.top + box.bottom) / 2).toBeCloseTo(400, 3);
        const [topLeft] = getScreenCorners(single);

        // the toast splits it in its place
        act(() => h.app.state.toast!.action!.onClick());
        expect(getVisible().map(({ text }) => text)).toEqual(TEXT.split("\n"));
        expectNear(expectStacked(getVisible()), topLeft);

        // the next one is pasted as lines, and joined again
        API.setElements([]);
        await paste(TEXT);
        expect(getVisible().length).toBe(3);
        const first = expectStacked(getVisible());
        const boxes = getVisible().map(getLevelScreenBox);
        expect(
          (Math.min(...boxes.map(({ top }) => top)) +
            Math.max(...boxes.map(({ bottom }) => bottom))) /
            2,
        ).toBeCloseTo(400, 3);
        act(() => h.app.state.toast!.action!.onClick());
        expect(getVisible().length).toBe(1);
        getLevelScreenBox(getVisible()[0]);
        expectNear(getScreenCorners(getVisible()[0])[0], first);
      });

      it("wraps to the width of the view, and is all in view", async () => {
        await paste("many words ".repeat(80));
        const [text] = getVisible();
        expect(text.autoResize).toBe(false);
        const box = getLevelScreenBox(text);
        expect(box.left).toBeGreaterThanOrEqual(0);
        expect(box.right).toBeLessThanOrEqual(h.state.width);
      });

      it("keeps the angle of a pasted element", async () => {
        const element = API.createElement({ type: "rectangle", angle: 0.3 });
        await paste(
          serializeAsClipboardJSON({ elements: [element], files: null }),
        );
        expect(h.elements[0].angle).toBe(0.3);
      });

      it("lines a pasted image up with the canvas", async () => {
        mockMultipleHTMLImageElements([[200, 100]]);
        mouse.moveTo(600, 400);
        const file = await API.loadFile("./fixtures/deer.png");
        document.dispatchEvent(createPasteEvent({ files: [file] }));
        await waitFor(() => {
          expect(h.elements[0]?.type).toBe("image");
          expect(h.elements[0].width).toBe(200);
        });
        expect(h.elements[0].angle).toBe(0);
        const [a, , c] = getScreenCorners(h.elements[0]);
        expectNear(middle(a, c), { x: 600, y: 400 });
      });
    });

    it("keeps the corner of its shape in place when the shape grows", async () => {
      for (const height of [
        80,
        // lower than a line
        20,
      ]) {
        const shape = createLevelElement(
          "rectangle",
          { x: 600, y: 400 },
          200,
          height,
        );
        API.setElements([shape]);
        API.setSelectedElements([shape]);
        const [topLeft] = getScreenCorners(h.elements[0]);
        const expectInPlace = () => {
          getLevelScreenBox(h.elements[0]);
          expectNear(getScreenCorners(h.elements[0])[0], topLeft);
        };
        Keyboard.keyPress(KEYS.ENTER);
        const editor = await getTextEditor();
        expectInPlace();
        updateTextEditor(editor, "one\ntwo\nthree\nfour\nfive");
        expect(h.elements[0].height * ZOOM).toBeGreaterThan(height + 50);
        expectInPlace();
        updateTextEditor(editor, "one");
        expectInPlace();
        Keyboard.exitTextEditor(editor);
        expectInPlace();
      }
    });

    it("finds a level shape at a double-click by the box that shows", async () => {
      const shape = createLevelElement(
        "rectangle",
        { x: 600, y: 400 },
        500,
        100,
        { backgroundColor: "#ffc9c9" },
      );
      API.setElements([shape]);
      const isIn = (x: number, y: number) =>
        h.app.text.getTextBindableContainerAtPosition(
          toScene({ x, y }).x,
          toScene({ x, y }).y,
        )?.id === shape.id;
      expect(isIn(360, 400)).toBe(true);
      expect(isIn(840, 440)).toBe(true);
      expect(isIn(600, 470)).toBe(false);
      expect(isIn(600, 200)).toBe(false);
    });
  },
);
