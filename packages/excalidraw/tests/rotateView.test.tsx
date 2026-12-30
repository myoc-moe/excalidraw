import fs from "fs";
import path from "path";

import React from "react";
import { unstable_batchedUpdates } from "react-dom";

import {
  CURSOR_TYPE,
  KEYS,
  sceneCoordsToViewportCoords,
  viewportCoordsToSceneCoords,
} from "@excalidraw/common";

import { getVisibleSceneBounds } from "@excalidraw/element";

import type { Radians } from "@excalidraw/math";

import { actionFlipViewpointHorizontal } from "../actions/actionFlipViewpoint";
import {
  ROTATE_VIEW_CURSOR,
  ROTATE_VIEW_DRAG_CURSOR,
} from "../components/App.cursor";
import { Excalidraw } from "../index";
import { getNormalizedZoom } from "../scene";
import { constrainScrollState } from "../viewport";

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

import type { SceneBackend } from "../renderer/sceneBackend";

const { h } = window;

const WIDTH = 1200;
const HEIGHT = 800;

const mouse = new Pointer("mouse");

const toRadians = (degrees: number) => ((degrees * Math.PI) / 180) as Radians;

const getDegrees = () => (h.state.viewpointRotation * 180) / Math.PI;

const getViewport = () => ({
  scrollX: h.state.scrollX,
  scrollY: h.state.scrollY,
  zoom: h.state.zoom.value,
});

const canvas = () => GlobalTestState.interactiveCanvas;

const setup = async (props: React.ComponentProps<typeof Excalidraw> = {}) => {
  mockBoundingClientRect({
    width: WIDTH,
    height: HEIGHT,
    right: WIDTH,
    bottom: HEIGHT,
  });
  await render(<Excalidraw handleKeyboardGlobally {...props} />);
  await waitFor(() => expect(h.state.width).toBe(WIDTH));
  mouse.reset();
};

const pickRotateTool = () =>
  act(() => h.app.setActiveTool({ type: "rotateView" }));

afterEach(() => {
  restoreOriginalGetBoundingClientRect();
});

describe("MyOC regression: rotate view tool", () => {
  it.each([false, true])(
    "turns the view about the screen centre (viewModeEnabled=%s)",
    async (viewModeEnabled) => {
      await setup();
      API.setAppState({ viewModeEnabled });
      pickRotateTool();
      const viewport = getViewport();
      const undoSize = API.getUndoStack().length;
      expect(canvas().style.cursor).toBe(ROTATE_VIEW_CURSOR);

      mouse.downAt(700, 300);
      mouse.moveTo(740, 300);
      expect(getDegrees()).toBeCloseTo(20);
      expect(canvas().style.cursor).toBe(ROTATE_VIEW_DRAG_CURSOR);
      mouse.moveTo(740, 280);
      expect(getDegrees()).toBeCloseTo(30);
      mouse.moveTo(740, 340);
      expect(getDegrees()).toBeCloseTo(0);
      mouse.moveTo(660, 340);
      expect(getDegrees()).toBeCloseTo(-40);
      mouse.up();

      expect(getDegrees()).toBeCloseTo(-40);
      expect(getViewport()).toEqual(viewport);
      expect(API.getUndoStack().length).toBe(undoSize);
      expect(h.elements).toEqual([]);
      expect(h.state.cursorButton).toBe("up");
      expect(h.state.activeTool.type).toBe("rotateView");
      expect(canvas().style.cursor).toBe(ROTATE_VIEW_CURSOR);

      // the drag is over
      mouse.moveTo(900, 340);
      expect(getDegrees()).toBeCloseTo(-40);
    },
  );

  it("toggles like the hand tool", async () => {
    await setup({ keymap: { "tool:rotateView": ["Y"] } });
    Keyboard.keyPress(KEYS.P);
    Keyboard.keyPress("y");
    expect(h.state.activeTool.type).toBe("rotateView");
    Keyboard.keyPress("y");
    expect(h.state.activeTool.type).toBe("freedraw");
    Keyboard.keyPress("y");
    Keyboard.keyPress(KEYS.ESCAPE);
    expect(h.state.activeTool.type).toBe("freedraw");
  });

  it("is next to the hand in the toolbar, and is a command", async () => {
    await setup();
    const button = document.querySelector(
      "[data-testid='toolbar-hand']",
    )!.nextElementSibling;
    expect(button).toHaveAttribute("data-testid", "toolbar-rotateView");
    expect(
      h.app.api
        .getCommandCatalog()
        .find((entry) => entry.id === "tool:rotateView"),
    ).toEqual({
      id: "tool:rotateView",
      kind: "tool",
      label: "Rotate view",
      icon: expect.anything(),
    });
    act(() => {
      h.app.api.executeCommand("tool:rotateView");
    });
    expect(h.state.activeTool.type).toBe("rotateView");
  });

  it("locks to 15 degrees with Ctrl or the magnet, not with both", async () => {
    await setup();
    pickRotateTool();
    mouse.downAt(600, 300);
    mouse.moveTo(644, 300);
    expect(getDegrees()).toBeCloseTo(22);
    // while the pointer rests
    Keyboard.withModifierKeys({ ctrl: true }, () => {
      Keyboard.keyDown("Control");
      expect(getDegrees()).toBeCloseTo(15);
      mouse.moveTo(648, 300);
      expect(getDegrees()).toBeCloseTo(30);
    });
    Keyboard.keyUp("Control");
    expect(getDegrees()).toBeCloseTo(24);
    mouse.up();

    API.setAppState({
      objectsSnapModeEnabled: true,
      viewpointRotation: toRadians(0),
    });
    mouse.downAt(600, 300);
    mouse.moveTo(644, 300);
    expect(getDegrees()).toBeCloseTo(15);
    Keyboard.withModifierKeys({ ctrl: true }, () => mouse.moveTo(646, 300));
    expect(getDegrees()).toBeCloseTo(23);
    mouse.up();
  });

  it("snaps near a right angle, once the drag was further away", async () => {
    await setup();
    pickRotateTool();
    mouse.downAt(600, 300);
    mouse.moveTo(606, 300);
    expect(getDegrees()).toBeCloseTo(3);
    mouse.moveTo(620, 300);
    expect(getDegrees()).toBeCloseTo(10);
    mouse.moveTo(608, 300);
    expect(getDegrees()).toBe(0);
    mouse.moveTo(774, 300);
    expect(h.state.viewpointRotation).toBe(Math.PI / 2);
    mouse.up();
  });

  it.each([false, true])(
    "goes back to upright on a double-click (viewModeEnabled=%s)",
    async (viewModeEnabled) => {
      await setup();
      API.setAppState({ viewModeEnabled, viewpointRotation: toRadians(-160) });
      pickRotateTool();
      const viewport = getViewport();
      mouse.doubleClickAt(600, 300);
      await waitFor(() => expect(h.state.viewpointRotation).toBe(0));
      expect(getViewport()).toEqual(viewport);
      expect(h.elements).toEqual([]);
    },
  );

  it("goes on from the mirrored angle after a flip", async () => {
    await setup();
    pickRotateTool();
    mouse.downAt(600, 300);
    mouse.moveTo(660, 300);
    API.executeAction(actionFlipViewpointHorizontal);
    expect(getDegrees()).toBeCloseTo(-30);
    mouse.moveTo(680, 300);
    expect(getDegrees()).toBeCloseTo(-20);
    mouse.up();
  });

  it("ends the drag when the pointer is lost, and pans with Space", async () => {
    await setup();
    pickRotateTool();
    mouse.downAt(600, 300);
    mouse.moveTo(660, 300);
    fireEvent.blur(window);
    mouse.moveTo(700, 300);
    expect(getDegrees()).toBeCloseTo(30);
    mouse.up();

    const { scrollX } = h.state;
    Keyboard.keyDown(KEYS.SPACE);
    mouse.downAt(600, 300);
    mouse.moveTo(660, 300);
    mouse.up();
    Keyboard.keyUp(KEYS.SPACE);
    expect(getDegrees()).toBeCloseTo(30);
    expect(h.state.scrollX).not.toBe(scrollX);
    expect(canvas().style.cursor).toBe(ROTATE_VIEW_CURSOR);
  });
});

