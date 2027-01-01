import React from "react";
import { vi } from "vitest";

import { sceneCoordsToViewportCoords } from "@excalidraw/common";
import { getSpoilerOverlayLayout } from "@excalidraw/element/spoilerOverlay";

import type { ExcalidrawImageElement, FileId } from "@excalidraw/element/types";

import { Excalidraw } from "../index";
import { getImageStatusOverlayPosition } from "../renderer/interactiveScene";

import { API } from "./helpers/api";
import { Keyboard, Pointer } from "./helpers/ui";
import {
  act,
  fireEvent,
  GlobalTestState,
  mockBoundingClientRect,
  render,
  restoreOriginalGetBoundingClientRect,
  unmountComponent,
} from "./test-utils";

import type { ExcalidrawProps } from "../types";

const { h } = window;

const device = vi.hoisted(() => ({ isIOS: true }));

vi.mock("@excalidraw/common", async (importOriginal) => {
  const module = await importOriginal<typeof import("@excalidraw/common")>();
  const { mockThrottleRAF } = await import("./helpers/mocks");
  return {
    ...module,
    get isIOS() {
      return device.isIOS;
    },
    throttleRAF: mockThrottleRAF,
  };
});

const FILE = "file" as FileId;

type Point = { x: number; y: number };

const finger = new Pointer("touch", 1);
const secondFinger = new Pointer("touch", 2);
const pencil = new Pointer("pen", 3);
const mouse = new Pointer("mouse", 4);

const canvas = () => GlobalTestState.interactiveCanvas;

/** the touches on the screen. Returns false when the page prevented the
    default action: the browser then sends no click. */
const touchStart = (...points: Point[]) =>
  fireEvent.touchStart(canvas(), {
    touches: points.map(({ x, y }) => ({ clientX: x, clientY: y })),
  });

const touchEnd = (...points: Point[]) =>
  fireEvent.touchEnd(canvas(), {
    touches: points.map(({ x, y }) => ({ clientX: x, clientY: y })),
  });

const click = ({ x, y }: Point) =>
  fireEvent.click(canvas(), { button: 0, clientX: x, clientY: y });

/** the events of a browser for a tap */
const tap = (pointer: Pointer, point: Point) => {
  pointer.downAt(point.x, point.y);
  const sendsClick = touchStart(point);
  pointer.upAt(point.x, point.y);
  touchEnd();
  if (sendsClick) {
    click(point);
  }
};

const setup = async (props: Partial<ExcalidrawProps> = {}) => {
  await render(<Excalidraw handleKeyboardGlobally={true} {...props} />);
  // the App module keeps the last tap: the first tap of a test must not become
  // the second tap of a double tap
  (h.app.constructor as any).resetTapTwice();
  API.setElements([
    API.createElement({
      type: "image",
      id: "image",
      fileId: FILE,
      x: 100,
      y: 100,
      width: 400,
      height: 300,
      status: "saved",
    }),
  ]);
};

const toClient = (x: number, y: number): Point =>
  sceneCoordsToViewportCoords({ sceneX: x, sceneY: y }, h.state);

const isShown = () => h.app.api.getSpoileredFiles().get(FILE) === "shown";

const BUTTONS = {
  "Show spoiler": () => {
    act(() => h.app.api.markFileSpoilered(FILE, true));
    const image = h.app.scene.getElement("image") as ExcalidrawImageElement;
    const { button } = getSpoilerOverlayLayout(
      image,
      h.state.zoom.value,
      "Show spoiler",
    );
    return {
      point: toClient(
        image.x + button!.x + button!.width / 2,
        image.y + button!.y + button!.height / 2,
      ),
      runs: () => (isShown() ? 1 : 0),
    };
  },
  "download error": () => {
    const onClick = vi.fn();
    act(() => h.app.api.setDownloadError(FILE, { onClick }));
    return {
      point: toClient(300, 250),
      runs: () => onClick.mock.calls.length,
    };
  },
  upload: () => {
    const onClick = vi.fn();
    act(() => h.app.api.setUploadProgress(FILE, "error", { onClick }));
    const overlay = getImageStatusOverlayPosition(
      h.app.scene.getNonDeletedElements()[0],
      h.app.scene.getNonDeletedElementsMap(),
      h.state,
      "top-right",
    )!;
    return {
      point: toClient(overlay.centerX, overlay.centerY),
      runs: () => onClick.mock.calls.length,
    };
  },
};

