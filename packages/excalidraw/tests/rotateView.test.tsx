import React from "react";

import { CURSOR_TYPE, KEYS } from "@excalidraw/common";

import type { Radians } from "@excalidraw/math";

import { actionFlipViewpointHorizontal } from "../actions/actionFlipViewpoint";
import {
  ROTATE_VIEW_CURSOR,
  ROTATE_VIEW_DRAG_CURSOR,
} from "../components/App.cursor";
import { Excalidraw } from "../index";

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
    fireEvent.blur(window);
    drag(700);
    expect(getDegrees()).toBe(0);
  });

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
