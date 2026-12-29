import React from "react";
import { vi } from "vitest";

import { MIME_TYPES } from "@excalidraw/common";
import { elementWithCanvasCache } from "@excalidraw/element";

import type { FileId } from "@excalidraw/element/types";

import { Excalidraw } from "../index";
import {
  ImageWorkerLimit,
  imageWorkerLimit,
} from "../renderer/imageWorkerLimit";
import {
  getEmptySamples,
  PictureLoss,
  pictureLoss,
} from "../renderer/pictureLoss";

import { API } from "./helpers/api";
import { createLoadedImage, FakeImageWorker } from "./helpers/fakeImageWorker";
import { act, render, unmountComponent } from "./test-utils";

const { h } = window;

const device = vi.hoisted(() => ({ isIOS: true, isAndroid: false }));

vi.mock("@excalidraw/common", async (importOriginal) => {
  const module = await importOriginal<typeof import("@excalidraw/common")>();
  const { mockThrottleRAF } = await import("./helpers/mocks");
  return {
    ...module,
    isChrome: true,
    throttleRAF: mockThrottleRAF,
    get isIOS() {
      return device.isIOS;
    },
    get isAndroid() {
      return device.isAndroid;
    },
  };
});

it("finds the samples that are transparent everywhere", () => {
  // 3 samples of 4x4 px in one row
  const data = new Uint8ClampedArray(3 * 4 * 4 * 4);
  const setAlpha = (x: number, y: number) => {
    data[(y * 12 + x) * 4 + 3] = 1;
  };
  expect(getEmptySamples(data, 3)).toEqual([true, true, true]);
  setAlpha(3, 3);
  expect(getEmptySamples(data, 3)).toEqual([false, true, true]);
  setAlpha(8, 0);
  expect(getEmptySamples(data, 3)).toEqual([false, true, false]);
  // colors without alpha do not show
  data[(1 * 12 + 5) * 4] = 255;
  expect(getEmptySamples(data, 3)).toEqual([false, true, false]);
});

