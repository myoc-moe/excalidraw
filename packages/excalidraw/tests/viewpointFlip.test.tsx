import React from "react";
import { vi } from "vitest";

import {
  FRAME_STYLE,
  KEYS,
  sceneCoordsToViewportCoords,
  viewportCoordsToSceneCoords,
} from "@excalidraw/common";

import type { ExcalidrawElement } from "@excalidraw/element/types";

import { Excalidraw } from "../index";
import { getNormalizedZoom } from "../scene";
import { getScrollBars } from "../scene/scrollbars";

import { API } from "./helpers/api";
import { Keyboard, Pointer } from "./helpers/ui";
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

const canvas = () => GlobalTestState.interactiveCanvas;

const toScreen = (sceneX: number, sceneY: number) =>
  sceneCoordsToViewportCoords({ sceneX, sceneY }, h.state);

/** how far, in screen px, `gesture` moves the content of the view */
const getContentMove = (gesture: () => void) => {
  const before = toScreen(100, 100);
  gesture();
  const after = toScreen(100, 100);
  return { x: after.x - before.x, y: after.y - before.y };
};

const expectMove = (
  move: { x: number; y: number },
  expected: { x: number; y: number },
) => {
  expect(move.x).toBeCloseTo(expected.x);
  expect(move.y).toBeCloseTo(expected.y);
};