describe("MyOC regression: buttons on an image with a finger or a pencil on iOS", () => {
  beforeAll(() => {
    mockBoundingClientRect({ width: 1200, height: 900 });
  });

  afterAll(() => {
    restoreOriginalGetBoundingClientRect();
  });

  beforeEach(() => {
    device.isIOS = true;
  });

  afterEach(() => {
    unmountComponent();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe.each(Object.entries(BUTTONS))("%s", (_, addButton) => {
    it.each([
      ["a finger", finger, {}],
      ["a pencil", pencil, {}],
      ["a finger in view mode", finger, { viewModeEnabled: true }],
      ["a pencil in view mode", pencil, { viewModeEnabled: true }],
    ])("runs once on a tap with %s", async (_, pointer, props) => {
      await setup(props);
      const { point, runs } = addButton();
      tap(pointer, point);
      expect(runs()).toBe(1);
    });

    it("runs once when a click follows the tap all the same", async () => {
      await setup();
      const { point, runs } = addButton();
      tap(finger, point);
      click(point);
      expect(runs()).toBe(1);
    });

    it("does nothing on a tap with the eraser, which erases the image", async () => {
      await setup();
      const { point, runs } = addButton();
      act(() => h.app.setActiveTool({ type: "eraser" }));
      tap(finger, point);
      expect(h.app.scene.getNonDeletedElements()).toHaveLength(0);
      expect(runs()).toBe(0);
    });

    it.each(["rectangle", "frame", "hand"] as const)(
      "runs once on a tap with the %s tool",
      async (type) => {
        await setup();
        const { point, runs } = addButton();
        act(() => h.app.setActiveTool({ type }));
        tap(finger, point);
        expect(runs()).toBe(1);
      },
    );

    // the dot of the pen can cover the button
    it("does the same as a click of a mouse with the pen tool", async () => {
      const counts: number[] = [];
      for (const isTap of [true, false]) {
        await setup();
        const { point, runs } = addButton();
        act(() => h.app.setActiveTool({ type: "freedraw" }));
        if (isTap) {
          tap(pencil, point);
        } else {
          mouse.clickAt(point.x, point.y);
          click(point);
        }
        counts.push(runs());
        unmountComponent();
      }
      expect(counts[0]).toBe(counts[1]);
    });

    it("runs once on a click with a mouse, not on its pointer up", async () => {
      await setup();
      const { point, runs } = addButton();
      mouse.clickAt(point.x, point.y);
      expect(runs()).toBe(0);
      click(point);
      expect(runs()).toBe(1);
    });

    it("runs on a click with a mouse after a tap", async () => {
      await setup();
      const { point, runs } = addButton();
      tap(finger, { x: 900, y: 700 });
      mouse.clickAt(point.x, point.y);
      click(point);
      expect(runs()).toBe(1);
    });

    it("runs once on a tap on another device, on its click", async () => {
      device.isIOS = false;
      await setup();
      const { point, runs } = addButton();
      finger.clickAt(point.x, point.y);
      touchEnd();
      expect(runs()).toBe(0);
      click(point);
      expect(runs()).toBe(1);
    });

    it("ends the gesture of the tap", async () => {
      await setup();
      const { point } = addButton();
      const onPointerUp = vi.fn();
      window.addEventListener("pointerup", onPointerUp);
      tap(finger, point);
      window.removeEventListener("pointerup", onPointerUp);
      expect(onPointerUp).toHaveBeenCalledTimes(1);
      expect(h.state.cursorButton).toBe("up");
    });

    it.each([
      ["edit mode", {}],
      ["view mode", { viewModeEnabled: true }],
    ])("does not run after a drag (%s)", async (_, props) => {
      await setup(props);
      const { point, runs } = addButton();
      // a drag that ends on the button
      finger.downAt(point.x - 60, point.y);
      touchStart({ x: point.x - 60, y: point.y });
      finger.moveTo(point.x - 20, point.y);
      finger.moveTo(point.x, point.y);
      finger.upAt(point.x, point.y);
      touchEnd();
      expect(runs()).toBe(0);
    });

    it("runs after a finger whose end was lost", async () => {
      await setup();
      const { point, runs } = addButton();
      const init = { pointerType: "touch", button: 0, isPrimary: true };
      const at = ({ x, y }: Point) => ({ clientX: x, clientY: y });
      fireEvent.pointerDown(canvas(), {
        ...init,
        pointerId: 20,
        ...at({ x: 900, y: 700 }),
      });
      fireEvent.pointerDown(canvas(), { ...init, pointerId: 21, ...at(point) });
      touchStart(point);
      fireEvent.pointerUp(canvas(), { ...init, pointerId: 21, ...at(point) });
      touchEnd();
      expect(runs()).toBe(1);
    });

    it("does not run after a pan that comes back to its start", async () => {
      await setup({ viewModeEnabled: true });
      const { point, runs } = addButton();
      finger.downAt(point.x, point.y);
      touchStart(point);
      finger.moveTo(point.x + 50, point.y);
      finger.moveTo(point.x, point.y);
      finger.upAt(point.x, point.y);
      touchEnd();
      expect(runs()).toBe(0);
    });

    it("does not run when the press starts next to the button", async () => {
      await setup();
      const { point, runs } = addButton();
      const image = h.elements[0];
      finger.downAt(image.x + 5, image.y + 5);
      finger.upAt(point.x, point.y);
      touchEnd();
      expect(runs()).toBe(0);
    });

    it.each([
      ["first", "first"],
      ["first", "second"],
      ["second", "first"],
      ["second", "second"],
    ])(
      "does not run after a pinch with the %s finger on the button, when the %s finger lifts first",
      async (onButton, liftsFirst) => {
        await setup();
        const { point, runs } = addButton();
        const other = { x: point.x + 200, y: point.y + 200 };
        const [first, second] =
          onButton === "first" ? [point, other] : [other, point];
        finger.downAt(first.x, first.y);
        touchStart(first);
        secondFinger.downAt(second.x, second.y);
        touchStart(first, second);
        if (liftsFirst === "first") {
          finger.upAt(first.x, first.y);
          touchEnd(second);
          secondFinger.upAt(second.x, second.y);
        } else {
          secondFinger.upAt(second.x, second.y);
          touchEnd(first);
          finger.upAt(first.x, first.y);
        }
        touchEnd();
        expect(runs()).toBe(0);
      },
    );

    it("does not run after a pinch whose first finger is on a frame name", async () => {
      await setup();
      const { point, runs } = addButton();
      const frame = API.createElement({
        type: "frame",
        id: "frame",
        x: 700,
        y: 300,
        width: 200,
        height: 200,
      });
      API.setElements([...h.elements, frame]);
      const frameName = document.querySelector(".frame-name")!;
      expect(frameName).not.toBe(null);
      const onFrameName = { clientX: 710, clientY: 290, pointerId: 1 };
      fireEvent.pointerDown(frameName, {
        ...onFrameName,
        pointerType: "touch",
      });
      secondFinger.downAt(point.x, point.y);
      fireEvent.pointerUp(frameName, { ...onFrameName, pointerType: "touch" });
      secondFinger.upAt(point.x, point.y);
      touchEnd();
      expect(runs()).toBe(0);
    });

    it("does not run after a long press that opened the context menu", async () => {
      await setup();
      const { point, runs } = addButton();
      vi.useFakeTimers();
      finger.downAt(point.x, point.y);
      touchStart(point);
      act(() => {
        vi.advanceTimersByTime(600);
      });
      expect(h.state.contextMenu).not.toBe(null);
      finger.upAt(point.x, point.y);
      touchEnd();
      expect(runs()).toBe(0);
    });

    it("does not run after a press that zoomed to the image with a held F", async () => {
      await setup();
      const { point, runs } = addButton();
      Keyboard.keyDown("f");
      finger.downAt(point.x, point.y);
      Keyboard.keyUp("f");
      finger.upAt(point.x, point.y);
      touchEnd();
      expect(runs()).toBe(0);
    });
  });

  it("does not run an error button that appears under a finger that is down", async () => {
    await setup();
    finger.downAt(300, 250);
    const { runs } = BUTTONS["download error"]();
    finger.upAt(300, 250);
    touchEnd();
    expect(runs()).toBe(0);
  });

  it("a click that follows a tap runs no button that the tap made appear", async () => {
    await setup();
    const onClick = vi.fn();
    act(() =>
      h.app.api.setDownloadError(FILE, {
        onClick: () => h.app.api.setDownloadError(FILE, { onClick }),
      }),
    );
    tap(finger, { x: 300, y: 250 });
    click({ x: 300, y: 250 });
    expect(onClick).not.toHaveBeenCalled();
  });

  it.each([
    ["edit mode", {}],
    ["view mode", { viewModeEnabled: true }],
  ])(
    "a double tap on Show spoiler does not zoom or crop the shown image (%s)",
    async (_, props) => {
      await setup(props);
      const { point } = BUTTONS["Show spoiler"]();
      const executeAction = vi.spyOn(h.app.actionManager, "executeAction");
      const { zoom, scrollX, scrollY } = h.state;
      tap(finger, point);
      tap(finger, point);
      expect(isShown()).toBe(true);
      expect(executeAction).not.toHaveBeenCalled();
      expect(h.state).toMatchObject({ zoom, scrollX, scrollY });
      expect(h.state.croppingElementId).toBe(null);
      expect(h.state.editingTextElement).toBe(null);
    },
  );
});
