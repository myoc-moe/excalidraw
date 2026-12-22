import React from "react";
import { vi } from "vitest";

import {
  CLASSES,
  KEYS,
  sceneBoundsToViewportBox,
  sceneCoordsToViewportCoords,
  viewportBoxToSceneBounds,
  viewportCoordsToSceneCoords,
} from "@excalidraw/common";
import { getCommonBounds } from "@excalidraw/element";

import type { ViewpointFlip } from "@excalidraw/common";
import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { Radians } from "@excalidraw/math";

import {
  actionZoomToFit,
  actionZoomToFitSelection,
} from "../actions/actionCanvas";
import { actionSmartZoom } from "../actions/actionSmartZoom";
import { Excalidraw } from "../index";
import { getNormalizedZoom } from "../scene";
import { getScrollBars } from "../scene/scrollbars";
import { scrollBoundsIntoView } from "../viewport";

import { API } from "./helpers/api";
import { Keyboard, Pointer } from "./helpers/ui";
import { updateTextEditor } from "./queries/dom";
import {
  act,
  fireEvent,
  GlobalTestState,
  mockBoundingClientRect,
  render,
  restoreOriginalGetBoundingClientRect,
  waitFor,
} from "./test-utils";

const { h } = window;

const WIDTH = 1200;
const HEIGHT = 800;
const ZOOM = 2;

const toRadians = (degrees: number) => ((degrees * Math.PI) / 180) as Radians;

const setup = async (
  view: { viewpointFlip?: ViewpointFlip; viewpointRotation?: Radians } = {},
  props: React.ComponentProps<typeof Excalidraw> = {},
) => {
  mockBoundingClientRect({
    width: WIDTH,
    height: HEIGHT,
    right: WIDTH,
    bottom: HEIGHT,
  });
  await render(
    <Excalidraw handleKeyboardGlobally renderScrollbars {...props} />,
  );
  await waitFor(() => expect(h.state.width).toBe(WIDTH));
  API.setAppState({
    zoom: { value: getNormalizedZoom(ZOOM) },
    scrollX: 25,
    scrollY: -30,
    viewpointFlip: { horizontal: false, vertical: false },
    viewpointRotation: 0 as Radians,
    ...view,
  });
};

afterEach(() => {
  vi.restoreAllMocks();
  Pointer.resetAll();
  restoreOriginalGetBoundingClientRect();
});

describe("MyOC regression: scrollbars", () => {
  it("hide while the view is turned", async () => {
    await setup();
    const getBars = () =>
      getScrollBars(
        new Map([
          ["a", API.createElement({ type: "rectangle", x: 5000, y: 5000 })],
        ]) as any,
        WIDTH,
        HEIGHT,
        h.state as any,
      );

    expect(getBars().horizontal).not.toBe(null);
    expect(getBars().vertical).not.toBe(null);
    for (const degrees of [30, 90, 180]) {
      API.setAppState({ viewpointRotation: toRadians(degrees) });
      expect(getBars()).toEqual({ horizontal: null, vertical: null });
    }
  });
});

describe("MyOC regression: onScrollChange", () => {
  it("also fires when the rotation or the flip of the view changes", async () => {
    const onScrollChange = vi.fn();
    await setup({}, { onScrollChange });
    onScrollChange.mockClear();

    API.setAppState({ viewpointRotation: toRadians(30) });
    expect(onScrollChange).toHaveBeenCalledTimes(1);
    API.setAppState({ viewpointFlip: { horizontal: true, vertical: false } });
    expect(onScrollChange).toHaveBeenCalledTimes(2);
    expect(onScrollChange).toHaveBeenLastCalledWith(25, -30, { value: ZOOM });

    API.setAppState({ viewModeEnabled: true });
    expect(onScrollChange).toHaveBeenCalledTimes(2);
  });
});

const FLIPS = [
  { horizontal: false, vertical: false },
  { horizontal: true, vertical: false },
  { horizontal: false, vertical: true },
  { horizontal: true, vertical: true },
];

const VIEWS = [0, 30, 90].flatMap((degrees) =>
  FLIPS.map((viewpointFlip) => ({
    degrees,
    viewpointFlip,
    viewpointRotation: toRadians(degrees),
  })),
);

const canvas = () => GlobalTestState.interactiveCanvas;