describe("MyOC regression: a view rotation and other input", () => {
  const touch = new Pointer("touch");

  const tapAt = (x: number, y: number, moveBy = 0) => {
    touch.downAt(x, y);
    fireEvent.touchStart(canvas(), { touches: [{ clientX: x, clientY: y }] });
    if (moveBy) {
      touch.moveTo(x + moveBy, y);
    }
    touch.up();
  };

  it("goes back to upright on a double-tap, not on 2 quick drags", async () => {
    await setup();
    pickRotateTool();
    tapAt(600, 300, 80);
    tapAt(605, 300, 80);
    expect(getDegrees()).toBeCloseTo(80);

    act(() => (h.app.constructor as any).resetTapTwice());
    tapAt(600, 300);
    tapAt(600, 300);
    await waitFor(() => expect(h.state.viewpointRotation).toBe(0));
  });

  it("ends a drag on an unmount", async () => {
    await setup();
    pickRotateTool();
    mouse.downAt(600, 300);
    mouse.moveTo(660, 300);
    const { rotate } = h.app;
    GlobalTestState.renderResult.unmount();
    expect(rotate.isActive()).toBe(false);
  });

  it("does not zoom with the wheel during a drag", async () => {
    await setup();
    pickRotateTool();
    mouse.downAt(600, 300);
    mouse.moveTo(660, 300);
    const viewport = getViewport();
    fireEvent.wheel(canvas(), { deltaY: -100, ctrlKey: true });
    expect(getViewport()).toEqual(viewport);
    mouse.up();
  });

  it("ends a drag on a second finger and on pointercancel", async () => {
    await setup();
    pickRotateTool();
    const second = new Pointer("touch", 2);
    touch.downAt(600, 300);
    touch.moveTo(660, 300);
    expect(getDegrees()).toBeCloseTo(30);
    second.downAt(800, 300);
    expect(h.app.rotate.isActive()).toBe(false);
    second.moveTo(804, 300);
    expect(getDegrees()).toBeCloseTo(30);
    second.up();
    touch.up();

    touch.downAt(600, 300);
    fireEvent.pointerCancel(canvas(), { pointerId: 1, pointerType: "touch" });
    expect(h.app.rotate.isActive()).toBe(false);
    touch.moveTo(700, 300);
    expect(getDegrees()).toBeCloseTo(30);
  });

  it("does not turn, nor jump later, while the view goes to a locked box", async () => {
    await setup();
    pickRotateTool();
    act(() =>
      h.app.viewport.setViewport({
        target: { x: 0, y: 0, width: 3000, height: 3000 },
        lock: { scroll: true },
        animation: { duration: 200 },
      }),
    );
    mouse.downAt(600, 300);
    mouse.moveTo(700, 300);
    expect(h.state.viewpointRotation).toBe(0);
    await waitFor(() => expect(h.state.scrollConstraints).not.toBeNull());
    mouse.moveTo(720, 300);
    expect(getDegrees()).toBeCloseTo(10);
    mouse.up();
  });
});

