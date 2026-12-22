import React from "react";

import {
  FRAME_STYLE,
  KEYS,
  sceneCoordsToViewportCoords,
} from "@excalidraw/common";

import type { ExcalidrawElement } from "@excalidraw/element/types";

import { Excalidraw } from "../index";
import { getNormalizedZoom } from "../scene";

import { API } from "./helpers/api";
import { Keyboard, Pointer } from "./helpers/ui";
import {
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
    await render(<Excalidraw handleKeyboardGlobally />);
    await waitFor(() => expect(h.state.width).toBe(WIDTH));
    API.setAppState({
      viewpointFlip,
      zoom: { value: getNormalizedZoom(ZOOM) },
      scrollX: 25,
      scrollY: -30,
    });
  });

  afterEach(() => {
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
});
