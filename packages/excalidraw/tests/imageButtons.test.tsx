import { MIME_TYPES } from "@excalidraw/common";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { vi } from "vitest";

import type { FileId } from "@excalidraw/element/types";

import { Excalidraw } from "../index";

import { API } from "./helpers/api";
import {
  act,
  GlobalTestState,
  mockBoundingClientRect,
  render,
  restoreOriginalGetBoundingClientRect,
} from "./test-utils";

const { h } = window;

const PHOTO = "photo" as FileId;

const setup = async (hostBottomInset?: number) => {
  await render(
    <Excalidraw
      handleKeyboardGlobally={true}
      hostBottomInset={hostBottomInset}
    />,
  );
  API.setElements([
    API.createElement({
      type: "image",
      id: "photo-el",
      fileId: PHOTO,
      x: 200,
      y: 300,
      width: 300,
      height: 200,
      status: "saved",
    } as any),
  ]);
};

const offer = (onClick = vi.fn()) => {
  act(() =>
    h.app.api.setDownloadOffer(PHOTO, {
      label: "6.2 MB",
      name: "Download photo.jpg, 6.2 MB",
      onClick,
    }),
  );
  return onClick;
};

const button = () =>
  screen.queryByRole("button", { name: "Download photo.jpg, 6.2 MB" });