describe("MyOC regression: Shift+Space turns the view", () => {
  const holdKeys = (first: "shift" | "space") => {
    if (first === "shift") {
      Keyboard.withModifierKeys({ shift: true }, () => {
        Keyboard.keyDown(KEYS.SHIFT);
        Keyboard.keyDown(KEYS.SPACE);
      });
    } else {
      Keyboard.keyDown(KEYS.SPACE);
      Keyboard.withModifierKeys({ shift: true }, () =>
        Keyboard.keyDown(KEYS.SHIFT),
      );
    }
  };

  const drag = (toX: number) => {
    mouse.downAt(600, 300);
    mouse.moveTo(toX, 300);
    mouse.up();
  };

  it.each([
    { first: "shift", viewModeEnabled: false },
    { first: "space", viewModeEnabled: false },
    { first: "shift", viewModeEnabled: true },
    { first: "space", viewModeEnabled: true },
  ] as const)(
    "turns while held, $first first (viewModeEnabled=$viewModeEnabled)",
    async ({ first, viewModeEnabled }) => {
      await setup();
      Keyboard.keyPress(KEYS.R);
      API.setAppState({ viewModeEnabled });
      const viewport = getViewport();

      holdKeys(first);
      expect(canvas().style.cursor).toBe(ROTATE_VIEW_CURSOR);
      drag(660);
      expect(getDegrees()).toBeCloseTo(30);
      expect(getViewport()).toEqual(viewport);
      expect(h.elements).toEqual([]);

      // without Shift, Space pans
      Keyboard.keyUp(KEYS.SHIFT);
      expect(canvas().style.cursor).toBe(CURSOR_TYPE.GRAB);
      drag(660);
      expect(getDegrees()).toBeCloseTo(30);
      expect(getViewport()).not.toEqual(viewport);

      Keyboard.keyUp(KEYS.SPACE);
      expect(h.state.activeTool.type).toBe("rectangle");
      expect(canvas().style.cursor).toBe(
        viewModeEnabled ? CURSOR_TYPE.GRAB : CURSOR_TYPE.CROSSHAIR,
      );
    },
  );

  it("shows the cursor of the held key after a pan in view mode", async () => {
    await setup();
    API.setAppState({ viewModeEnabled: true });
    Keyboard.keyDown(KEYS.SPACE);
    drag(660);
    expect(canvas().style.cursor).toBe(CURSOR_TYPE.GRAB);
    Keyboard.keyUp(KEYS.SPACE);
  });

  it("does not stop a drag when the keys are released", async () => {
    await setup();
    holdKeys("shift");
    mouse.downAt(600, 300);
    mouse.moveTo(640, 300);
    Keyboard.keyUp(KEYS.SHIFT);
    Keyboard.keyUp(KEYS.SPACE);
    expect(canvas().style.cursor).toBe(ROTATE_VIEW_DRAG_CURSOR);
    mouse.moveTo(680, 300);
    expect(getDegrees()).toBeCloseTo(40);
    mouse.up();
    expect(canvas().style.cursor).toBe("");
    drag(700);
    expect(getDegrees()).toBeCloseTo(40);
  });

  it("forgets the keys when the window loses the focus", async () => {
    await setup();
    holdKeys("shift");
    API.setAppState({ viewModeEnabled: true });
    holdKeys("shift");
    fireEvent.blur(window);
    expect(canvas().style.cursor).toBe(CURSOR_TYPE.GRAB);
    drag(700);
    expect(getDegrees()).toBe(0);
  });

  it.each(["shift", "space"] as const)(
    "turns the view with the laser in view mode, %s first",
    async (first) => {
      await setup();
      API.setAppState({ viewModeEnabled: true });
      act(() => h.app.setActiveTool({ type: "laser" }));
      const viewport = getViewport();
      holdKeys(first);
      drag(660);
      expect(getDegrees()).toBeCloseTo(30);
      // Space alone is not for the laser
      Keyboard.keyUp(KEYS.SHIFT);
      drag(660);
      expect(getViewport()).toEqual(viewport);
      Keyboard.keyUp(KEYS.SPACE);
    },
  );

  it("starts a pan and no rotation with Space alone, also with the tool on", async () => {
    await setup();
    pickRotateTool();
    const { scrollX } = h.state;
    Keyboard.keyDown(KEYS.SPACE);
    drag(660);
    expect(getDegrees()).toBe(0);
    expect(h.state.scrollX).not.toBe(scrollX);
    Keyboard.withModifierKeys({ shift: true }, () =>
      Keyboard.keyDown(KEYS.SHIFT),
    );
    drag(660);
    expect(getDegrees()).toBeCloseTo(30);
    Keyboard.keyUp(KEYS.SPACE);
  });
});