describe.each([
  { horizontal: false, vertical: false },
  { horizontal: true, vertical: false },
  { horizontal: false, vertical: true },
  { horizontal: true, vertical: true },
])("MyOC regression: the view transform with the flip %o", (viewpointFlip) => {
  beforeEach(async () => {
    mockBoundingClientRect({
      width: WIDTH,
      height: HEIGHT,
      right: WIDTH,
      bottom: HEIGHT,
    });
    await render(<Excalidraw handleKeyboardGlobally renderScrollbars />);
    await waitFor(() => expect(h.state.width).toBe(WIDTH));
    API.setAppState({
      viewpointFlip,
      zoom: { value: getNormalizedZoom(ZOOM) },
      scrollX: 25,
      scrollY: -30,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Pointer.resetAll();
    restoreOriginalGetBoundingClientRect();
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
    expectMove(
      getContentMove(() => {
        fireEvent.pointerDown(canvas(), at(300, 300));
        fireEvent.pointerMove(window, at(340, 280));
        fireEvent.pointerUp(window, { ...at(340, 280), buttons: 0 });
      }),
      { x: 40, y: -20 },
    );
  });

  it("moves the content against the wheel", () => {
    API.setAppState({ inputDevice: "trackpad" });
    const wheel = (init: WheelEventInit) =>
      getContentMove(() => fireEvent.wheel(canvas(), init));

    expectMove(wheel({ deltaX: 30, deltaY: 50 }), { x: -30, y: -50 });
    expectMove(wheel({ deltaY: 50, shiftKey: true }), { x: -50, y: 0 });
    expectMove(wheel({ deltaY: 50, shiftKey: true, ctrlKey: true }), {
      x: 0,
      y: -50,
    });
  });

  it("moves the content with the fingers on a two-finger pan", () => {
    const pan = (
      [x1, y1]: [number, number],
      [x2, y2]: [number, number],
      delta: { x: number; y: number },
    ) => {
      const finger1 = new Pointer("touch", 1);
      const finger2 = new Pointer("touch", 2);
      finger1.downAt(x1, y1);
      finger2.downAt(x2, y2);
      const move = getContentMove(() => {
        finger1.move(delta.x, delta.y);
        finger2.move(delta.x, delta.y);
      });
      finger1.up();
      finger2.up();
      return move;
    };

    // across the line between the fingers, so that the zoom ends where it
    // began. The app moves the content by 2x the move of the centre.
    const vertical = pan([400, 300], [800, 300], { x: 0, y: 10 });
    expect(vertical.x).toBeCloseTo(0, 0);
    expect(vertical.y).toBeCloseTo(20, 0);
    const horizontal = pan([600, 200], [600, 600], { x: 10, y: 0 });
    expect(horizontal.x).toBeCloseTo(20, 0);
    expect(horizontal.y).toBeCloseTo(0, 0);
  });

  it("moves an element in the screen direction of the arrow key", () => {
    const rect = API.createElement({
      type: "rectangle",
      x: 100,
      y: 100,
      width: 50,
      height: 50,
    });
    API.setElements([rect]);
    API.setSelectedElements([rect]);

    const press = (key: string) => {
      const from = toScreen(h.elements[0].x, h.elements[0].y);
      Keyboard.keyPress(key);
      const to = toScreen(h.elements[0].x, h.elements[0].y);
      return { x: to.x - from.x, y: to.y - from.y };
    };

    // one scene unit
    expectMove(press(KEYS.ARROW_RIGHT), { x: ZOOM, y: 0 });
    expectMove(press(KEYS.ARROW_LEFT), { x: -ZOOM, y: 0 });
    expectMove(press(KEYS.ARROW_DOWN), { x: 0, y: ZOOM });
    expectMove(press(KEYS.ARROW_UP), { x: 0, y: -ZOOM });
  });

  /** the screen box of an element, relative to the editor */
  const getScreenBox = ({
    x,
    y,
    width,
    height,
  }: Pick<ExcalidrawElement, "x" | "y" | "width" | "height">) => {
    const a = toScreen(x, y);
    const b = toScreen(x + width, y + height);
    return {
      left: Math.min(a.x, b.x) - h.state.offsetLeft,
      top: Math.min(a.y, b.y) - h.state.offsetTop,
      right: Math.max(a.x, b.x) - h.state.offsetLeft,
      bottom: Math.max(a.y, b.y) - h.state.offsetTop,
    };
  };

  it("puts a frame name, and its hit bounds, above the visual top left", async () => {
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
    const frameBox = getScreenBox(frame);
    expect(parseFloat(title.style.left)).toBeCloseTo(frameBox.left);
    expect(HEIGHT - parseFloat(title.style.bottom)).toBeCloseTo(
      frameBox.top - FRAME_STYLE.nameOffsetY,
    );

    title.getBoundingClientRect = () => ({ width: 60, height: 20 } as DOMRect);
    h.app.frameNameBoundsCache._cache.clear();
    const hitBox = getScreenBox(h.app.frameNameBoundsCache.get(frame)!);
    expect(hitBox.left).toBeCloseTo(frameBox.left);
    expect(hitBox.right).toBeCloseTo(frameBox.left + 60);
    expect(hitBox.bottom).toBeCloseTo(frameBox.top - FRAME_STYLE.nameOffsetY);
    expect(hitBox.top).toBeCloseTo(frameBox.top - FRAME_STYLE.nameOffsetY - 20);
  });

  it("puts an embed, with its render offset, on its element", async () => {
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
    const getOrigin = () => {
      const [, x, y] = container.style.transform.match(
        /translate\((.+?)px, (.+?)px\)/,
      )!;
      return { x: Number(x) + h.state.offsetLeft, y: Number(y) };
    };

    // the origin of the container is the scene top left, also when mirrored
    expectMove(getOrigin(), toScreen(100, 120));

    act(() =>
      h.app.api.setElementRenderOverrides(
        new Map([[embed.id, { offset: { x: 30, y: 10 } }]]),
      ),
    );
    expectMove(getOrigin(), toScreen(130, 130));
  });

  it("finds that a side panel hides an element, and asks to reveal only that one", () => {
    vi.spyOn(h.app.viewport, "getOffsets").mockReturnValue({
      left: 300,
      top: 100,
      right: 0,
      bottom: 0,
    });
    const setViewport = vi.spyOn(h.app.viewport, "setViewport");
    /** an element that shows at a 40px box on screen */
    const elementAt = (left: number, top: number) => {
      const a = viewportCoordsToSceneCoords(
        { clientX: left, clientY: top },
        h.state,
      );
      const b = viewportCoordsToSceneCoords(
        { clientX: left + 40, clientY: top + 40 },
        h.state,
      );
      return API.createElement({
        type: "rectangle",
        x: Math.min(a.x, b.x),
        y: Math.min(a.y, b.y),
        width: Math.abs(a.x - b.x),
        height: Math.abs(a.y - b.y),
      });
    };

    h.app.revealIfHidden([elementAt(WIDTH - 60, HEIGHT - 60)]);
    h.app.revealIfHidden([elementAt(310, 110)]);
    expect(setViewport).not.toHaveBeenCalled();

    act(() => h.app.revealIfHidden([elementAt(100, HEIGHT - 60)]));
    expect(setViewport).toHaveBeenCalledTimes(1);
    act(() => h.app.revealIfHidden([elementAt(WIDTH - 60, 20)]));
    expect(setViewport).toHaveBeenCalledTimes(2);
  });

  it("scrolls by a page in the screen direction of Page Up and Down", () => {
    const press = (key: string, shift = false) =>
      getContentMove(() =>
        Keyboard.withModifierKeys({ shift }, () => Keyboard.keyPress(key)),
      );

    expectMove(press(KEYS.PAGE_DOWN), { x: 0, y: -HEIGHT });
    expectMove(press(KEYS.PAGE_UP), { x: 0, y: HEIGHT });
    expectMove(press(KEYS.PAGE_DOWN, true), { x: -WIDTH, y: 0 });
    expectMove(press(KEYS.PAGE_UP, true), { x: WIDTH, y: 0 });
  });

  it("moves the content against a scrollbar drag, and the thumb with it", async () => {
    // far past each edge of the view, and further past the right and bottom
    // edges of the scene
    API.setElements([
      API.createElement({ type: "rectangle", x: -1000, y: -1000 }),
      API.createElement({ type: "rectangle", x: 4000, y: 3000 }),
    ]);
    const nextFrame = () =>
      act(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    const getThumbs = () => {
      const { horizontal, vertical } = getScrollBars(
        h.app.scene.getNonDeletedElementsMap() as any,
        WIDTH,
        HEIGHT,
        h.state as any,
      );
      return { horizontal: horizontal!, vertical: vertical! };
    };
    const drag = async (
      thumb: { x: number; y: number; width: number; height: number },
      dx: number,
      dy: number,
    ) => {
      await nextFrame();
      const mouse = new Pointer("mouse");
      const x = thumb.x + thumb.width / 2;
      const y = thumb.y + thumb.height / 2;
      return getContentMove(() => {
        mouse.downAt(x, y);
        mouse.moveTo(x + dx, y + dy);
        mouse.upAt(x + dx, y + dy);
      });
    };

    const before = getThumbs();
    const horizontal = await drag(before.horizontal, 20, 0);
    expect(horizontal.x).toBeLessThan(0);
    expect(horizontal.y).toBeCloseTo(0);
    expect(getThumbs().horizontal.x).toBeCloseTo(before.horizontal.x + 20);

    const vertical = await drag(getThumbs().vertical, 0, 20);
    expect(vertical.x).toBeCloseTo(0);
    expect(vertical.y).toBeLessThan(0);
    expect(getThumbs().vertical.y).toBeCloseTo(before.vertical.y + 20);
  });

  it("puts the scrollbar thumb on the side of the screen that the view is on", () => {
    // all the content is past the right and the bottom edge of the screen
    const { x, y } = viewportCoordsToSceneCoords(
      { clientX: WIDTH * 3, clientY: HEIGHT * 3 },
      h.state,
    );
    const { horizontal, vertical } = getScrollBars(
      new Map([
        ["a", API.createElement({ type: "rectangle", id: "a", x, y })],
      ]) as any,
      WIDTH,
      HEIGHT,
      h.state as any,
    );
    expect(horizontal!.x).toBeLessThan(20);
    expect(vertical!.y).toBeLessThan(20);
  });
});
