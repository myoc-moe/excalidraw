import React from "react";
import { vi } from "vitest";

import { MIME_TYPES } from "@excalidraw/common";
import {
  elementWithCanvasCache,
  getThumbHashPlaceholder,
} from "@excalidraw/element";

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

const decodeGif = vi.hoisted(() => vi.fn());

vi.mock("@excalidraw/element", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@excalidraw/element")>()),
  decodeGifFramesQueued: decodeGif,
}));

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
    expect(onPicturesLost.mock.calls).toEqual([
      [{ images: 2, isAll: true, isReturn: false }],
    ]);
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

  it("looks every two seconds, also while nobody touches the page", async () => {
    await setup();
    const entry = entryOf(0);
    looks = 0;
    wait(10_000);
    expect(looks).toBe(5);
    expect(entryOf(0)).toBe(entry);
  });

  it("keeps to that while the canvas never rests", async () => {
    await setup();
    looks = 0;
    // as a GIF does
    for (let step = 0; step < 50; step++) {
      act(() => {
        h.app.imagePlaceholderUpdateEmitter.trigger("content");
      });
      wait(200);
    }
    expect(looks).toBe(5);
  });

  it("repairs a loss of all in a gesture, and one image after it", async () => {
    await setup();
    for (const [busy, idle] of [
      [{ cursorButton: "down" }, { cursorButton: "up" }],
      [{ croppingElementId: "a" }, { croppingElementId: null }],
    ] as const) {
      API.setAppState(busy as any);
      const { canvas } = entryOf(1)!;
      lost.add(canvas);
      rest();
      expect(entryOf(1)!.canvas).toBe(canvas);
      API.setAppState(idle as any);
      rest();
      expect(entryOf(1)!.canvas).not.toBe(canvas);
    }
    onPicturesLost.mockClear();
    API.setAppState({ cursorButton: "down" });
    loseAll();
    rest();
    expect(onPicturesLost).toHaveBeenCalledTimes(1);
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
        isReturn: false,
      });
    }
    // it says nothing about the memory of the device
    expect(imageWorkerLimit.get()).toBeGreaterThan(1);
  });

  it("draws a transparent image again less and less often", async () => {
    await setup();
    transparent = ["a"];
    const forgetImage = vi.spyOn(h.app.zoomRedraw, "forgetImage");
    for (let time = 0; time < 30; time++) {
      pan();
      rest();
    }
    // after 0, 5, 15, 35 and 75 s of 90
    expect(forgetImage.mock.calls.length).toBeLessThanOrEqual(5);
    expect(forgetImage.mock.calls.length).toBeGreaterThan(2);
    expect(onPicturesLost).not.toHaveBeenCalled();
    expect(imageWorkerLimit.get()).toBeGreaterThan(1);
  });

  it("shows the previews at once after each loss, and the sharp ones later", async () => {
    await setup();
    const isShown = () =>
      [0, 1].every(
        (index) => entryOf(index) && !isEmpty(entryOf(index)!.canvas),
      );
    const isSharp = () =>
      [0, 1].every((index) => entryOf(index)?.zoomValue === h.state.zoom.value);
    // the first can be the only one
    loseAll();
    wait(2200);
    expect(isShown()).toBe(true);
    wait(1000);
    expect(isSharp()).toBe(true);

    /** ms until the sharp ones are back */
    const delays = [2000, 4000, 8000, 15_000, 15_000].map((delay) => {
      loseAll();
      FakeImageWorker.instances = [];
      wait(600);
      expect(isShown()).toBe(true);
      expect(isSharp()).toBe(false);
      expect(entryOf(0)!.canvas.width).toBeLessThanOrEqual(200);
      wait(delay - 1200);
      expect(FakeImageWorker.instances).toHaveLength(0);
      wait(2200);
      return isSharp();
    });
    expect(delays).toEqual([true, true, true, true, true]);
    expect(imageWorkerLimit.maxBytes).toBe(48 * 1024 * 1024);

    // as before the first one
    wait(61_000);
    loseAll();
    wait(3200);
    expect(isSharp()).toBe(true);
  });

  it("lets the originals of the thumbnails wait as long as the sharp pictures", async () => {
    await setup();
    const reload = vi.spyOn(h.app.lateImages, "reload");
    for (let loss = 0; loss < 3; loss++) {
      loseAll();
      wait(2200);
    }
    expect(reload.mock.calls).toEqual([[0], [2000], [4000]]);
  });

  it("decodes an image without a preview at once, also after many losses", async () => {
    await setup();
    for (let time = 0; time < 5; time++) {
      loseAll();
      wait(2200);
    }
    h.app.imageCache.set("c" as FileId, {
      image: createLoadedImage(),
      mimeType: MIME_TYPES.png,
      blob: new Blob(["c"]),
    });
    API.setElements([
      ...h.elements,
      API.createElement({
        type: "image",
        id: "c",
        fileId: "c" as FileId,
        status: "saved",
        y: 300,
        width: 300,
        height: 200,
      }),
    ]);
    wait(1000);
    expect(entryOf(2)?.zoomValue).toBe(h.state.zoom.value);
    expect(entryOf(0)?.zoomValue).toBe(0);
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
    expect(onPicturesLost.mock.calls).toEqual([
      [{ images: 2, isAll: true, isReturn: true }],
    ]);
    rest();
    expect(entryOf(0)!.canvas).not.toBe(canvas);
    // the browser may do that to each page in the background
    expect(imageWorkerLimit.get()).toBeGreaterThan(1);
  });

  it("decodes GIFs again, and shows their still image until then", async () => {
    await setup();
    const blob = new Blob(["gif"]);
    const [old, frame] = [1, 2].map(() => document.createElement("canvas"));
    const image = createLoadedImage(100, 100);
    const toGif = (canvas: HTMLCanvasElement) => ({
      frames: [canvas],
      delays: [100],
      width: 100,
      height: 100,
    });
    const setGif = () =>
      h.app.imageCache.set("gif" as FileId, {
        image,
        mimeType: MIME_TYPES.gif,
        blob,
        gif: toGif(old),
        gifDecodeStatus: "success",
      });
    const getGif = () => h.app.imageCache.get("gif" as FileId)!;
    const settle = () => act(() => vi.advanceTimersByTimeAsync(5000));

    setGif();
    decodeGif.mockResolvedValueOnce(toGif(frame));
    loseAll();
    act(() => vi.advanceTimersByTime(2000));
    expect(getGif().gif).toBeUndefined();
    expect(getGif().image).toBe(image);
    await settle();
    expect(decodeGif.mock.calls).toEqual([[blob]]);
    expect(getGif().gif!.frames).toEqual([frame]);

    // the user can load it again
    decodeGif.mockRejectedValueOnce(new Error("no memory"));
    loseAll();
    await settle();
    expect(getGif().gif).toBeUndefined();
    expect(getGif().gifDecodeStatus).toBe("deferred");
  });

  it("makes ThumbHash placeholders again", async () => {
    await setup();
    const hash = "3OcRJYB4d3h/iIeHeEh3eIhw+j2w";
    const placeholder = getThumbHashPlaceholder(hash);
    expect(getThumbHashPlaceholder(hash)).toBe(placeholder);
    loseAll();
    rest();
    expect(getThumbHashPlaceholder(hash)).not.toBe(placeholder);
  });

  it("does not take an old loss for one of a new editor", async () => {
    await setup();
    const marker = getMarker();
    unmountComponent();
    expect(marker.width).toBe(0);
    lost.add(marker);
    vi.useRealTimers();
    await setup();
    expect(onPicturesLost).not.toHaveBeenCalled();
    expect(imageWorkerLimit.get()).toBeGreaterThan(1);
  });

  it("repairs less often while each new picture is empty", async () => {
    await setup();
    const reload = vi.spyOn(h.app.lateImages, "reload");
    isMemoryFull = true;
    wait(60_000);
    // after 0, 0.5, 1.5 and 3.5 s, then every 5 s
    expect(reload.mock.calls.length).toBeGreaterThan(10);
    expect(reload.mock.calls.length).toBeLessThan(18);
    expect(onPicturesLost).toHaveBeenCalledTimes(1);
    isMemoryFull = false;
    wait(6000);
    expect(entryOf(0)).toBeDefined();
    expect(lost.has(getMarker())).toBe(false);
  });

  it("keeps the previews after a change of theme while the sharp ones wait", async () => {
    await setup();
    loseAll();
    wait(3000);
    loseAll();
    wait(600);
    expect(entryOf(0)!.zoomValue).toBe(0);
    FakeImageWorker.instances = [];
    API.setAppState({ theme: "dark" });
    wait(200);
    expect(entryOf(0)!.theme).toBe("dark");
    // the original would be drawn at the zoom level, on the main thread
    expect(entryOf(0)!.zoomValue).toBe(0);
    expect(FakeImageWorker.instances).toHaveLength(0);
  });

  it("goes on after an error of the host", async () => {
    await setup();
    onPicturesLost.mockImplementationOnce(() => {
      throw new Error("host");
    });
    loseAll();
    expect(() => act(() => vi.advanceTimersByTime(2100))).toThrow("host");
    looks = 0;
    wait(2000);
    expect(looks).toBeGreaterThan(0);
  });

  it("does not draw an image again that a worker found transparent", async () => {
    await setup();
    vi.spyOn(h.app.zoomRedraw, "isTransparent").mockReturnValue(true);
    const { canvas } = entryOf(0)!;
    transparent = ["a"];
    wait(10_000);
    expect(entryOf(0)!.canvas).toBe(canvas);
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
    // the second loss is the same one for the host
    removeEditor();
    const marker = getMarker();
    loseAll();
    pan();
    rest();
    expect(getMarker()).not.toBe(marker);
    expect(onPicturesLost).toHaveBeenCalledTimes(1);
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