describe("MyOC regression: two-finger twist", () => {
  const CENTRE = { x: 700, y: 500 };
  const left = new Pointer("touch", 1);
  const right = new Pointer("touch", 2);

  /** the 2 fingers around a point, at an angle */
  const getFingers = (degrees: number, distance: number, centre = CENTRE) => {
    const dx = (Math.cos(toRadians(degrees)) * distance) / 2;
    const dy = (Math.sin(toRadians(degrees)) * distance) / 2;
    return [
      { x: centre.x - dx, y: centre.y - dy },
      { x: centre.x + dx, y: centre.y + dy },
    ];
  };

  const press = (degrees = 0, distance = 200) => {
    const [a, b] = getFingers(degrees, distance);
    left.downAt(a.x, a.y);
    right.downAt(b.x, b.y);
  };

  const moveTo = (degrees: number, distance = 200, centre = CENTRE) => {
    const [a, b] = getFingers(degrees, distance, centre);
    left.moveTo(a.x, a.y);
    right.moveTo(b.x, b.y);
  };

  /** in steps of 2 degrees */
  const twist = (from: number, to: number) => {
    const step = Math.sign(to - from) * 2;
    for (let degrees = from; degrees !== to; degrees += step) {
      moveTo(degrees + step);
    }
  };

  const release = () => {
    left.up();
    right.up();
  };

  const getScenePoint = (centre = CENTRE) =>
    viewportCoordsToSceneCoords(
      { clientX: centre.x, clientY: centre.y },
      h.state,
    );

  beforeEach(() => {
    left.reset();
    right.reset();
  });

  it("keeps the angle on a pan, and on a pinch with a small twist", async () => {
    await setup();
    API.setAppState({ viewpointRotation: toRadians(20) });
    press();
    const { scrollX, zoom } = h.state;
    moveTo(0, 200, { x: 760, y: 540 });
    expect(h.state.scrollX).not.toBe(scrollX);
    expect(getDegrees()).toBeCloseTo(20);

    // 25 px of travel are 14.3 degrees at this distance
    for (const degrees of [4, 8, 12, 14]) {
      moveTo(degrees, 200 + degrees * 10);
    }
    expect(h.state.zoom.value).toBeGreaterThan(zoom.value);
    expect(getDegrees()).toBeCloseTo(20);
    release();
    expect(getDegrees()).toBeCloseTo(20);
  });

  // Canvas 2D moves by twice the distance, and loses the first of two events that
  // come before a render. A renderer that renders after each one moved too far.
  it("moves the content as far as the fingers with a `SceneBackend`", async () => {
    await setup();
    h.app.canvasLayers.backend = {
      canvas: document.createElement("canvas"),
      render: () => {},
      flush: () => {},
      destroy: () => {},
    } as unknown as SceneBackend;
    press();
    const { scrollX, scrollY } = h.state;
    moveTo(0, 200, { x: CENTRE.x + 30, y: CENTRE.y + 40 });
    expect(h.state.scrollX - scrollX).toBeCloseTo(30);
    expect(h.state.scrollY - scrollY).toBeCloseTo(40);

    act(() => {
      unstable_batchedUpdates(() => {
        moveTo(0, 200, { x: CENTRE.x + 50, y: CENTRE.y + 90 });
      });
    });
    expect(h.state.scrollX - scrollX).toBeCloseTo(50);
    expect(h.state.scrollY - scrollY).toBeCloseTo(90);
    release();
  });

  it("keeps the content under the fingers when a pan becomes a twist", async () => {
    await setup();
    h.app.canvasLayers.backend = {
      canvas: document.createElement("canvas"),
      render: () => {},
      flush: () => {},
      destroy: () => {},
    } as unknown as SceneBackend;
    press();
    const toClient = ({ x, y }: { x: number; y: number }) =>
      sceneCoordsToViewportCoords({ sceneX: x, sceneY: y }, h.state);
    const point = viewportCoordsToSceneCoords(
      { clientX: CENTRE.x, clientY: CENTRE.y },
      h.state,
    );
    for (let step = 1; step <= 12; step++) {
      const centre = { x: CENTRE.x + step * 20, y: CENTRE.y };
      // both events come before a render
      act(() => {
        unstable_batchedUpdates(() => moveTo(step * 4, 200, centre));
      });
      const client = toClient(point);
      expect(client.x).toBeCloseTo(centre.x, 0);
      expect(client.y).toBeCloseTo(centre.y, 0);
    }
    expect(h.state.viewpointRotation).not.toBe(0);
    release();
  });

  it("turns about the point between the fingers after the threshold", async () => {
    await setup();
    API.setAppState({
      viewpointRotation: toRadians(20),
      scrollX: 30,
      scrollY: -50,
    });
    const undoSize = API.getUndoStack().length;
    press();
    twist(0, 20);
    // from the threshold on, the same point stays between the fingers
    const scenePoint = getScenePoint();
    twist(20, 60);
    // the first step past the threshold turns nothing, so there is no jump
    expect(getDegrees()).toBeGreaterThan(20 + 60 - 17);
    expect(getDegrees()).toBeLessThan(20 + 60 - 14);
    expect(getScenePoint().x).toBeCloseTo(scenePoint.x);
    expect(getScenePoint().y).toBeCloseTo(scenePoint.y);

    // then also a zoom
    const degrees = getDegrees();
    for (let step = 1; step <= 20; step++) {
      moveTo(60 + step / 5, 200 + step * 5);
    }
    expect(getDegrees()).toBeCloseTo(degrees + 4);
    expect(h.state.zoom.value).toBeCloseTo(1.5);
    expect(getScenePoint().x).toBeCloseTo(scenePoint.x);
    expect(getScenePoint().y).toBeCloseTo(scenePoint.y);
    release();
    expect(API.getUndoStack().length).toBe(undoSize);
  });

  it("turns to the left too, across the back of the circle", async () => {
    await setup();
    press(170);
    twist(170, 230);
    expect(getDegrees()).toBeGreaterThan(40);
    twist(230, 130);
    expect(getDegrees()).toBeLessThan(-50);
    release();
  });

  it("follows the magnet", async () => {
    await setup();
    API.setAppState({ objectsSnapModeEnabled: true });
    press();
    twist(0, 50);
    expect(getDegrees() / 15).toBeCloseTo(Math.round(getDegrees() / 15));
    expect(getDegrees()).toBeGreaterThan(25);
    release();
  });

  it("settles near a right angle, and only there", async () => {
    await setup();
    // the soft snap holds the angle only after 5 degrees, so go 3 further
    API.setAppState({ viewpointRotation: (Math.PI / 2) as Radians });
    press();
    twist(0, 18);
    expect(getDegrees()).toBeGreaterThan(91);
    expect(getDegrees()).toBeLessThan(95);
    const scenePoint = getScenePoint();
    release();
    await waitFor(() => expect(h.state.viewpointRotation).toBe(Math.PI / 2));
    expect(getScenePoint().x).toBeCloseTo(scenePoint.x);
    expect(getScenePoint().y).toBeCloseTo(scenePoint.y);

    press();
    twist(0, 40);
    const degrees = getDegrees();
    release();
    expect(h.app.rotate.getPendingRotation()).toBeNull();
    expect(getDegrees()).toBeCloseTo(degrees);
  });

  const twistToSettle = () => {
    API.setAppState({ viewpointRotation: (Math.PI / 2) as Radians });
    press();
    twist(0, 18);
    expect(getDegrees()).toBeGreaterThan(91);
  };

  it("is at the settled angle for a press during the settle", async () => {
    await setup();
    act(() => h.app.setActiveTool({ type: "rectangle" }));
    twistToSettle();
    release();
    expect(getDegrees()).toBeGreaterThan(91);
    mouse.downAt(300, 300);
    expect(h.state.viewpointRotation).toBe(Math.PI / 2);
    mouse.moveTo(350, 340);
    mouse.up();
    expect(h.elements[0].angle).toBeCloseTo((3 * Math.PI) / 2);
  });

  it("does not jump after the view went to a locked box", async () => {
    await setup();
    act(() =>
      h.app.viewport.setViewport({
        target: { x: 0, y: 0, width: 3000, height: 3000 },
        lock: { scroll: true },
        animation: { duration: 600 },
      }),
    );
    press();
    for (const degrees of [10, 20, 30, 40, 50, 60]) {
      moveTo(degrees);
    }
    expect(getDegrees()).toBe(0);
    await waitFor(() => expect(h.state.scrollConstraints).not.toBeNull());
    moveTo(61);
    expect(getDegrees()).toBe(0);
    release();
  });

  it("does not change the fingers of the twist on a third finger", async () => {
    await setup();
    press();
    twist(0, 40);
    const degrees = getDegrees();
    const third = new Pointer("touch", 3);
    third.downAt(300, 700);
    left.up();
    third.moveTo(310, 690);
    expect(getDegrees()).toBeCloseTo(degrees);
    right.up();
    third.up();
  });

  it("releases the overscroll of a locked view after the settle", async () => {
    await setup();
    act(() =>
      h.app.viewport.setViewport({
        target: { x: 0, y: 0, width: 600, height: 600 },
        fit: "none",
        lock: { scroll: true, overscroll: 150 },
        animation: false,
      }),
    );
    const getOverscroll = () => {
      const resting = constrainScrollState(h.state);
      return Math.hypot(
        h.state.scrollX - resting.scrollX,
        h.state.scrollY - resting.scrollY,
      );
    };
    twistToSettle();
    moveTo(18, 200, { x: CENTRE.x + 50, y: CENTRE.y });
    const overscroll = getOverscroll();
    expect(overscroll).toBeGreaterThan(40);
    release();
    await waitFor(() => expect(h.state.viewpointRotation).toBe(Math.PI / 2));
    expect(getOverscroll()).toBeGreaterThan(overscroll / 2);
    await waitFor(() => expect(getOverscroll()).toBeCloseTo(0));
  });

  it("only pans while a pen draws, as the pinch does", async () => {
    await setup();
    act(() => h.app.setActiveTool({ type: "freedraw" }));
    API.setAppState({ penMode: true });
    press();
    twist(0, 60);
    expect(getDegrees()).toBe(0);
    expect(h.state.zoom.value).toBe(1);
    release();
  });

  it("starts again from zero after a finger lifts", async () => {
    await setup();
    press();
    twist(0, 40);
    const degrees = getDegrees();
    right.up();
    left.moveTo(400, 200);
    expect(getDegrees()).toBeCloseTo(degrees);
    left.up();
    press();
    twist(0, 10);
    expect(getDegrees()).toBeCloseTo(degrees);
    release();
  });

  it("ends a one-finger draw first, and leaves its shape level", async () => {
    await setup();
    API.setAppState({ viewpointRotation: toRadians(30) });
    act(() => h.app.setActiveTool({ type: "rectangle" }));
    left.downAt(600, 500);
    left.moveTo(660, 560);
    expect(h.state.newElement).not.toBeNull();
    right.downAt(800, 500);
    expect(h.state.newElement).toBeNull();
    const [rectangle] = h.elements;
    const { x, y, width, height, angle } = rectangle;
    expect(angle).toBeCloseTo(toRadians(330));

    for (let y = 500; y <= 700; y += 10) {
      right.moveTo(800, y);
    }
    expect(getDegrees()).toBeGreaterThan(40);
    left.up();
    right.up();
    expect(h.elements.length).toBe(1);
    expect(rectangle).toMatchObject({ x, y, width, height, angle });
  });

  it("ends a move of an element first", async () => {
    await setup();
    const rectangle = API.createElement({
      type: "rectangle",
      x: 100,
      y: 100,
      width: 100,
      height: 100,
      backgroundColor: "red",
    });
    API.setElements([rectangle]);
    left.downAt(150, 150);
    left.moveTo(200, 150);
    expect(h.state.selectedElementsAreBeingDragged).toBe(true);
    const { x } = h.elements[0];
    expect(x).toBeGreaterThan(100);
    right.downAt(400, 150);
    expect(h.state.selectedElementsAreBeingDragged).toBe(false);
    for (let y = 150; y <= 300; y += 10) {
      right.moveTo(400, y);
    }
    expect(getDegrees()).toBeGreaterThan(10);
    expect(h.elements[0]).toMatchObject({ x, y: 100, angle: 0 });
    release();
  });

  it("keeps the overscroll of a locked view until the fingers lift", async () => {
    await setup();
    act(() =>
      h.app.viewport.setViewport({
        target: { x: 0, y: 0, width: 600, height: 600 },
        fit: "none",
        lock: { scroll: true, overscroll: 150 },
        animation: false,
      }),
    );
    // the view turns about a point off its centre, and the fingers pan it
    press();
    twist(0, 90);
    moveTo(94, 200, { x: CENTRE.x + 50, y: CENTRE.y });
    const resting = constrainScrollState(h.state);
    expect(
      Math.hypot(
        h.state.scrollX - resting.scrollX,
        h.state.scrollY - resting.scrollY,
      ),
    ).toBeGreaterThan(20);
    release();
    await waitFor(() => {
      const resting = constrainScrollState(h.state);
      expect(h.state.scrollX).toBeCloseTo(resting.scrollX);
      expect(h.state.scrollY).toBeCloseTo(resting.scrollY);
    });
  });
});

