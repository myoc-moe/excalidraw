import React from "react";
import { vi } from "vitest";

import {
  CLASSES,
  ELEMENT_TRANSLATE_AMOUNT,
  FRAME_STYLE,
  getViewOrientationCSS,
  KEYS,
  sceneBoundsToViewportBox,
  sceneCoordsToViewportCoords,
  viewportBoxToSceneBounds,
  viewportCoordsToSceneCoords,
} from "@excalidraw/common";
import {
  getCommonBounds,
  getCommonBoundsInView,
  getViewportBox,
} from "@excalidraw/element";

import type { ViewpointFlip } from "@excalidraw/common";
import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { Radians } from "@excalidraw/math";

import {
  actionZoomToFit,
  actionZoomToFitSelection,
} from "../actions/actionCanvas";
import { actionSmartZoom } from "../actions/actionSmartZoom";
import { getViewpointAwareResizeCursor } from "../components/App.cursor";
import { convertElementTypePopupAtom } from "../components/ConvertElementTypePopup";
import {
  hideHyperlinkToolip,
  showHyperlinkTooltip,
} from "../components/hyperlink/Hyperlink";
import { getLinkHandleFromCoords } from "../components/hyperlink/helpers";
import * as Tooltip from "../components/Tooltip";
import { editorJotaiStore } from "../editor-jotai";
import { Excalidraw } from "../index";
import { getNormalizedZoom } from "../scene";
import { getScrollBars } from "../scene/scrollbars";
import { constrainScrollState, scrollBoundsIntoView } from "../viewport";

import { API } from "./helpers/api";
import { Keyboard, Pointer } from "./helpers/ui";
import { getTextEditor, updateTextEditor } from "./queries/dom";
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

describe("MyOC regression: the side of a frame name", () => {
  it.each([
    [44.9, 44.9],
    [45.1, -44.9],
    [-44.9, -44.9],
    [-45.1, 44.9],
    [-170, 10],
  ])("tilts it at %s degrees by %s", async (degrees, tilt) => {
    await setup({ viewpointRotation: toRadians(degrees) });
    API.setElements([
      API.createElement({
        type: "frame",
        x: 200,
        y: 150,
        width: 200,
        height: 80,
      }),
    ]);
    await waitFor(() => {
      const title =
        GlobalTestState.renderResult.container.querySelector<HTMLElement>(
          ".frame-name",
        )!;
      const [, angle] = title.style.transform.match(/rotate\((.+)rad\)/)!;
      expect((Number(angle) * 180) / Math.PI).toBeCloseTo(tilt);
    });
  });
});