describe("MyOC regression: pictures that the browser has emptied", () => {
  /** canvases that the browser has emptied */
  let lost = new WeakSet<object>();
  /** each new canvas is empty too */
  let isMemoryFull = false;
  /** ids of images with no visible pixel */
  let transparent: string[] = [];
  let looks = 0;
  const onPicturesLost = vi.fn();

  const entryOf = (index: number) =>
    elementWithCanvasCache.get(h.elements[index]);
  const isEmpty = (canvas: HTMLCanvasElement) =>
    isMemoryFull ||
    lost.has(canvas) ||
    transparent.some(
      (id) =>
        elementWithCanvasCache.get(
          h.elements.find((element) => element.id === id)!,
        )?.canvas === canvas,
    );
  const getMarker = () =>
    (pictureLoss as unknown as { marker: HTMLCanvasElement }).marker;
  const loseAll = () => {
    lost.add(getMarker());
    h.elements.forEach((_, index) => lost.add(entryOf(index)!.canvas));
  };

  const { getContext } = HTMLCanvasElement.prototype;
  /** jsdom draws no pixels: a sample is solid unless its picture is empty */
  const mockPixels = () => {
    HTMLCanvasElement.prototype.getContext = function (
      this: HTMLCanvasElement,
      ...args: any[]
    ) {
      const context = (getContext as any).apply(this, args);
      if (this.height === 4 && context) {
        const drawn: { canvas: HTMLCanvasElement; x: number }[] = [];
        context.drawImage = (canvas: HTMLCanvasElement, x: number) =>
          drawn.push({ canvas, x });
        context.getImageData = (_x: 0, _y: 0, width: number) => {
          looks++;
          const data = new Uint8ClampedArray(width * 4 * 4);
          for (const { canvas, x } of drawn) {
            data[x * 4 + 3] = isEmpty(canvas) ? 0 : 255;
          }
          return { data };
        };
      }
      return context;
    } as typeof getContext;
  };

  const finishWorkers = () => {
    while (FakeImageWorker.busy.length) {
      FakeImageWorker.busy[0].finish();
    }
  };
  const wait = (ms: number) => {
    for (let step = 0; step < ms; step += 200) {
      finishWorkers();
      act(() => vi.advanceTimersByTime(200));
    }
  };
  /** until the pictures are sharp, and were looked at */
  const rest = () => wait(3000);
  let scrollX = 0;
  const pan = () => API.setAppState({ scrollX: ++scrollX });
  const setVisibility = (visibility: DocumentVisibilityState) => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue(visibility);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
  };

  const setup = async () => {
    FakeImageWorker.install();
    await render(<Excalidraw onPicturesLost={onPicturesLost} />);
    mockPixels();
    vi.useFakeTimers();
    // ends the timer of the real clock
    setVisibility("hidden");
    setVisibility("visible");
    API.setAppState({ width: 1000, height: 800, scrollX: 0, scrollY: 0 });
    for (const id of ["a", "b"]) {
      h.app.imageCache.set(id as FileId, {
        image: createLoadedImage(),
        mimeType: MIME_TYPES.png,
        blob: new Blob([id]),
      });
    }
    API.setElements(
      ["a", "b"].map((id, index) =>
        API.createElement({
          type: "image",
          id,
          fileId: id as FileId,
          status: "saved",
          x: index * 400,
          width: 300,
          height: 200,
        }),
      ),
    );
    rest();
    expect(entryOf(0)).toBeDefined();
    expect(onPicturesLost).not.toHaveBeenCalled();
  };

  const newCache = { ...elementWithCanvasCache };

  beforeEach(() => {
    Object.assign(device, { isIOS: true, isAndroid: false });
    lost = new WeakSet();
    isMemoryFull = false;
    transparent = [];
    looks = 0;
    scrollX = 0;
    onPicturesLost.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
    unmountComponent();
    HTMLCanvasElement.prototype.getContext = getContext;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    // all of the page
    Object.assign(imageWorkerLimit, new ImageWorkerLimit());
    Object.assign(pictureLoss, new PictureLoss());
    const { limit, trimAbove } = newCache as any;
    Object.assign(elementWithCanvasCache, { limit, trimAbove });
  });

  it("draws all again from the files, and tells the host", async () => {
    await setup();
    const before = [entryOf(0)!, entryOf(1)!];
    const marker = getMarker();
    const { maxBytes } = imageWorkerLimit;
    const reload = vi.spyOn(h.app.lateImages, "reload");
    const reset = vi.spyOn(h.app.canvasLayers, "reset");
    const lowerLimit = vi.spyOn(elementWithCanvasCache, "lowerLimit");
    FakeImageWorker.instances = [];
    loseAll();
    pan();
    rest();
    expect(onPicturesLost.mock.calls).toEqual([[{ images: 2, isAll: true }]]);
    // the copies of the workers are lost too
    expect(FakeImageWorker.instances.length).toBeGreaterThan(0);
    before.forEach((entry, index) => {
      expect(entry.canvas.width).toBe(0);
      expect(entryOf(index)).toBeDefined();
      expect(entryOf(index)).not.toBe(entry);
    });
    expect(getMarker()).not.toBe(marker);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reset).toHaveBeenCalledTimes(1);
    expect(h.app.zoomRedraw.hasPending()).toBe(false);
    // less at a time from now on
    expect(imageWorkerLimit.get()).toBe(1);
    expect(imageWorkerLimit.maxBytes).toBe(maxBytes / 2);
    expect(lowerLimit).toHaveBeenCalledTimes(1);
  });

  it("does nothing while nothing is lost", async () => {
    await setup();
    const entry = entryOf(0);
    looks = 0;
    pan();
    rest();
    expect(looks).toBe(1);
    expect(entryOf(0)).toBe(entry);
  });

  it("looks also while the canvas never rests, but not all the time", async () => {
    await setup();
    looks = 0;
    // as a GIF does
    for (let step = 0; step < 50; step++) {
      act(() => {
        h.app.imagePlaceholderUpdateEmitter.trigger("content");
      });
      wait(200);
    }
    expect(looks).toBeGreaterThanOrEqual(4);
    expect(looks).toBeLessThanOrEqual(6);
  });

  it("waits for the end of a gesture and of a crop", async () => {
    await setup();
    looks = 0;
    API.setAppState({ cursorButton: "down" });
    pan();
    rest();
    expect(looks).toBe(0);
    API.setAppState({ cursorButton: "up", croppingElementId: "a" });
    pan();
    rest();
    expect(looks).toBe(0);
    API.setAppState({ croppingElementId: null });
    rest();
    expect(looks).toBeGreaterThan(0);
  });

  it("draws one lost image again, each time that it is lost", async () => {
    await setup();
    for (let time = 1; time <= 2; time++) {
      const [a, b] = [entryOf(0)!, entryOf(1)!];
      lost.add(a.canvas);
      pan();
      rest();
      expect(entryOf(0)!.canvas).not.toBe(a.canvas);
      expect(entryOf(1)).toBe(b);
      pan();
      rest();
      expect(onPicturesLost).toHaveBeenCalledTimes(time);
      expect(onPicturesLost).toHaveBeenLastCalledWith({
        images: 1,
        isAll: false,
      });
    }
    // it says nothing about the memory of the device
    expect(imageWorkerLimit.get()).toBeGreaterThan(1);
  });

  it("draws a transparent image again less and less often", async () => {
    await setup();
    transparent = ["a"];
    const dropCopies = vi.spyOn(h.app.zoomRedraw, "dropCopies");
    for (let time = 0; time < 30; time++) {
      pan();
      rest();
    }
    // after 0, 5, 15, 35 and 75 s of 90
    expect(dropCopies.mock.calls.length).toBeLessThanOrEqual(5);
    expect(dropCopies.mock.calls.length).toBeGreaterThan(2);
    expect(onPicturesLost).not.toHaveBeenCalled();
    expect(imageWorkerLimit.get()).toBeGreaterThan(1);
  });

  it("slows down when all is lost each time, but goes on by itself", async () => {
    await setup();
    isMemoryFull = true;
    pan();
    wait(30_000);
    const { length } = onPicturesLost.mock.calls;
    expect(length).toBeGreaterThan(2);
    expect(length).toBeLessThan(7);
    expect(imageWorkerLimit.maxBytes).toBe(48 * 1024 * 1024);
    isMemoryFull = false;
    lost.add(getMarker());
    wait(60_000);
    expect(onPicturesLost).toHaveBeenCalledTimes(length + 1);
    expect(getMarker().width).toBeGreaterThan(0);
  });

  it("looks at them on the way back to the page, not in the background", async () => {
    await setup();
    const { canvas } = entryOf(0)!;
    setVisibility("hidden");
    // what the screen shows stays
    expect(entryOf(0)!.canvas).toBe(canvas);
    expect(canvas.width).toBeGreaterThan(0);
    looks = 0;
    loseAll();
    pan();
    rest();
    expect(looks).toBe(0);
    setVisibility("visible");
    expect(onPicturesLost).toHaveBeenCalledTimes(1);
    rest();
    expect(entryOf(0)!.canvas).not.toBe(canvas);
    // the browser may do that to each page in the background
    expect(imageWorkerLimit.get()).toBeGreaterThan(1);
  });

  it("repairs all editors once", async () => {
    await setup();
    const drawAgain = vi.fn();
    const removeEditor = pictureLoss.addEditor(drawAgain, document);
    loseAll();
    pan();
    rest();
    expect(drawAgain).toHaveBeenCalledTimes(1);
    expect(onPicturesLost).toHaveBeenCalledTimes(1);
    removeEditor();
    lost.add(getMarker());
    pan();
    rest();
    expect(onPicturesLost).toHaveBeenCalledTimes(2);
    expect(drawAgain).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["Android", { isIOS: false, isAndroid: true }, 1],
    ["a computer", { isIOS: false, isAndroid: false }, 0],
  ])("frees memory in the background on %s", async (_, options, calls) => {
    Object.assign(device, options);
    await setup();
    const freeUnseen = vi.spyOn(elementWithCanvasCache, "freeUnseen");
    setVisibility("hidden");
    expect(freeUnseen).toHaveBeenCalledTimes(calls);
    setVisibility("visible");
    rest();
    expect(looks).toBe(0);
    expect(entryOf(0)).toBeDefined();
  });

  it("stops with the editor", async () => {
    await setup();
    pan();
    looks = 0;
    unmountComponent();
    act(() => vi.advanceTimersByTime(3000));
    setVisibility("hidden");
    setVisibility("visible");
    expect(looks).toBe(0);
  });
});