describe("the download button of an image", () => {
  beforeAll(() => {
    mockBoundingClientRect({ width: 1200, height: 900 });
  });
  afterAll(() => {
    restoreOriginalGetBoundingClientRect();
  });

  it("shows the label, and gives the file id to the host", async () => {
    await setup();
    expect(button()).toBe(null);
    const onClick = offer();
    expect(button()!.textContent).toBe("6.2 MB");
    fireEvent.click(button()!);
    expect(onClick.mock.calls).toEqual([[PHOTO]]);
  });

  it("does not select or draw when it is pressed", async () => {
    await setup();
    offer();
    fireEvent.pointerDown(button()!);
    fireEvent.pointerUp(button()!);
    fireEvent.click(button()!);
    expect(h.state.selectedElementIds).toEqual({});
    expect(h.elements.length).toBe(1);
  });

  describe("a press on it", () => {
    const finger = { pointerType: "touch", button: 0 };
    const at = (x: number, y: number) => ({ clientX: x, clientY: y });
    const canvas = () => GlobalTestState.interactiveCanvas;
    // the browser sends all that follows the press to the canvas
    const down = (init: object) => fireEvent.pointerDown(button()!, init);
    const move = (init: object) => fireEvent.pointerMove(canvas(), init);
    const up = (init: object) => fireEvent.pointerUp(canvas(), init);

    const pressed = async () => {
      await setup();
      const onClick = offer();
      const { x, y } = h.elements[0];
      return {
        onClick,
        isStill: () => h.elements[0].x === x && h.elements[0].y === y,
      };
    };

    it.each([
      ["mouse", "canvas"],
      ["touch", "canvas"],
      ["pen", "button"],
      ["mouse", "button"],
    ])("runs it once (%s, the click goes to the %s)", async (type, target) => {
      const { onClick } = await pressed();
      const init = { pointerId: 1, pointerType: type, button: 0 };
      for (const count of [1, 2]) {
        down({ ...init, ...at(480, 480) });
        up({ ...init, ...at(482, 480) });
        // the browsers differ in where it goes
        fireEvent.click(target === "canvas" ? canvas() : button()!, {
          detail: count,
          ...at(482, 480),
        });
        expect(onClick).toHaveBeenCalledTimes(count);
      }
      const { zoom } = h.state;
      fireEvent.doubleClick(canvas(), at(482, 480));
      expect(h.state.zoom).toEqual(zoom);
      expect(h.state.selectedElementIds).toEqual({});
    });

    // A browser can leave the pointer of a finger on the button, or send only
    // some of the events.
    describe("whose events do not all reach the canvas", () => {
      const init = { ...finger, pointerId: 1, isPrimary: true };
      const tapAt = at(480, 480);
      const click = (target: Element) =>
        fireEvent.click(target, { detail: 1, ...tapAt });

      it("runs it once when the pointer up comes to the button", async () => {
        const { onClick } = await pressed();
        for (const count of [1, 2]) {
          down({ ...init, ...tapAt });
          fireEvent.pointerUp(button()!, { ...init, ...tapAt });
          expect(onClick).toHaveBeenCalledTimes(count);
          click(button()!);
          expect(onClick).toHaveBeenCalledTimes(count);
        }
      });

      it.each(["button", "canvas"])(
        "runs it once when only a click comes, to the %s",
        async (target) => {
          const { onClick } = await pressed();
          for (const count of [1, 2]) {
            down({ ...init, ...tapAt });
            click(target === "button" ? button()! : canvas());
            expect(onClick).toHaveBeenCalledTimes(count);
          }
          // and no long press is left
          await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
          expect(h.state.contextMenu).toBe(null);
          expect(h.state.selectedElementIds).toEqual({});
        },
      );

      it("runs it once when a click follows a cancel", async () => {
        const { onClick } = await pressed();
        down({ ...init, ...tapAt });
        fireEvent.pointerCancel(button()!, { ...init, ...tapAt });
        expect(onClick).not.toHaveBeenCalled();
        click(button()!);
        click(button()!);
        // the second click has no press, as that of a screen reader
        expect(onClick).toHaveBeenCalledTimes(2);
      });

      it("runs it after a finger whose end was lost", async () => {
        const { onClick } = await pressed();
        fireEvent.pointerDown(canvas(), {
          ...finger,
          pointerId: 7,
          isPrimary: true,
          ...at(900, 200),
        });
        down({ ...init, ...tapAt });
        up({ ...init, ...tapAt });
        expect(onClick).toHaveBeenCalledTimes(1);
        expect(h.state.zoom.value).toBe(1);
      });

      it.each([
        ["capture", ["gotpointercapture", "lostpointercapture", "up", "click"]],
        ["cancel, then a click", ["cancel", "click"]],
        ["cancel, then the canvas", ["cancel", "canvas up", "click"]],
        ["cancel, then the touch end", ["cancel", "touchend"]],
        ["only the touch end", ["touchend"]],
        ["touch end and click", ["touchend", "click"]],
        ["all of them", ["up", "touchend", "click"]],
      ])("runs it once for a finger: %s", async (_, events) => {
        const { onClick } = await pressed();
        const end = { ...init, ...at(484, 478) };
        for (const count of [1, 2]) {
          down({ ...init, ...tapAt });
          fireEvent.touchStart(button()!, { touches: [tapAt] });
          for (const name of events) {
            const target = name === "canvas up" ? canvas() : button()!;
            if (name === "up" || name === "canvas up") {
              fireEvent.pointerUp(target, end);
            } else if (name === "cancel") {
              fireEvent.pointerCancel(target, end);
            } else if (name === "touchend") {
              fireEvent.touchEnd(target, {
                touches: [],
                changedTouches: [at(484, 478)],
              });
            } else if (name === "click") {
              fireEvent.click(target, { detail: 1, ...at(484, 478) });
            } else {
              fireEvent(target, new Event(name, { bubbles: true }));
            }
          }
          expect(onClick).toHaveBeenCalledTimes(count);
        }
      });

      it.each([
        [5, 0, 1],
        [12, 0, 1],
        [20, 0, 0],
        [5, 450, 1],
      ])(
        "a finger that moves %s px and rests %s ms runs it %s times",
        async (distance, rest, count) => {
          const { onClick } = await pressed();
          down({ ...init, ...tapAt });
          const moved = { ...init, ...at(480 - distance, 480) };
          fireEvent.pointerMove(button()!, moved);
          await act(() => new Promise((resolve) => setTimeout(resolve, rest)));
          fireEvent.pointerUp(button()!, moved);
          fireEvent.click(button()!, {
            detail: 1,
            ...at(480 - distance, 480),
          });
          expect(onClick).toHaveBeenCalledTimes(count);
          expect(h.state.contextMenu).toBe(null);
        },
      );

      it("ends the pan that began with it", async () => {
        const { onClick } = await pressed();
        act(() => h.app.setState({ viewModeEnabled: true }));
        down({ ...init, ...tapAt });
        click(button()!);
        expect(onClick).toHaveBeenCalledTimes(1);
        const { scrollX } = h.state;
        fireEvent.pointerMove(window, { pointerId: 9, ...at(300, 300) });
        expect(h.state.scrollX).toBe(scrollX);
      });

      it.each(["before", "after"])(
        "runs it for a pencil, with a palm that lands %s it",
        async (order) => {
          const { onClick } = await pressed();
          const pencil = { pointerType: "pen", button: 0, isPrimary: true };
          const palm = () =>
            fireEvent.pointerDown(canvas(), {
              ...finger,
              pointerId: 5,
              isPrimary: true,
              ...at(700, 700),
            });
          if (order === "before") {
            palm();
          }
          down({ ...pencil, pointerId: 6, ...tapAt });
          if (order === "after") {
            palm();
          }
          up({ ...pencil, pointerId: 6, ...tapAt });
          expect(onClick).toHaveBeenCalledTimes(1);
          up({ ...finger, pointerId: 5, ...at(700, 700) });
        },
      );

      it("does not run it in a drag or a pinch", async () => {
        const { onClick, isStill } = await pressed();
        down({ ...init, ...tapAt });
        fireEvent.pointerMove(button()!, { ...init, ...at(400, 480) });
        // it comes back to the start
        fireEvent.pointerUp(button()!, { ...init, ...tapAt });
        click(button()!);
        expect(onClick).not.toHaveBeenCalled();

        down({ ...init, ...tapAt });
        const second = { ...finger, pointerId: 2, isPrimary: false };
        fireEvent.pointerDown(canvas(), { ...second, ...at(380, 480) });
        fireEvent.pointerMove(button()!, { ...init, ...at(580, 480) });
        expect(h.state.zoom.value).toBeCloseTo(2, 1);
        fireEvent.pointerUp(button() ?? canvas(), { ...init, ...at(580, 480) });
        up({ ...second, ...at(380, 480) });
        expect(onClick).not.toHaveBeenCalled();
        expect(isStill()).toBe(true);
      });
    });

    it("gives the focus back to the editor", async () => {
      await pressed();
      button()!.focus();
      // Enter
      fireEvent.click(button()!, { detail: 0 });
      expect(document.activeElement).toBe(
        document.querySelector(".excalidraw"),
      );
    });

    it("does not move or select the image when it is a drag", async () => {
      const { onClick, isStill } = await pressed();
      down({ pointerId: 1, button: 0, ...at(480, 480) });
      move({ pointerId: 1, ...at(400, 400) });
      up({ pointerId: 1, ...at(400, 400) });
      expect(onClick).not.toHaveBeenCalled();
      expect(isStill()).toBe(true);
      expect(h.state.selectedElementIds).toEqual({});
    });

    it("opens the menu on a long press, and not in a slow drag", async () => {
      const { onClick } = await pressed();
      const init = { ...finger, pointerId: 1 };
      const wait = () =>
        act(() => new Promise((resolve) => setTimeout(resolve, 600)));
      down({ ...init, ...at(480, 480) });
      move({ ...init, ...at(440, 480) });
      await wait();
      expect(h.state.contextMenu).toBe(null);
      up({ ...init, ...at(440, 480) });

      down({ ...init, ...at(480, 480) });
      await wait();
      expect(h.state.contextMenu).not.toBe(null);
      up({ ...init, ...at(480, 480) });
      expect(onClick).not.toHaveBeenCalled();
    });

    it("runs it for the press and click of a script", async () => {
      const { onClick } = await pressed();
      const capture = vi
        .spyOn(canvas(), "setPointerCapture")
        .mockImplementation(() => {
          throw new Error("NotFoundError");
        });
      down({ pointerId: 1, button: 0, ...at(480, 480) });
      up({ pointerId: 1, button: 0, ...at(480, 480) });
      expect(onClick).toHaveBeenCalledTimes(1);
      capture.mockRestore();
      // the click went to the canvas: the next one has no press
      fireEvent.click(canvas(), { detail: 1, ...at(480, 480) });
      fireEvent.click(button()!, { detail: 1, ...at(480, 480) });
      expect(onClick).toHaveBeenCalledTimes(2);
    });

    it("can start a pinch", async () => {
      const { onClick, isStill } = await pressed();
      down({ ...finger, pointerId: 1, ...at(480, 480) });
      fireEvent.pointerDown(canvas(), {
        ...finger,
        pointerId: 2,
        ...at(380, 480),
      });
      move({ ...finger, pointerId: 2, ...at(280, 480) });
      expect(h.state.zoom.value).toBeCloseTo(2, 1);
      up({ ...finger, pointerId: 2, ...at(280, 480) });
      up({ ...finger, pointerId: 1, ...at(480, 480) });
      expect(onClick).not.toHaveBeenCalled();
      expect(isStill()).toBe(true);
    });

    it("can start a pan with the middle button, and in view mode", async () => {
      const { onClick } = await pressed();
      down({ pointerId: 1, button: 1, ...at(480, 480) });
      fireEvent.pointerMove(window, { pointerId: 1, ...at(400, 480) });
      fireEvent.pointerUp(window, { pointerId: 1, ...at(400, 480) });
      expect(h.state.scrollX).toBe(-80);

      act(() => h.app.setState({ viewModeEnabled: true, scrollX: 0 }));
      down({ pointerId: 1, button: 0, ...at(480, 480) });
      fireEvent.pointerMove(canvas(), { pointerId: 1, ...at(400, 480) });
      fireEvent.pointerUp(canvas(), { pointerId: 1, ...at(400, 480) });
      expect(h.state.scrollX).toBe(-80);
      expect(onClick).not.toHaveBeenCalled();

      down({ pointerId: 1, button: 0, ...at(400, 480) });
      fireEvent.pointerUp(canvas(), { pointerId: 1, ...at(400, 480) });
      expect(onClick).toHaveBeenCalledTimes(1);
    });

    it("draws nothing with a tool", async () => {
      const { onClick } = await pressed();
      act(() => h.app.setActiveTool({ type: "freedraw" }));
      down({ pointerId: 1, button: 0, ...at(480, 480) });
      up({ pointerId: 1, ...at(480, 480) });
      expect(onClick).toHaveBeenCalledTimes(1);
      expect(h.elements).toHaveLength(1);
    });
  });

  it("goes when another image covers all of its image", async () => {
    await setup();
    offer();
    const cover = (props: object) =>
      act(() =>
        h.app.updateScene({
          elements: [
            h.elements[0],
            API.createElement({
              type: "rectangle",
              id: "cover",
              x: 200,
              y: 300,
              width: 300,
              height: 200,
              backgroundColor: "#ff0000",
              fillStyle: "solid",
              ...props,
            }),
          ],
        }),
      );
    cover({});
    expect(button()).toBe(null);
    // a part of the image shows
    cover({ width: 250 });
    expect(button()).not.toBe(null);
    cover({ backgroundColor: "transparent" });
    expect(button()).not.toBe(null);

    const image = { type: "image", fileId: "front", status: "saved" };
    for (const [mimeType, isOpaque] of [
      [MIME_TYPES.png, false],
      [MIME_TYPES.jpg, true],
    ] as const) {
      h.app.files = {
        ...h.app.files,
        ["front" as FileId]: { mimeType } as any,
      };
      cover({ ...image, id: mimeType });
      expect(button() === null).toBe(isOpaque);
    }
  });

  it("hides while the image is cropped", async () => {
    await setup();
    offer();
    act(() => h.app.setState({ croppingElementId: "photo-el" }));
    expect(button()).toBe(null);
    act(() => h.app.setState({ croppingElementId: null }));
    expect(button()).not.toBe(null);
  });

  it("goes when the host takes the offer back, also after an upload badge", async () => {
    await setup();
    offer();
    act(() => {
      h.app.api.setUploadProgress(PHOTO, "pending");
      h.app.api.setUploadProgress(PHOTO, null);
    });
    expect(button()).not.toBe(null);
    act(() => h.app.api.setDownloadOffer(PHOTO, null));
    expect(button()).toBe(null);
  });

  it("hides during a download and after an error", async () => {
    await setup();
    offer();
    act(() => h.app.api.setDownloadProgress(PHOTO, 0.4));
    expect(button()).toBe(null);
    act(() => h.app.api.setDownloadProgress(PHOTO, null));
    expect(button()).not.toBe(null);
    act(() => h.app.api.setDownloadError(PHOTO, { text: "Failed" }));
    expect(button()).toBe(null);
    act(() => h.app.api.setDownloadError(PHOTO, null));
    expect(button()).not.toBe(null);
  });

  it("hides on a covered spoiler", async () => {
    await setup();
    offer();
    act(() => h.app.api.markFileSpoilered(PHOTO, true));
    expect(button()).toBe(null);
    act(() => h.app.api.setSpoileredFileVisibility(PHOTO, "shown"));
    expect(button()).not.toBe(null);
  });

  it("lets the wheel pan and zoom the canvas over it, also over its icon", async () => {
    await setup();
    offer();
    const { scrollY } = h.state;
    fireEvent.wheel(button()!, { deltaY: 40 });
    fireEvent.wheel(button()!.querySelector("svg")!, { deltaY: 40 });
    await waitFor(() => expect(h.state.scrollY).toBeLessThan(scrollY - 40));
    fireEvent.wheel(button()!, { deltaY: -40, ctrlKey: true });
    await waitFor(() => expect(h.state.zoom.value).toBeGreaterThan(1));
  });

  it("has the size for a finger on a phone before the first touch", async () => {
    await setup();
    offer();
    expect(button()!.style.height).toBe("30px");
    const { userAgent } = h.app.editorInterface;
    h.app.editorInterface = {
      ...h.app.editorInterface,
      userAgent: { ...userAgent, isMobileDevice: true },
    };
    act(() => h.app.setState({ scrollX: 1 }));
    expect(button()!.style.height).toBe("44px");
  });

  it("opens the menu of the image on a right click", async () => {
    await setup();
    offer();
    fireEvent.contextMenu(button()!, { button: 2, clientX: 480, clientY: 480 });
    expect(h.state.contextMenu).not.toBe(null);
    expect(h.state.selectedElementIds).toEqual({ "photo-el": true });
  });

  it("goes to the corner of the part that its frame shows", async () => {
    await setup();
    const [image] = h.elements;
    const frame = API.createElement({
      type: "frame",
      id: "frame",
      x: 100,
      y: 200,
      width: 300,
      height: 200,
    });
    API.setElements([{ ...image, frameId: "frame" } as any, frame]);
    offer();
    const { left, top } = button()!.parentElement!.style;
    const { offsetLeft, offsetTop, scrollX, scrollY } = h.state;
    expect(offsetLeft + offsetTop).toBe(0);
    expect(parseFloat(left)).toBe(400 + scrollX - 6);
    expect(parseFloat(top)).toBe(400 + scrollY - 6);
  });

  it("stays above the UI of the host at the bottom", async () => {
    // the view is 900 high, and the image ends at 500
    await setup(450);
    offer();
    expect(parseFloat(button()!.parentElement!.style.top)).toBe(900 - 450 - 6);
  });

  it("stacks with the Load Large GIF button in one group", async () => {
    await setup();
    act(() => {
      h.app.api.addFiles([
        {
          id: PHOTO,
          fileName: "a.gif",
          mimeType: MIME_TYPES.gif,
          dataURL: "data:image/gif;base64,AAAA" as any,
          created: Date.now(),
        },
      ]);
    });
    h.app.imageCache.set(PHOTO, {
      image: new Image(),
      mimeType: MIME_TYPES.gif,
      gifDecodeStatus: "deferred",
    });
    offer();
    const gif = screen.getByRole("button", { name: "Load Large GIF" });
    expect(gif.parentElement).toBe(button()!.parentElement);
    expect(gif.className).toBe(button()!.className);
  });
});