describe("MyOC regression: reveal at a fractional pixel ratio", () => {
  it("does not start again when the element is in view", async () => {
    await setup();
    vi.spyOn(h.app.viewport, "getOffsets").mockReturnValue({
      left: 300,
      top: 60,
      right: 20,
      bottom: 40,
    });
    // the browser rounds the size of the canvas down: 1201 * 1.25 = 1501.25
    API.setAppState({ width: 1201 });
    vi.spyOn(h.app.canvas, "width", "get").mockReturnValue(1501);
    vi.spyOn(window, "devicePixelRatio", "get").mockReturnValue(1.25);
    const setViewport = skipViewportAnimation();
    const element = API.createElement({
      type: "rectangle",
      x: 5000,
      y: 1411,
      width: 3123,
      height: 77,
    });
    act(() => h.app.revealIfHidden([element]));
    act(() => h.app.revealIfHidden([element]));
    expect(setViewport).toHaveBeenCalledTimes(1);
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
        const { x1, y1, x2, y2 } = expectInBox();
        // it goes up to an edge, in both directions
        expect(
          Math.min(Math.abs(x1 - lock.x), Math.abs(x2 - lock.x - lock.width)),
        ).toBeLessThan(0.01);
        expect(
          Math.min(Math.abs(y1 - lock.y), Math.abs(y2 - lock.y - lock.height)),
        ).toBeLessThan(0.01);
      }

      // a turn at an edge moves the view back into the box
      API.setAppState({ viewpointRotation: toRadians(degrees + 45) });
      expectInBox();
    });

    it("gives the overscroll of a locked view, and goes back", async () => {
      API.setAppState({
        scrollConstraints: {
          x: -2000,
          y: -1500,
          width: 4000,
          height: 3000,
          lockScroll: true,
          lockZoom: false,
          zoom: 1,
          overscroll: 150,
          offsets: OFFSETS,
        },
        inputDevice: "trackpad",
        zoom: { value: getNormalizedZoom(ZOOM) },
      });
      fireEvent.wheel(canvas(), { deltaX: 90000, deltaY: 90000 });
      const resting = constrainScrollState(h.state);
      // 150 px on screen along each axis of the box
      expect(Math.abs(h.state.scrollX - resting.scrollX) * ZOOM).toBeCloseTo(
        150,
      );
      expect(Math.abs(h.state.scrollY - resting.scrollY) * ZOOM).toBeCloseTo(
        150,
      );

      act(() => h.app.viewport.releaseOverscroll());
      await waitFor(() => {
        expect(h.state.scrollX).toBeCloseTo(resting.scrollX);
        expect(h.state.scrollY).toBeCloseTo(resting.scrollY);
      });
    });

    it.each(["flip", "turn"])(
      "lands in the box of a lock after a %s during the animation",
      async (change) => {
        vi.spyOn(h.app.viewport, "resolveOffsets").mockReturnValue(OFFSETS);
        act(() =>
          h.app.viewport.setViewport({
            target: [0, 0, 1000, 700],
            fit: "contain",
            lock: { scroll: true, overscroll: false },
            animation: { duration: 60 },
          }),
        );
        if (change === "flip") {
          API.setAppState({
            viewpointFlip: {
              ...viewpointFlip,
              horizontal: !viewpointFlip.horizontal,
            },
          });
        } else {
          API.setAppState({ viewpointRotation: toRadians(degrees + 90) });
        }
        await waitFor(() => expect(h.state.scrollConstraints).not.toBe(null));
        const resting = constrainScrollState(h.state);
        expect(h.state.scrollX).toBeCloseTo(resting.scrollX);
        expect(h.state.scrollY).toBeCloseTo(resting.scrollY);
      },
    );

    it("measures an element with its own angle as it shows on screen", () => {
      vi.spyOn(h.app.viewport, "getOffsets").mockReturnValue(OFFSETS);
      vi.spyOn(h.app.viewport, "resolveOffsets").mockReturnValue(OFFSETS);
      const setViewport = skipViewportAnimation();
      const mirrored = viewpointFlip.horizontal !== viewpointFlip.vertical;
      const createLevel = (width: number, height: number) => {
        const { x, y } = toScene(730, 400);
        return API.createElement({
          type: "rectangle",
          x: x - width / 2,
          y: y - height / 2,
          width,
          height,
          // level on screen
          angle: mirrored ? viewpointRotation : 2 * Math.PI - viewpointRotation,
        });
      };

      API.setAppState({ zoom: { value: getNormalizedZoom(1) } });
      // 840 x 50 in a free area of 880 x 700
      act(() => h.app.revealIfHidden([createLevel(840, 50)]));
      expect(setViewport).not.toHaveBeenCalled();

      const wide = createLevel(4000, 100);
      API.setElements([wide]);
      API.setSelectedElements([wide]);
      for (const show of [
        () => h.app.viewport.setViewport({ target: wide, fit: "contain" }),
        () => API.executeAction(actionZoomToFitSelection),
      ]) {
        API.setAppState({ zoom: { value: getNormalizedZoom(1) } });
        act(show);
        // its width fills the free area
        expect(h.state.zoom.value).toBeCloseTo(880 / 4000, 4);
        expectPoint(
          toScreen(wide.x + 2000, wide.y + 50),
          { x: 740, y: 410 },
          1,
        );
      }
    });

    it("puts a frame name along the top side of the frame, and its hit bounds on it", async () => {
      const frame = API.createElement({
        type: "frame",
        x: 200,
        y: 150,
        width: 200,
        height: 80,
      });
      API.setElements([frame]);
      const title = await waitFor(() => {
        const element =
          GlobalTestState.renderResult.container.querySelector<HTMLElement>(
            ".frame-name",
          );
        expect(element).not.toBe(null);
        return element!;
      });
      const tilt = degrees === 30 ? 30 : 0;
      const [, angle] = title.style.transform.match(/rotate\((.+)rad\)/) ?? [
        "",
        "0",
      ];
      expect((Number(angle) * 180) / Math.PI).toBeCloseTo(tilt);
      // about the corner of the frame, under the bottom left of the name
      expect(title.style.transformOrigin).toBe(
        tilt ? `0 calc(100% + ${FRAME_STYLE.nameOffsetY}px)` : "",
      );

      // the corner of the frame that the name starts at, and the direction to
      // the next corner along the name
      const corner = {
        x: parseFloat(title.style.left),
        y: HEIGHT - parseFloat(title.style.bottom) + FRAME_STYLE.nameOffsetY,
      };
      const length = parseFloat(title.style.maxWidth);
      expect(length).toBeCloseTo((degrees === 90 ? 80 : 200) * ZOOM);
      const corners = [
        [200, 150],
        [400, 150],
        [400, 230],
        [200, 230],
      ].map(([x, y]) => toScreen(x, y));
      const isCorner = (x: number, y: number) =>
        corners.some((c) => Math.hypot(c.x - x, c.y - y) < 0.01);
      const along = (distance: number, up: number) => {
        const radians = toRadians(tilt);
        return {
          x: corner.x + distance * Math.cos(radians) + up * Math.sin(radians),
          y: corner.y + distance * Math.sin(radians) - up * Math.cos(radians),
        };
      };
      expect(isCorner(corner.x, corner.y)).toBe(true);
      const end = along(length, 0);
      expect(isCorner(end.x, end.y)).toBe(true);
      // the frame is below the name
      const below = along(length / 2, -5);
      const inFrame = toScene(below.x, below.y);
      expect(inFrame.x > 200 && inFrame.x < 400).toBe(true);
      expect(inFrame.y > 150 && inFrame.y < 230).toBe(true);

      title.getBoundingClientRect = () =>
        ({ width: 60, height: 20 } as DOMRect);
      Object.defineProperties(title, {
        offsetWidth: { value: 60 },
        offsetHeight: { value: 20 },
      });
      h.app.frameNameBoundsCache._cache.clear();
      const bounds = h.app.frameNameBoundsCache.get(frame)!;
      const hit = (distance: number, up: number) => {
        const screen = along(distance, up);
        const { x, y } = toScene(screen.x, screen.y);
        return (
          x >= bounds.x &&
          x <= bounds.x + bounds.width &&
          y >= bounds.y &&
          y <= bounds.y + bounds.height
        );
      };
      const { nameOffsetY } = FRAME_STYLE;
      expect(hit(1, nameOffsetY + 1)).toBe(true);
      expect(hit(59, nameOffsetY + 19)).toBe(true);
      expect(hit(61, nameOffsetY + 10)).toBe(false);
      expect(hit(-1, nameOffsetY + 10)).toBe(false);
      expect(hit(30, nameOffsetY - 1)).toBe(false);
      expect(hit(30, nameOffsetY + 21)).toBe(false);

      // a turn moves the hit bounds to the next side
      API.setAppState({ viewpointRotation: toRadians(degrees + 90) });
      const turned = h.app.frameNameBoundsCache.get(frame)!;
      expect(turned.width).toBeCloseTo(bounds.height);
      expect(turned.height).toBeCloseTo(bounds.width);
    });

    it("turns an embed with the canvas", async () => {
      const embed = {
        ...API.createElement({
          type: "embeddable",
          x: 100,
          y: 120,
          width: 200,
          height: 100,
        }),
        link: "https://www.youtube.com/watch?v=gkGMXY0wekg",
      };
      API.setElements([embed]);
      const container = await waitFor(() => {
        const element = document.querySelector<HTMLElement>(
          ".excalidraw__embeddable-container",
        );
        expect(element).not.toBe(null);
        return element!;
      });
      const [, x, y] = container.style.transform.match(
        /translate\((.+?)px, (.+?)px\)/,
      )!;
      expectPoint({ x: Number(x), y: Number(y) }, toScreen(100, 120));
      expect(container.style.transform).toContain(
        `${getViewOrientationCSS(h.state)} scale(2)`.trim(),
      );
    });

    it("turns the text editor with the canvas, about the anchor of the text", async () => {
      // a new text is level (see levelText.test.tsx)
      const element = API.createElement({
        type: "text",
        x: 260,
        y: 200,
        text: "text",
      });
      API.setElements([element]);
      API.setSelectedElements([element]);
      Keyboard.keyPress(KEYS.ENTER);
      const editor = await getTextEditor();
      const getAnchor = () => {
        const [, x, y] = editor.style.transform.match(
          /translate\((.+?)px, (.+?)px\)/,
        )!;
        return { x: Number(x), y: Number(y) };
      };
      const text = h.elements[0];
      expectPoint(getAnchor(), toScreen(text.x, text.y));
      expect(editor.style.transform).toContain(getViewOrientationCSS(h.state));

      // and follows a turn while it is open
      API.setAppState({ viewpointRotation: toRadians(degrees + 15) });
      expectPoint(getAnchor(), toScreen(text.x, text.y));
      expect(editor.style.transform).toContain(getViewOrientationCSS(h.state));
    });

    it("keeps popups level, at the visible corner of their element", async () => {
      const element = API.createElement({
        type: "rectangle",
        x: 200,
        y: 150,
        width: 120,
        height: 60,
        angle: 0,
        locked: true,
      });
      API.setElements([element]);
      const box = getScreenBox(element);
      const container = GlobalTestState.renderResult.container;

      API.setAppState({ activeLockedId: element.id });
      const unlock = container.querySelector<HTMLElement>(".UnlockPopup")!;
      expect(parseFloat(unlock.style.left)).toBeCloseTo(box.left);
      expect(HEIGHT - parseFloat(unlock.style.bottom)).toBeCloseTo(
        box.top - 12,
      );
      API.setAppState({ activeLockedId: null });

      API.setElements([
        { ...element, locked: false, link: "https://example.com" },
      ]);
      API.setSelectedElements([element]);
      API.setAppState({ showHyperlinkPopup: "info" });
      const link = container.querySelector<HTMLElement>(
        ".excalidraw-hyperlinkContainer",
      )!;
      // 380 wide, 85 above
      expect(parseFloat(link.style.left)).toBeCloseTo(
        (box.left + box.right) / 2 - 190,
      );
      expect(parseFloat(link.style.top)).toBeCloseTo(box.top - 85);

      // stays while the pointer goes from the element to the popup, and hides
      // away from both
      vi.useFakeTimers();
      try {
        const move = (clientX: number, clientY: number) => {
          fireEvent.pointerMove(window, { clientX, clientY });
          act(() => vi.advanceTimersByTime(600));
        };
        for (let y = (box.top + box.bottom) / 2; y > box.top - 40; y -= 5) {
          move((box.left + box.right) / 2, y);
          expect(h.state.showHyperlinkPopup).toBe("info");
        }
        move((box.left + box.right) / 2, box.bottom + 100);
        expect(h.state.showHyperlinkPopup).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it("puts the type switcher at the bottom left corner of the element", () => {
      const createAt = (x: number, angle: number) =>
        API.createElement({
          type: "rectangle",
          x,
          y: 150,
          width: 120,
          height: 60,
          angle,
        });
      const getPopupCorner = () => {
        const popup = GlobalTestState.renderResult.container.querySelector(
          `.${CLASSES.CONVERT_ELEMENT_TYPE_POPUP}`,
        ) as HTMLElement;
        // the gaps to the element
        return {
          x: parseFloat(popup.style.left) + 8,
          y: parseFloat(popup.style.top) - 18 * ZOOM,
        };
      };

      // one element: its own corner, the leftmost of the two lower ones here
      const single = createAt(200, 0);
      API.setElements([single]);
      act(() =>
        editorJotaiStore.set(convertElementTypePopupAtom, { type: "panel" }),
      );
      API.setSelectedElements([single]);
      const corners = [
        [200, 150],
        [320, 150],
        [320, 210],
        [200, 210],
      ].map(([x, y]) => toScreen(x, y));
      const centre = toScreen(260, 180);
      const corner = getPopupCorner();
      expect(
        corners.some((c) => Math.hypot(c.x - corner.x, c.y - corner.y) < 0.01),
      ).toBe(true);
      expect(corner.x).toBeLessThan(centre.x);
      const tilt = toRadians(degrees === 30 ? 30 : 0);
      const [dx, dy] = [corner.x - centre.x, corner.y - centre.y];
      // turned back by the tilt, it is the bottom left
      expect(dx * Math.cos(tilt) + dy * Math.sin(tilt)).toBeLessThan(0);
      expect(dy * Math.cos(tilt) - dx * Math.sin(tilt)).toBeGreaterThan(0);

      // more elements: the box around them
      const other = createAt(600, 0.3);
      API.setElements([single, other]);
      API.setSelectedElements([single, other]);
      const getBox = () =>
        getViewportBox(
          getCommonBoundsInView(
            [single, other],
            h.scene.getNonDeletedElementsMap(),
            h.state,
          ),
          h.state,
        );
      const box = getBox();
      expectPoint(getPopupCorner(), { x: box.left, y: box.bottom });

      // it follows a turn while it is open
      API.setAppState({ viewpointRotation: toRadians(degrees + 40) });
      const turned = getBox();
      expectPoint(getPopupCorner(), { x: turned.left, y: turned.bottom });

      act(() => editorJotaiStore.set(convertElementTypePopupAtom, null));
    });

    it("moves an element in the screen direction of an arrow key", () => {
      const element = API.createElement({ type: "rectangle", x: 100, y: 100 });
      API.setElements([element]);
      API.setSelectedElements([element]);
      const start = toScreen(100, 100);
      const step = ELEMENT_TRANSLATE_AMOUNT * ZOOM;
      for (const [key, x, y] of [
        [KEYS.ARROW_RIGHT, step, 0],
        [KEYS.ARROW_UP, step, -step],
        [KEYS.ARROW_LEFT, 0, -step],
        [KEYS.ARROW_DOWN, 0, 0],
      ] as const) {
        Keyboard.keyPress(key);
        const now = toScreen(h.elements[0].x, h.elements[0].y);
        expectPoint(now, { x: start.x + x, y: start.y + y });
      }
    });

    it("adds a flowchart node on the side that the key points to", () => {
      // 45 is as far as a turned view gets from the axes of the scene
      for (const extra of [0, 14.9, 15, 15.1]) {
        API.setAppState({ viewpointRotation: toRadians(degrees + extra) });
        const sides = [
          [KEYS.ARROW_RIGHT, 1, 0],
          [KEYS.ARROW_DOWN, 0, 1],
          [KEYS.ARROW_LEFT, -1, 0],
          [KEYS.ARROW_UP, 0, -1],
        ].map(([key, x, y]) => {
          const node = API.createElement({
            type: "rectangle",
            x: 100,
            y: 100,
            width: 50,
            height: 50,
          });
          API.setElements([node]);
          API.setSelectedElements([node]);
          Keyboard.withModifierKeys({ ctrl: true }, () => {
            Keyboard.keyPress(key as string);
          });
          Keyboard.keyUp(KEYS.CTRL_OR_CMD);
          const added = h.elements.find(
            (element) => element.type === "rectangle" && element.id !== node.id,
          )!;
          const from = toScreen(125, 125);
          const to = toScreen(
            added.x + added.width / 2,
            added.y + added.height / 2,
          );
          const length = Math.hypot(to.x - from.x, to.y - from.y);
          // at most 45 degrees off the direction of the key
          expect(
            ((to.x - from.x) * (x as number) +
              (to.y - from.y) * (y as number)) /
              length,
          ).toBeGreaterThan(Math.SQRT1_2 - 1e-6);
          return `${Math.sign(Math.round(added.x - 100))},${Math.sign(
            Math.round(added.y - 100),
          )}`;
        });
        expect(new Set(sides).size).toBe(4);
      }
    });

    it("shows the tooltip of a link above its icon", () => {
      vi.useFakeTimers();
      try {
        const element = {
          ...API.createElement({
            type: "rectangle",
            x: 200,
            y: 150,
            width: 120,
            height: 60,
          }),
          link: "https://example.com",
        };
        API.setElements([element]);
        const [x, y, width, height] = getLinkHandleFromCoords(
          [200, 150, 320, 210],
          0 as Radians,
          h.state,
        );
        const icon = sceneBoundsToViewportBox(
          [x, y, x + width, y + height],
          h.state,
        );
        const updatePosition = vi.spyOn(Tooltip, "updateTooltipPosition");
        const owner = {};
        showHyperlinkTooltip(
          h.elements[0] as any,
          h.state,
          h.app.scene.getNonDeletedElementsMap(),
          document,
          owner,
        );
        act(() => vi.advanceTimersByTime(2000));
        const [, position] = updatePosition.mock.calls[0];
        expect(position.left).toBeCloseTo(icon.left);
        expect(position.top).toBeCloseTo(icon.top);
        hideHyperlinkToolip(owner);
      } finally {
        vi.useRealTimers();
      }
    });

    it("shows the resize cursor of the side on screen", async () => {
      const getExpected = (cursor: string) =>
        getViewpointAwareResizeCursor(cursor, h.state);
      const element = API.createElement({
        type: "rectangle",
        x: 200,
        y: 150,
        width: 120,
        height: 60,
      });
      API.setElements([element]);
      API.setSelectedElements([element]);
      const mouse = new Pointer("mouse");
      const hover = (sceneX: number, sceneY: number) => {
        const { x, y } = toScreen(sceneX, sceneY);
        mouse.moveTo(x, y);
        return canvas().style.cursor;
      };
      // the right side in the scene
      const side = hover(322, 170);
      expect(side).toBe(getExpected("ew-resize"));
      if (degrees === 90) {
        expect(side).toBe("ns-resize");
      }

      const label = API.createElement({
        type: "text",
        text: "hello",
        x: 200,
        y: 300,
      });
      API.setElements([label]);
      API.setSelectedElements([label]);
      Keyboard.keyPress(KEYS.ENTER);
      const editor = await getTextEditor();
      // (measured again by the editor)
      const text = h.elements[0];
      expect(hover(text.x + text.width + 1, text.y + text.height / 2)).toBe(
        getExpected("ew-resize"),
      );
      // the cursor that the canvas gets while the pointer is still over the
      // editor, near its right side
      const { x, y } = toScreen(
        text.x + text.width - 1,
        text.y + text.height / 2,
      );
      canvas().style.cursor = "";
      fireEvent.pointerMove(editor, { clientX: x, clientY: y });
      expect(canvas().style.cursor).toBe(getExpected("ew-resize"));
    });

    it("goes to the flowchart node on the side that the key points to", () => {
      const node = API.createElement({
        type: "rectangle",
        x: 100,
        y: 100,
        width: 50,
        height: 50,
      });
      API.setElements([node]);
      API.setSelectedElements([node]);
      for (const key of [KEYS.ARROW_RIGHT, KEYS.ARROW_DOWN]) {
        API.setSelectedElements([node]);
        Keyboard.withModifierKeys({ ctrl: true }, () => {
          Keyboard.keyPress(key);
        });
        Keyboard.keyUp(KEYS.CTRL_OR_CMD);
      }
      const from = toScreen(125, 125);
      for (const [key, x, y] of [
        [KEYS.ARROW_RIGHT, 1, 0],
        [KEYS.ARROW_DOWN, 0, 1],
      ] as const) {
        API.setSelectedElements([node]);
        Keyboard.withModifierKeys({ alt: true }, () => {
          Keyboard.keyPress(key);
        });
        Keyboard.keyUp(KEYS.ALT);
        const [selected] = API.getSelectedElements();
        expect(selected.id).not.toBe(node.id);
        const to = toScreen(
          selected.x + selected.width / 2,
          selected.y + selected.height / 2,
        );
        const length = Math.hypot(to.x - from.x, to.y - from.y);
        expect(
          ((to.x - from.x) * x + (to.y - from.y) * y) / length,
        ).toBeGreaterThan(0.8);
      }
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