const toScreen = (sceneX: number, sceneY: number) =>
  sceneCoordsToViewportCoords({ sceneX, sceneY }, h.state);

const toScene = (clientX: number, clientY: number) =>
  viewportCoordsToSceneCoords({ clientX, clientY }, h.state);

const expectPoint = (
  actual: { x: number; y: number },
  expected: { x: number; y: number },
  digits = 2,
) => {
  expect(actual.x).toBeCloseTo(expected.x, digits);
  expect(actual.y).toBeCloseTo(expected.y, digits);
};

/** how far, in screen px, `gesture` moves the content of the view */
const getContentMove = (gesture: () => void) => {
  const before = toScreen(100, 100);
  gesture();
  const after = toScreen(100, 100);
  return { x: after.x - before.x, y: after.y - before.y };
};

const getScreenBox = (element: ExcalidrawElement) => {
  const { x, y, width, height } = element;
  return sceneBoundsToViewportBox([x, y, x + width, y + height], h.state);
};

/** `setViewport` without its animation */
const skipViewportAnimation = () => {
  const { setViewport } = h.app.viewport;
  return vi
    .spyOn(h.app.viewport, "setViewport")
    .mockImplementation((opts) =>
      setViewport(opts && { ...opts, animation: false }),
    );
};

describe.each(VIEWS)(
  "MyOC regression: moving a view at $degrees degrees with the flip $viewpointFlip",
  ({ degrees, viewpointFlip, viewpointRotation }) => {
    const OFFSETS = { left: 300, top: 60, right: 20, bottom: 40 };

    const expectVisible = (element: ExcalidrawElement) => {
      const box = getScreenBox(element);
      expect(box.left).toBeGreaterThan(OFFSETS.left - 0.1);
      expect(box.top).toBeGreaterThan(OFFSETS.top - 0.1);
      expect(box.right).toBeLessThan(WIDTH - OFFSETS.right + 0.1);
      expect(box.bottom).toBeLessThan(HEIGHT - OFFSETS.bottom + 0.1);
    };

    beforeEach(async () => {
      await setup({ viewpointFlip, viewpointRotation });
    });

    it("moves the content with the pointer on a drag-pan", () => {
      const at = (clientX: number, clientY: number) => ({
        pointerId: 1,
        pointerType: "mouse",
        button: 1,
        buttons: 4,
        clientX,
        clientY,
      });
      expectPoint(
        getContentMove(() => {
          fireEvent.pointerDown(canvas(), at(300, 300));
          fireEvent.pointerMove(window, at(340, 280));
          fireEvent.pointerUp(window, { ...at(340, 280), buttons: 0 });
        }),
        { x: 40, y: -20 },
      );
    });

    it("moves the content against the wheel, and by a page", () => {
      API.setAppState({ inputDevice: "trackpad" });
      expectPoint(
        getContentMove(() =>
          fireEvent.wheel(canvas(), { deltaX: 30, deltaY: 50 }),
        ),
        { x: -30, y: -50 },
      );
      expectPoint(
        getContentMove(() => Keyboard.keyPress(KEYS.PAGE_DOWN)),
        { x: 0, y: -HEIGHT },
      );
      expectPoint(
        getContentMove(() =>
          Keyboard.withModifierKeys({ shift: true }, () =>
            Keyboard.keyPress(KEYS.PAGE_UP),
          ),
        ),
        { x: WIDTH, y: 0 },
      );
    });

    it("zooms at the pointer with the wheel", () => {
      fireEvent.pointerMove(canvas(), { clientX: 250, clientY: 650 });
      const before = toScene(250, 650);
      fireEvent.wheel(canvas(), {
        deltaY: -80,
        ctrlKey: true,
        clientX: 250,
        clientY: 650,
      });
      expect(h.state.zoom.value).toBeGreaterThan(ZOOM);
      expectPoint(toScene(250, 650), before);
    });

    it("zooms at the centre of the fingers, and moves with them", () => {
      const finger1 = new Pointer("touch", 1);
      const finger2 = new Pointer("touch", 2);
      finger1.downAt(300, 500);
      finger2.downAt(500, 500);
      const before = toScene(400, 500);
      finger1.moveTo(250, 500);
      finger2.moveTo(550, 500);
      expect(h.state.zoom.value).toBeCloseTo(ZOOM * 1.5);
      // each move zooms by z about the centre of the fingers, x -> c + z(x - c),
      // and then pans by 2x the move of that centre: 400 -> 375 (z = 1.25),
      // then 375 -> 400 (z = 1.2)
      const first = 375 + 1.25 * (400 - 375) + 2 * -25;
      expectPoint(
        toScreen(before.x, before.y),
        { x: 400 + 1.2 * (first - 400) + 2 * 25, y: 500 },
        1,
      );
      finger1.up();
      finger2.up();
    });

    it("shows a wide element beside a side panel, and does not scroll again", () => {
      vi.spyOn(h.app.viewport, "getOffsets").mockReturnValue(OFFSETS);
      const setViewport = skipViewportAnimation();
      for (const [width, height] of [
        [3123, 77],
        [91, 2417],
        [40, 30],
      ]) {
        setViewport.mockClear();
        API.setAppState({ scrollX: 5000, scrollY: 5000 });
        const element = API.createElement({
          type: "rectangle",
          x: -1987,
          y: 1411,
          width,
          height,
        });
        act(() => h.app.revealIfHidden([element]));
        expect(setViewport).toHaveBeenCalledTimes(1);
        expectVisible(element);

        act(() => h.app.revealIfHidden([element]));
        expect(setViewport).toHaveBeenCalledTimes(1);
      }
    });

    it("scrolls bounds into the free area by the least movement", () => {
      const at = (left: number, top: number) => {
        const { x, y } = toScene(left, top);
        return API.createElement({
          type: "rectangle",
          x,
          y,
          width: 60,
          height: 20,
        });
      };
      const options = (element: ExcalidrawElement) => ({
        bounds: getCommonBounds([element]),
        appState: h.state,
        offsets: OFFSETS,
      });

      expect(scrollBoundsIntoView(options(at(700, 400)))).toBe(null);
      for (const [x, y] of [
        [100, 400],
        [1190, 400],
        [700, 20],
        [100, 900],
      ]) {
        const element = at(x, y);
        const box = getScreenBox(element);
        const move = getContentMove(() =>
          API.setAppState(scrollBoundsIntoView(options(element))!),
        );
        expectVisible(element);
        // an axis that is in view already does not move
        if (box.left > OFFSETS.left && box.right < WIDTH - OFFSETS.right) {
          expect(move.x).toBeCloseTo(0);
        }
        if (box.top > OFFSETS.top && box.bottom < HEIGHT - OFFSETS.bottom) {
          expect(move.y).toBeCloseTo(0);
        }
      }
    });

    it("fits the content with the zoom to fit actions and Smart Zoom", () => {
      vi.spyOn(h.app.viewport, "getOffsets").mockReturnValue(OFFSETS);
      vi.spyOn(h.app.viewport, "resolveOffsets").mockReturnValue(OFFSETS);
      skipViewportAnimation();
      const element = API.createElement({
        type: "rectangle",
        x: 900,
        y: -2300,
        width: 1700,
        height: 300,
      });
      API.setElements([element]);
      API.setSelectedElements([element]);

      for (const action of [
        actionZoomToFit,
        actionZoomToFitSelection,
        actionSmartZoom,
      ]) {
        API.setAppState({
          scrollX: 0,
          scrollY: 0,
          zoom: { value: getNormalizedZoom(1) },
        });
        API.executeAction(action as any);
        expectVisible(element);
        const box = getScreenBox(element);
        expect((box.left + box.right) / 2).toBeCloseTo(
          (OFFSETS.left + WIDTH - OFFSETS.right) / 2,
        );
        expect((box.top + box.bottom) / 2).toBeCloseTo(
          (OFFSETS.top + HEIGHT - OFFSETS.bottom) / 2,
        );
      }
      // "contain" fills one direction
      API.executeAction(actionZoomToFitSelection);
      const box = getScreenBox(element);
      const fill = Math.max(
        (box.right - box.left) / (WIDTH - OFFSETS.left - OFFSETS.right),
        (box.bottom - box.top) / (HEIGHT - OFFSETS.top - OFFSETS.bottom),
      );
      expect(fill).toBeCloseTo(1, 3);
    });

    it("shows a search match", async () => {
      // not in jsdom
      window.HTMLElement.prototype.scrollIntoView = vi.fn();
      vi.spyOn(h.app.viewport, "getOffsets").mockReturnValue(OFFSETS);
      vi.spyOn(h.app.viewport, "resolveOffsets").mockReturnValue(OFFSETS);
      skipViewportAnimation();
      const text = API.createElement({
        type: "text",
        text: "needle",
        x: 4000,
        y: -3000,
      });
      API.setElements([text]);
      Keyboard.withModifierKeys({ ctrl: true }, () => {
        Keyboard.keyPress(KEYS.F);
      });
      const input = await waitFor(() => {
        const element = document.querySelector<HTMLInputElement>(
          `.${CLASSES.SEARCH_MENU_INPUT_WRAPPER} input`,
        );
        expect(element).not.toBe(null);
        return element!;
      });
      updateTextEditor(input, "needle");
      await waitFor(() =>
        expect(h.state.searchMatches?.matches).toHaveLength(1),
      );
      Keyboard.keyPress(KEYS.ENTER, input);
      await waitFor(() => {
        const { x, y } = toScreen(4000 + text.width / 2, -3000);
        expect(x).toBeGreaterThan(OFFSETS.left);
        expect(x).toBeLessThan(WIDTH - OFFSETS.right);
        expect(y).toBeGreaterThan(OFFSETS.top);
        expect(y).toBeLessThan(HEIGHT - OFFSETS.bottom);
      });
    });

    it("keeps the free area of a locked view in its box", () => {
      const lock = {
        x: -2000,
        y: -1500,
        width: 4000,
        height: 3000,
        lockScroll: true,
        lockZoom: false,
        zoom: 1,
        overscroll: 0,
        offsets: OFFSETS,
      };
      const expectInBox = () => {
        const [x1, y1, x2, y2] = viewportBoxToSceneBounds(
          {
            left: OFFSETS.left,
            top: OFFSETS.top,
            right: WIDTH - OFFSETS.right,
            bottom: HEIGHT - OFFSETS.bottom,
          },
          h.state,
        );
        expect(x1).toBeGreaterThan(lock.x - 0.01);
        expect(y1).toBeGreaterThan(lock.y - 0.01);
        expect(x2).toBeLessThan(lock.x + lock.width + 0.01);
        expect(y2).toBeLessThan(lock.y + lock.height + 0.01);
        return { x1, y1, x2, y2 };
      };
      API.setAppState({
        scrollConstraints: lock,
        inputDevice: "trackpad",
        zoom: { value: getNormalizedZoom(1) },
      });
      for (const [deltaX, deltaY] of [
        [9000, 9000],
        [-9000, -9000],
        [9000, -9000],
      ]) {
        fireEvent.wheel(canvas(), { deltaX, deltaY });
        const { x1, x2 } = expectInBox();
        // it goes up to an edge
        expect(
          Math.min(Math.abs(x1 - lock.x), Math.abs(x2 - lock.x - lock.width)),
        ).toBeLessThan(0.01);
      }

      // a turn at an edge moves the view back into the box
      API.setAppState({ viewpointRotation: toRadians(degrees + 45) });
      expectInBox();
    });

    it("limits a text to the room along its lines", () => {
      const getWidth = (angle: number) =>
        h.app.text.getMaxTextWidth(OFFSETS, angle as Radians);
      const room = {
        width: (WIDTH - OFFSETS.left - OFFSETS.right) / ZOOM,
        height: (HEIGHT - OFFSETS.top - OFFSETS.bottom) / ZOOM,
      };
      API.setAppState({ zoom: { value: getNormalizedZoom(ZOOM) } });

      if (degrees === 0) {
        expect(getWidth(0)).toBeCloseTo(room.width);
        return;
      }
      const cos = Math.cos(viewpointRotation);
      const sin = Math.sin(viewpointRotation);
      expect(getWidth(0)).toBeCloseTo(
        Math.min(room.width / cos, room.height / sin),
      );
      // a text that is level on screen
      const mirrored = viewpointFlip.horizontal !== viewpointFlip.vertical;
      expect(
        getWidth(mirrored ? viewpointRotation : -viewpointRotation),
      ).toBeCloseTo(room.width);
    });
  },
);