describe("MyOC regression: indicator and hint of a view rotation", () => {
  const getIndicator = () =>
    document.querySelector("[data-testid='view-rotation-indicator']")!;
  const isIndicatorVisible = () =>
    getIndicator().classList.contains("ViewRotationIndicator--visible");
  const getHint = () => document.querySelector(".HintViewer")?.textContent;

  const FREE = "Drag to rotate the view. Hold Ctrl to snap to every 15°";
  const LOCKED = "Drag to rotate in 15° steps. Hold Ctrl to rotate freely";

  it("shows an arrow at the angle of the view, only while it turns", async () => {
    await setup();
    pickRotateTool();
    mouse.downAt(600, 300);
    expect(isIndicatorVisible()).toBe(false);
    mouse.moveTo(660, 300);
    expect(isIndicatorVisible()).toBe(true);
    expect(getIndicator().querySelector("svg")!.style.transform).toBe(
      `rotate(${h.state.viewpointRotation}rad)`,
    );
    expect(getIndicator().textContent).toBe("");
    mouse.up();
    expect(isIndicatorVisible()).toBe(false);

    act(() => h.app.rotate.turnTo(0 as Radians));
    expect(isIndicatorVisible()).toBe(true);
    await waitFor(() => expect(isIndicatorVisible()).toBe(false));
    expect(h.state.viewpointRotation).toBe(0);
  });

  it("has the colours of the islands", () => {
    // jsdom does not expose the imported SCSS rules
    const styles = fs.readFileSync(
      path.resolve(__dirname, "../components/ViewRotationIndicator.scss"),
      "utf8",
    );
    expect(styles).toContain("background-color: var(--island-bg-color);");
    expect(styles).toContain("box-shadow: var(--shadow-island);");
  });

  it.each([false, true])(
    "shows the hint with the tool or the keys, and follows the magnet (viewModeEnabled=%s)",
    async (viewModeEnabled) => {
      await setup();
      API.setAppState({ viewModeEnabled });
      const before = getHint();
      expect(before).not.toBe(FREE);

      pickRotateTool();
      expect(getHint()).toBe(FREE);
      API.setAppState({ objectsSnapModeEnabled: true });
      expect(getHint()).toBe(LOCKED);
      API.setAppState({ objectsSnapModeEnabled: false });

      act(() => h.app.setActiveTool({ type: "selection" }));
      expect(getHint()).toBe(before);
      Keyboard.withModifierKeys({ shift: true }, () =>
        Keyboard.keyDown(KEYS.SPACE),
      );
      expect(getHint()).toBe(FREE);
      Keyboard.keyUp(KEYS.SPACE);
      expect(getHint()).toBe(before);
    },
  );

  it("names no key on a touch device, and follows the hints preference", async () => {
    await setup();
    pickRotateTool();
    API.setAppState({ showHints: false });
    expect(getHint()).toBeUndefined();
    API.setAppState({ showHints: true });
    const touch = new Pointer("touch");
    touch.clickAt(600, 300);
    expect(getHint()).toBe("Drag to rotate the view");
  });

  it("does not animate with reduced motion", async () => {
    await setup();
    const { matchMedia } = window;
    window.matchMedia = (query) =>
      ({ matches: query.includes("reduced-motion") } as MediaQueryList);
    try {
      API.setAppState({ viewpointRotation: toRadians(100) });
      act(() => h.app.rotate.turnTo(0 as Radians));
      expect(getDegrees()).toBeCloseTo(0);
    } finally {
      window.matchMedia = matchMedia;
    }
  });
});

describe("MyOC regression: restore a view, and turn it by a command", () => {
  const FLIPS = [
    { horizontal: false, vertical: false },
    { horizontal: true, vertical: false },
    { horizontal: false, vertical: true },
    { horizontal: true, vertical: true },
  ];

  const saveView = () => {
    const [x1, y1, x2, y2] = getVisibleSceneBounds(h.state);
    return {
      target: { x: x1, y: y1, width: x2 - x1, height: y2 - y1 },
      fit: "contain",
      viewpoint: {
        rotation: h.state.viewpointRotation,
        flip: h.state.viewpointFlip,
      },
    } as const;
  };

  const expectView = (
    viewport: ReturnType<typeof getViewport>,
    { viewpoint }: ReturnType<typeof saveView>,
  ) => {
    const { scrollX, scrollY, zoom } = getViewport();
    expect(scrollX).toBeCloseTo(viewport.scrollX);
    expect(scrollY).toBeCloseTo(viewport.scrollY);
    expect(zoom).toBeCloseTo(viewport.zoom, 5);
    expect(h.state.viewpointRotation).toBe(viewpoint.rotation);
    expect(h.state.viewpointFlip).toEqual(viewpoint.flip);
  };

  it.each(
    FLIPS.flatMap((viewpointFlip) =>
      [0, 30, 90, -135].map((degrees) => ({ degrees, viewpointFlip })),
    ),
  )(
    "restores position, zoom, angle and flip exactly: %j",
    async ({ degrees, viewpointFlip }) => {
      await setup();
      API.setAppState({
        viewpointFlip,
        viewpointRotation: toRadians(degrees),
        scrollX: 123,
        scrollY: -45,
        zoom: { value: getNormalizedZoom(1.7) },
      });
      const viewport = getViewport();
      const view = saveView();
      API.setAppState({
        viewpointFlip: FLIPS[0],
        viewpointRotation: toRadians(50),
        scrollX: 0,
        scrollY: 0,
        zoom: { value: getNormalizedZoom(0.5) },
      });
      act(() => h.app.api.setViewport({ ...view, animation: false }));
      expectView(viewport, view);
    },
  );

  it("turns by the shortest way, but does not animate a flip", async () => {
    await setup();
    const setAngle = (degrees: number) =>
      API.setAppState({ viewpointRotation: toRadians(degrees) });
    setAngle(-170);
    const view = saveView();
    const viewport = getViewport();
    setAngle(170);
    API.setAppState({ scrollX: 500 });

    const seen: number[] = [];
    const unsubscribe = h.app.onStateChange("viewpointRotation", () =>
      seen.push(getDegrees()),
    );
    act(() => h.app.api.setViewport({ ...view, animation: { duration: 100 } }));
    await waitFor(() => expect(getDegrees()).toBeCloseTo(-170));
    await waitFor(() => expect(h.app.viewport.isAnimating).toBe(false));
    expect(seen.length).toBeGreaterThan(1);
    expect(seen.every((degrees) => Math.abs(degrees) >= 169.9)).toBe(true);
    expectView(viewport, view);
    unsubscribe();

    API.setAppState({
      viewpointFlip: FLIPS[1],
      viewpointRotation: toRadians(0),
    });
    act(() => h.app.api.setViewport(view));
    expect(h.app.viewport.isAnimating).toBe(false);
    expectView(viewport, view);
  });

  it("goes on to the mirrored angle when the user flips on the way", async () => {
    await setup();
    const view = { ...saveView() };
    act(() =>
      h.app.api.setViewport({
        ...view,
        viewpoint: { rotation: toRadians(40), flip: FLIPS[0] },
        animation: { duration: 100 },
      }),
    );
    API.executeAction(actionFlipViewpointHorizontal);
    await waitFor(() => expect(h.app.viewport.isAnimating).toBe(false));
    expect(getDegrees()).toBeCloseTo(-40);
    expect(h.state.viewpointFlip).toEqual(FLIPS[1]);
  });

  it("turns to the next 15 degrees, one step for each click", async () => {
    await setup({ viewModeEnabled: true });
    const { scrollX, scrollY } = h.state;
    API.setAppState({ viewpointRotation: toRadians(22) });
    const run = (id: string) =>
      act(() => {
        expect(h.app.api.executeCommand(id)).toBe(true);
      });
    run("action:rotateViewRight");
    run("action:rotateViewRight");
    await waitFor(() => expect(getDegrees()).toBeCloseTo(45));
    run("action:rotateViewLeft");
    await waitFor(() => expect(getDegrees()).toBeCloseTo(30));
    run("action:resetViewRotation");
    await waitFor(() => expect(h.state.viewpointRotation).toBe(0));
    expect(h.state).toMatchObject({ scrollX, scrollY });
  });

  it("does not turn the view under a pointer that draws", async () => {
    await setup();
    act(() => h.app.setActiveTool({ type: "rectangle" }));
    mouse.downAt(300, 300);
    mouse.moveTo(400, 400);
    act(() => {
      h.app.api.executeCommand("action:rotateViewRight");
    });
    expect(h.app.rotate.getPendingRotation()).toBeNull();
    mouse.up();
  });

  it("navigates and turns when both start together", async () => {
    await setup();
    API.setAppState({ viewpointRotation: toRadians(90) });
    act(() => h.app.rotate.turnTo(0 as Radians));
    act(() =>
      h.app.api.setViewport({
        target: { x: 1000, y: 1000, width: 100, height: 100 },
        fit: "none",
        lock: { scroll: true },
        animation: { duration: 100 },
      }),
    );
    await waitFor(() => expect(h.app.viewport.isAnimating).toBe(false));
    await waitFor(() => expect(h.state.viewpointRotation).toBe(0));
    expect(h.state.scrollX).toBeCloseTo(WIDTH / 2 - 1050);
  });

  it("goes on to its step after a navigation and a pan", async () => {
    await setup();
    act(() => {
      h.app.api.executeCommand("action:rotateViewRight");
      h.app.api.setViewport({
        target: { x: 1000, y: 1000, width: 100, height: 100 },
        fit: "none",
        animation: { duration: 300 },
      });
    });
    fireEvent.wheel(canvas(), { deltaX: 0, deltaY: 40, shiftKey: true });
    await waitFor(() => expect(getDegrees()).toBeCloseTo(15));
  });

  it("is at the restored view for a press on the way", async () => {
    await setup();
    const view = {
      ...saveView(),
      viewpoint: { rotation: toRadians(90), flip: FLIPS[0] },
      animation: { duration: 400 },
    };
    act(() => h.app.setActiveTool({ type: "rectangle" }));
    act(() => h.app.api.setViewport(view));
    expect(getDegrees()).toBeLessThan(90);
    mouse.downAt(300, 300);
    expect(h.state.viewpointRotation).toBe(Math.PI / 2);
    expect(h.app.viewport.isAnimating).toBe(false);
    mouse.moveTo(350, 340);
    mouse.up();
    expect(h.elements[0].angle).toBeCloseTo((3 * Math.PI) / 2);
  });

  it("does not turn on under the fingers of a view that only navigates", async () => {
    await setup({ interaction: { enabled: { navigation: true } } });
    act(() =>
      h.app.api.setViewport({
        ...saveView(),
        viewpoint: { rotation: toRadians(90), flip: FLIPS[0] },
        animation: { duration: 400 },
      }),
    );
    const touch = new Pointer("touch");
    touch.downAt(500, 400);
    expect(h.app.rotate.getPendingRotation()).toBeNull();
    expect(h.state.viewpointRotation).toBe(Math.PI / 2);
    touch.up();
  });

  it.each([
    {
      by: "another navigation",
      interrupt: () =>
        h.app.api.setViewport({
          target: [0, 0, 100, 100],
          fit: "none",
          animation: false,
        }),
    },
    {
      by: "the wheel",
      interrupt: () => fireEvent.wheel(canvas(), { deltaY: 40 }),
    },
    { by: "a clear", interrupt: () => h.app.api.setViewport(null) },
  ])("gets to the saved angle when $by takes over", async ({ interrupt }) => {
    await setup();
    act(() =>
      h.app.api.setViewport({
        ...saveView(),
        viewpoint: { rotation: toRadians(90), flip: FLIPS[0] },
        animation: { duration: 150 },
      }),
    );
    act(() => {
      interrupt();
    });
    expect(getDegrees()).toBeLessThan(90);
    await waitFor(() => expect(h.state.viewpointRotation).toBe(Math.PI / 2));
  });

  it("restores into the free area, and with a lock", async () => {
    await setup();
    act(() =>
      h.app.api.setViewport({
        target: { x: 0, y: 0, width: 500, height: 400 },
        fit: "contain",
        offsets: { left: 200 },
        lock: { scroll: true },
        viewpoint: { rotation: toRadians(90), flip: FLIPS[1] },
        animation: false,
      }),
    );
    expect(h.state.zoom.value).toBeCloseTo(2);
    const centre = sceneCoordsToViewportCoords(
      { sceneX: 250, sceneY: 200 },
      h.state,
    );
    expect(centre.x).toBeCloseTo(700);
    expect(centre.y).toBeCloseTo(400);
    expect(h.state.scrollConstraints).not.toBeNull();
  });
});

describe("MyOC regression: viewRotationEnabled={false}", () => {
  const FLIP = { horizontal: true, vertical: false };

  const drag = () => {
    mouse.downAt(600, 300);
    mouse.moveTo(700, 300);
    mouse.up();
  };

  const expectNoToolUI = () => {
    expect(
      document.querySelector("[data-testid='toolbar-hand']"),
    ).not.toBeNull();
    for (const id of ["toolbar-rotateView", "view-rotation-indicator"]) {
      expect(document.querySelector(`[data-testid='${id}']`)).toBeNull();
    }
    const commands = h.app.api.getCommandCatalog().map(({ id }) => id);
    expect(commands).toContain("tool:selection");
    expect(commands.filter((id) => /rotat/i.test(id))).toEqual([]);
  };

  it("has no tool, command, indicator, hint or help entry", async () => {
    await setup({
      viewRotationEnabled: false,
      keymap: { "tool:rotateView": ["Y"] },
    });
    expectNoToolUI();
    pickRotateTool();
    expect(h.state.activeTool.type).toBe("selection");
    Keyboard.keyPress("y");
    expect(h.state.activeTool.type).toBe("selection");
    expect(document.querySelector(".HintViewer")?.textContent).not.toMatch(
      /rotate the view/,
    );
    API.setAppState({ openDialog: { name: "help" } });
    const help = document.querySelector(".HelpDialog")!.textContent;
    expect(help).toContain("Hand");
    expect(help).not.toMatch(/rotate/i);
  });

  it("does not turn with an active tool from the outside", async () => {
    await setup({ viewRotationEnabled: false });
    API.setAppState({
      activeTool: {
        type: "rotateView",
        customType: null,
        lastActiveTool: null,
        locked: false,
        fromSelection: false,
      },
    });
    expect(h.state.activeTool.type).toBe("selection");
    drag();
    expect(h.state.viewpointRotation).toBe(0);
  });

  it.each([false, true])(
    "pans with Shift+Space (viewModeEnabled=%s)",
    async (viewModeEnabled) => {
      await setup({ viewRotationEnabled: false });
      API.setAppState({ viewModeEnabled });
      const { scrollX } = h.state;
      Keyboard.withModifierKeys({ shift: true }, () => {
        Keyboard.keyDown(KEYS.SHIFT);
        Keyboard.keyDown(KEYS.SPACE);
      });
      expect(canvas().style.cursor).toBe(CURSOR_TYPE.GRAB);
      drag();
      Keyboard.keyUp(KEYS.SPACE);
      expect(h.state.viewpointRotation).toBe(0);
      expect(h.state.scrollX).toBeCloseTo(scrollX + 100);
    },
  );

  it("only pans and zooms with two fingers", async () => {
    await setup({ viewRotationEnabled: false });
    const [a, b] = [new Pointer("touch", 1), new Pointer("touch", 2)];
    a.downAt(500, 400);
    b.downAt(700, 400);
    for (let step = 1; step <= 20; step++) {
      b.moveTo(700 - step * 5, 400 + step * 20);
      expect(h.state.viewpointRotation).toBe(0);
    }
    expect(h.state.zoom.value).toBeGreaterThan(1.5);
    a.up();
    b.up();
    expect(h.app.rotate.getPendingRotation()).toBeNull();
  });

  it("stays upright for the turn actions and updateScene", async () => {
    await setup({ viewRotationEnabled: false });
    act(() => {
      expect(h.app.api.executeCommand("action:rotateViewRight")).toBe(false);
      h.app.rotate.turnToNextStep(1);
    });
    expect(h.app.rotate.getPendingRotation()).toBeNull();
    act(() =>
      h.app.api.updateScene({
        appState: { viewpointRotation: toRadians(30), viewpointFlip: FLIP },
      }),
    );
    expect(h.state.viewpointRotation).toBe(0);
    expect(h.state.viewpointFlip).toEqual(FLIP);
  });

  it.each([false, { duration: 50 }])(
    "restores place, zoom and flip of a turned view (animation: %j)",
    async (animation) => {
      await setup({ viewRotationEnabled: false });
      if (animation) {
        API.setAppState({ viewpointFlip: FLIP });
      }
      const angles: number[] = [];
      const unsubscribe = h.app.onStateChange("viewpointRotation", (angle) =>
        angles.push(angle),
      );
      act(() =>
        h.app.api.setViewport({
          target: { x: 100, y: 50, width: 600, height: 400 },
          fit: "contain",
          viewpoint: { rotation: toRadians(30), flip: FLIP },
          animation,
        }),
      );
      await waitFor(() => expect(h.state.zoom.value).toBeCloseTo(2));
      await waitFor(() => expect(h.app.viewport.isAnimating).toBe(false));
      expect(h.state.scrollX).toBeCloseTo(-100);
      expect(h.state.scrollY).toBeCloseTo(-50);
      expect(h.state.viewpointFlip).toEqual(FLIP);
      expect(h.state.viewpointRotation).toBe(0);
      expect(angles).toEqual([]);
      unsubscribe();
    },
  );

  it("fits the initial viewport for an upright view", async () => {
    await setup({
      viewRotationEnabled: false,
      initialData: { appState: { viewpointRotation: toRadians(30) } },
      initialState: {
        viewport: { target: [0, 0, 600, 400], fit: "contain" },
      },
    });
    await waitFor(() => expect(h.state.isLoading).toBe(false));
    expect(h.state.viewpointRotation).toBe(0);
    expect(h.state.zoom.value).toBeCloseTo(2);
  });

  it("scrolls to the content as from a saved angle of 0", async () => {
    // it fits on the screen, but not when it is turned
    const elements = [0, 1000].map((x) =>
      API.createElement({
        type: "rectangle",
        x,
        y: 0,
        width: 100,
        height: 700,
      }),
    );
    const getInitialScroll = async (degrees: number) => {
      await setup({
        viewRotationEnabled: false,
        initialData: {
          elements,
          appState: { viewpointRotation: toRadians(degrees) },
          scrollToContent: true,
        },
      });
      await waitFor(() => expect(h.state.isLoading).toBe(false));
      const { scrollX, scrollY } = h.state;
      GlobalTestState.renderResult.unmount();
      return { scrollX, scrollY };
    };
    const upright = await getInitialScroll(0);
    expect(upright.scrollX).toBeCloseTo(WIDTH / 2 - 550);
    expect(await getInitialScroll(30)).toEqual(upright);
  });

  it("becomes upright, and gives back the tool, on a change without a remount", async () => {
    await setup();
    const { app } = h;
    const rerender = (viewRotationEnabled: boolean) =>
      GlobalTestState.renderResult.rerender(
        <Excalidraw
          handleKeyboardGlobally
          viewRotationEnabled={viewRotationEnabled}
        />,
      );
    Keyboard.keyPress(KEYS.P);
    pickRotateTool();
    API.setAppState({ viewpointFlip: FLIP });
    const { scrollX, scrollY, zoom } = h.state;
    mouse.downAt(600, 300);
    mouse.moveTo(660, 300);
    expect(getDegrees()).toBeCloseTo(30);

    rerender(false);
    expect(h.app).toBe(app);
    expect(h.state).toMatchObject({ scrollX, scrollY, zoom });
    expect(h.state.viewpointRotation).toBe(0);
    expect(h.state.viewpointFlip).toEqual(FLIP);
    expect(h.state.activeTool.type).toBe("freedraw");
    expect(h.app.rotate.isActive()).toBe(false);
    mouse.moveTo(700, 300);
    mouse.up();
    expect(h.state.viewpointRotation).toBe(0);
    expect(h.elements).toEqual([]);
    expectNoToolUI();

    expect(canvas().style.cursor).toBe(CURSOR_TYPE.CROSSHAIR);

    rerender(true);
    expect(
      document.querySelector("[data-testid='toolbar-rotateView']"),
    ).not.toBeNull();
    pickRotateTool();
    drag();
    expect(getDegrees()).toBeCloseTo(50);
  });

  it("does not go back to the tool from the hand", async () => {
    await setup();
    pickRotateTool();
    act(() => h.app.setActiveTool({ type: "hand" }));
    GlobalTestState.renderResult.rerender(
      <Excalidraw handleKeyboardGlobally viewRotationEnabled={false} />,
    );
    act(() => h.app.setActiveTool({ type: "hand" }, { toggle: true }));
    expect(h.state.activeTool.type).toBe("selection");
    expect(canvas().style.cursor).toBe("");
  });
});

describe("MyOC regression: viewRotationOptions", () => {
  const getIndicator = () =>
    document.querySelector<HTMLElement>(
      "[data-testid='view-rotation-indicator']",
    );

  it("change the drag, the lock, the hint and the turn actions", async () => {
    await setup({ viewRotationOptions: { dragSpeed: 1, lockStep: 45 } });
    pickRotateTool();
    expect(document.querySelector(".HintViewer")!.textContent).toBe(
      "Drag to rotate the view. Hold Ctrl to snap to every 45°",
    );
    mouse.downAt(600, 300);
    mouse.moveTo(630, 300);
    expect(getDegrees()).toBeCloseTo(30);
    Keyboard.withModifierKeys({ ctrl: true }, () => mouse.moveTo(631, 300));
    expect(getDegrees()).toBeCloseTo(45);
    mouse.up();
    act(() => {
      h.app.api.executeCommand("action:rotateViewRight");
    });
    await waitFor(() => expect(getDegrees()).toBeCloseTo(90));
  });

  it("change the twist, and switch the snap off", async () => {
    await setup({ viewRotationOptions: { twistThreshold: 5, snapRange: 0 } });
    const [a, b] = [new Pointer("touch", 1), new Pointer("touch", 2)];
    a.downAt(500, 400);
    b.downAt(700, 400);
    // 4.6 degrees: less than the default threshold
    for (const y of [404, 408, 412, 416]) {
      b.moveTo(700, y);
    }
    const degrees = getDegrees();
    expect(degrees).toBeGreaterThan(0.5);
    expect(degrees).toBeLessThan(5);
    a.up();
    b.up();
    expect(h.app.rotate.getPendingRotation()).toBeNull();
    expect(getDegrees()).toBe(degrees);
  });

  it("change the arrow, without a remount", async () => {
    await setup();
    const { app } = h;
    expect(getIndicator()!.style.transitionDuration).toBe("500ms");
    const rerender = (
      viewRotationOptions: React.ComponentProps<
        typeof Excalidraw
      >["viewRotationOptions"],
    ) =>
      GlobalTestState.renderResult.rerender(
        <Excalidraw
          handleKeyboardGlobally
          viewRotationOptions={viewRotationOptions}
        />,
      );
    rerender({ indicatorFadeDuration: 1500 });
    expect(getIndicator()!.style.transitionDuration).toBe("1500ms");
    rerender({ showIndicator: false });
    expect(getIndicator()).toBeNull();
    pickRotateTool();
    mouse.downAt(600, 300);
    mouse.moveTo(660, 300);
    expect(getDegrees()).toBeCloseTo(30);
    mouse.up();
    expect(h.app).toBe(app);
  });
});
