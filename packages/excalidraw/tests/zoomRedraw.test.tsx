import React from "react";
import { vi } from "vitest";

import { KEYS, MIME_TYPES, THEME } from "@excalidraw/common";
import {
  ELEMENT_CANVASES_MAX_BYTES,
  elementWithCanvasCache,
  STAND_IN_SIZE,
} from "@excalidraw/element";

import type { IMAGE_MIME_TYPES } from "@excalidraw/common";

import type { ValueOf } from "@excalidraw/common/utility-types";
import type { FileId, ImageCrop } from "@excalidraw/element/types";

import { Excalidraw } from "../index";
import {
  ImageWorkerLimit,
  imageWorkerLimit,
} from "../renderer/imageWorkerLimit";

import { API } from "./helpers/api";
import {
  createLoadedImage,
  FakeImageWorker,
  getJobNames,
  mockTurnedPhoto,
} from "./helpers/fakeImageWorker";
import { Keyboard, Pointer } from "./helpers/ui";
import {
  act,
  fireEvent,
  GlobalTestState,
  render,
  unmountComponent,
  waitFor,
} from "./test-utils";

import type { DataURL, NormalizedZoomValue } from "../types";

const { h } = window;

const browser = vi.hoisted(() => ({ isChrome: true, isAndroid: false }));

vi.mock("@excalidraw/common", async (importOriginal) => {
  const module = await importOriginal<typeof import("@excalidraw/common")>();
  const { mockThrottleRAF } = await import("./helpers/mocks");
  return {
    ...module,
    throttleRAF: mockThrottleRAF,
    get isChrome() {
      return browser.isChrome;
    },
    get isAndroid() {
      return browser.isAndroid;
    },
  };
});

const NAMES = ["a", "b", "c", "d", "e"];

const setImage = (
  name: string,
  mimeType: ValueOf<typeof IMAGE_MIME_TYPES> = MIME_TYPES.jpg,
  width?: number,
  height?: number,
) => {
  const image = createLoadedImage(width, height);
  h.app.imageCache.set(name as FileId, {
    image,
    mimeType,
    blob: new File([], name),
  });
  return image;
};

/** 100 wide, with its left edge at `x` */
const createImageElement = (
  name: string,
  x: number,
  crop: ImageCrop | null = null,
) => ({
  ...API.createElement({
    type: "image",
    id: name,
    fileId: name as FileId,
    status: "saved",
    x,
    y: 0,
    width: 100,
    height: 75,
  }),
  crop,
});

const zoomOf = (id: string) =>
  elementWithCanvasCache.get(h.elements.find((el) => el.id === id)!)?.zoomValue;

const setZoom = (zoom: number) =>
  API.setAppState({
    zoom: { value: zoom as NormalizedZoomValue },
    shouldCacheIgnoreZoom: false,
  });

/** what the bitmap of the element was drawn from */
const drawnFrom = (id: string) =>
  (
    elementWithCanvasCache
      .get(h.elements.find((el) => el.id === id)!)!
      .canvas.getContext("2d") as any
  ).drawImage.mock.calls.map((args: unknown[]) => args[0]);

const setup = async () => {
  await render(<Excalidraw handleKeyboardGlobally />);
  API.setAppState({ width: 2000, height: 1000, scrollX: 0, scrollY: 0 });
};

/** Lets the workers decode the images that were not on the canvas before. */
const drawNewImages = async () => {
  await waitFor(() => {
    while (FakeImageWorker.busy.length) {
      FakeImageWorker.busy[0].finish();
    }
    for (const { id } of h.elements) {
      expect(zoomOf(id)).toBe(h.state.zoom.value);
    }
  });
  FakeImageWorker.instances = [];
  // a small zoom would use the same copies again
  h.app.zoomRedraw.destroy();
};

/** a, b, c, d, e from left to right, drawn at 100% */
const setupImages = async () => {
  await setup();
  const images = NAMES.map((name) => setImage(name));
  API.setElements(
    NAMES.map((name, index) => createImageElement(name, index * 200)),
  );
  await drawNewImages();
  return images;
};

describe("redraw after a zoom", () => {
  beforeEach(() => {
    Object.assign(browser, { isChrome: true, isAndroid: false });
    // it lives as long as the page
    Object.assign(imageWorkerLimit, new ImageWorkerLimit());
    FakeImageWorker.install();
  });

  afterEach(() => {
    unmountComponent();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("decodes the images in workers, nearest first, and none on the main thread", async () => {
    await setupImages();
    // over "d"
    act(() => {
      h.app.resetShouldCacheIgnoreZoomDebounced({ x: 325, y: 10 });
      h.app.resetShouldCacheIgnoreZoomDebounced.flush();
    });
    setZoom(0.5);

    expect(getJobNames()).toEqual(["d", "e", "c"]);
    expect(NAMES.map(zoomOf)).toEqual(Array(5).fill(1));

    const copy = FakeImageWorker.busy[0].finish();
    await waitFor(() => expect(zoomOf("d")).toBe(0.5));
    expect(drawnFrom("d")).toEqual([copy]);

    // on a slow machine, the frame budget would spread the draw over two frames
    vi.spyOn(performance, "now").mockReturnValue(performance.now());
    // nothing else triggers a render
    const repaint = vi.spyOn(h.app.imagePlaceholderUpdateEmitter, "trigger");
    while (FakeImageWorker.busy.length) {
      FakeImageWorker.busy[0].finish();
    }
    await waitFor(() => expect(NAMES.map(zoomOf)).toEqual(Array(5).fill(0.5)));

    // and nothing goes on when all is sharp
    expect(repaint).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(repaint).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])(
    "finishes a new bitmap in the same frame, but not on Android (%s)",
    async (isAndroid) => {
      browser.isAndroid = isAndroid;
      const createElement = document.createElement.bind(document);
      const canvases: HTMLCanvasElement[] = [];
      vi.spyOn(document, "createElement").mockImplementation(((
        name: string,
      ) => {
        const element = createElement(name);
        if (element instanceof HTMLCanvasElement) {
          canvases.push(element);
        }
        return element;
      }) as typeof document.createElement);
      await setupImages();
      const { canvas } = elementWithCanvasCache.get(h.elements[0])!;
      const readers = canvases.filter(
        (reader) =>
          reader.width === 1 &&
          // small while it is empty
          reader !== GlobalTestState.interactiveCanvas &&
          (reader.getContext("2d") as any).drawImage.mock.calls.some(
            ([source]: unknown[]) => source === canvas,
          ),
      );
      expect(readers).toHaveLength(isAndroid ? 0 : 1);
    },
  );

  it.each([
    ["Chrome on a computer", true, false, true],
    ["Chrome on Android", true, true, false],
    ["another browser", false, false, false],
  ])(
    "keeps the bitmaps of photos off the GPU where that is measured: %s",
    async (_, isChrome, isAndroid, isOffGPU) => {
      Object.assign(browser, { isChrome, isAndroid });
      const settings = new Map<HTMLCanvasElement, unknown>();
      const { prototype } = HTMLCanvasElement;
      const { getContext } = prototype;
      // not a spy: the canvas mock is one, and the two would call each other
      prototype.getContext = function (
        this: HTMLCanvasElement,
        type: string,
        options?: unknown,
      ) {
        // only the options of the first call count
        if (!settings.has(this)) {
          settings.set(this, options);
        }
        return (getContext as Function).call(this, type, options);
      } as any;
      try {
        await setup();
        setImage("photo");
        API.setElements([
          createImageElement("photo", 0),
          API.createElement({ type: "rectangle", id: "shape", x: 200 }),
        ]);
        await drawNewImages();
      } finally {
        prototype.getContext = getContext;
      }
      const [photo, shape] = h.elements.map((element) =>
        settings.get(elementWithCanvasCache.get(element)!.canvas),
      );
      expect(photo).toEqual({ willReadFrequently: isOffGPU });
      expect(shape).toEqual({ willReadFrequently: false });
    },
  );

  it("starts at the pointer of a wheel zoom", async () => {
    await setupImages();
    const pointer = { clientX: 650, clientY: 10 };
    fireEvent.mouseMove(document, pointer);
    fireEvent.pointerMove(GlobalTestState.interactiveCanvas, pointer);
    fireEvent.wheel(GlobalTestState.interactiveCanvas, {
      deltaY: 100,
      ctrlKey: true,
      ...pointer,
    });
    act(() => h.app.resetShouldCacheIgnoreZoomDebounced.flush());
    expect(getJobNames()[0]).toBe("d");
  });

  it("starts between the fingers of a pinch", async () => {
    await setupImages();
    const canvas = GlobalTestState.interactiveCanvas;
    const finger = (pointerId: number, clientX: number) => ({
      pointerType: "touch",
      pointerId,
      clientX,
      clientY: 10,
    });
    fireEvent.pointerDown(canvas, finger(1, 600));
    fireEvent.pointerDown(canvas, finger(2, 700));
    fireEvent.pointerMove(canvas, finger(2, 690));
    expect(h.state.shouldCacheIgnoreZoom).toBe(true);
    fireEvent.pointerUp(canvas, finger(1, 600));
    act(() => h.app.resetShouldCacheIgnoreZoomDebounced.flush());
    expect(getJobNames()[0]).toBe("d");
    fireEvent.pointerUp(canvas, finger(2, 690));
  });

  it("starts at the origin of a Z-drag", async () => {
    await setupImages();
    const mouse = new Pointer("mouse");
    Keyboard.keyDown(KEYS.Z);
    mouse.downAt(650, 10);
    mouse.moveTo(640, 10);
    expect(h.state.shouldCacheIgnoreZoom).toBe(true);
    act(() => h.app.resetShouldCacheIgnoreZoomDebounced.flush());
    expect(getJobNames()[0]).toBe("d");
    mouse.up();
    Keyboard.keyUp(KEYS.Z);
  });

  it("starts at the middle of the view for a zoom without a position", async () => {
    await setupImages();
    API.setAppState({ width: 450 });
    setZoom(0.5);
    // the middle is at 450 in the scene
    expect(getJobNames()[0]).toBe("c");
  });

  it("draws waiting images from the old bitmap, stretched and not snapped", async () => {
    await setupImages();
    const context = GlobalTestState.canvas.getContext("2d") as any;
    const oldCanvas = elementWithCanvasCache.get(h.elements[0])!.canvas;
    context.__clearEvents();
    context.drawImage.mockClear();
    const smoothing: boolean[] = [];
    context.drawImage.mockImplementation((source: unknown) => {
      if (source === oldCanvas) {
        smoothing.push(context.imageSmoothingEnabled);
      }
    });
    setZoom(0.5);
    expect(smoothing.length).toBeGreaterThan(0);
    expect(smoothing).not.toContain(false);
  });

  /** jsdom loads no images */
  const mockImageLoads = () =>
    vi.stubGlobal(
      "Image",
      class extends Image {
        constructor() {
          super();
          Object.defineProperties(this, {
            naturalWidth: { value: 4000 },
            naturalHeight: { value: 3000 },
            src: {
              set: () => queueMicrotask(() => this.onload?.({} as Event)),
            },
          });
        }
      },
    );

  it("decodes an image in a worker also when its placeholder was drawn first", async () => {
    mockImageLoads();
    await setup();
    API.setElements([createImageElement("late", 0)]);
    // the placeholder has a bitmap
    expect(zoomOf("late")).toBe(1);
    act(() =>
      h.app.api.addFiles([
        {
          id: "late" as FileId,
          mimeType: MIME_TYPES.jpg,
          fileName: "late",
          created: 1,
          blob: new File(["late"], "late", { type: MIME_TYPES.jpg }),
        },
      ]),
    );
    await waitFor(() => expect(getJobNames()).toEqual(["late"]));
    expect(zoomOf("late")).toBe(undefined);

    const copy = FakeImageWorker.busy[0].finish();
    await waitFor(() => expect(zoomOf("late")).toBe(1));
    expect(drawnFrom("late")).toEqual([copy]);
  });

  it("gives the workers the files that the editor loaded", async () => {
    mockImageLoads();
    await setup();
    const metadata = { mimeType: MIME_TYPES.jpg, fileName: "", created: 1 };
    API.setElements([
      createImageElement("near", 900),
      createImageElement("blob", 0),
      createImageElement("text", 200),
    ]);
    act(() =>
      h.app.api.addFiles([
        { ...metadata, id: "near" as FileId, blob: new Blob(["near"]) },
        { ...metadata, id: "blob" as FileId, blob: new Blob(["blob"]) },
        {
          ...metadata,
          id: "text" as FileId,
          dataURL: `data:image/jpeg;base64,${btoa("text")}` as DataURL,
        },
      ]),
    );
    await waitFor(() => expect(h.app.imageCache.size).toBe(3));
    await drawNewImages();
    setZoom(0.5);
    const blobs = FakeImageWorker.busy.map(({ job }) => job!.blob);
    expect(blobs).toHaveLength(3);
    expect(blobs).toContain(h.app.files.near.blob);
    expect(blobs).toContain(h.app.files.blob.blob);
    expect(blobs).toContain(h.app.files.text.blob);
  });

  it("looks at the frames only while a zoom moves the last drawing", async () => {
    await setupImages();
    // on a slow machine, its timer runs before the zoom: then no zoom draws
    vi.spyOn(
      (h.app.canvasLayers as any).mounted.overview,
      "covers",
    ).mockReturnValue(false);
    setZoom(0.5);
    const { reducedImages } = h.app.zoomRedraw as any;
    const watch = vi.spyOn(reducedImages, "watchZoom");
    const ignore = vi.spyOn(reducedImages, "ignoreFrames");
    const zoomTo = (zoom: number, isMoving: boolean) => {
      watch.mockClear();
      ignore.mockClear();
      API.setAppState({
        zoom: { value: zoom as NormalizedZoomValue },
        shouldCacheIgnoreZoom: isMoving,
      });
      return [watch, ignore].map((spy) => spy.mock.calls.length > 0);
    };
    expect(zoomTo(0.55, true)).toEqual([true, false]);
    // so far out that the scene is drawn again
    expect(zoomTo(0.1, true)).toEqual([false, true]);
    expect(zoomTo(0.1, false)).toEqual([false, true]);
  });

  it("decodes one image at a time when the host asks for it", async () => {
    await setupImages();
    GlobalTestState.renderResult.rerender(
      <Excalidraw
        handleKeyboardGlobally
        imageOptions={{ decodeOneByOne: true }}
      />,
    );
    setZoom(0.5);
    expect(FakeImageWorker.busy).toHaveLength(1);
  });

  it("drops the waiting jobs when a new zoom starts", async () => {
    await setupImages();
    setZoom(0.5);
    expect(FakeImageWorker.busy).toHaveLength(3);

    API.setAppState({
      zoom: { value: 0.4 as NormalizedZoomValue },
      shouldCacheIgnoreZoom: true,
    });
    // three run, and the fourth does not start when one is done
    FakeImageWorker.busy[0].finish();
    expect(FakeImageWorker.busy).toHaveLength(2);
    FakeImageWorker.busy[0].finish();
    FakeImageWorker.busy[0].finish();
    expect(FakeImageWorker.busy).toHaveLength(0);
    expect(NAMES.filter((id) => zoomOf(id) === 1)).toHaveLength(5);
  });

  it("does not draw during a pan for an image with a bitmap of another zoom level", async () => {
    await setupImages();
    // "a" is out of view then, with its bitmap of 100%
    API.setAppState({ scrollX: -150 });
    setZoom(0.9);
    await waitFor(() => {
      FakeImageWorker.busy.forEach((worker) => worker.finish());
      expect(zoomOf("e")).toBe(0.9);
      expect(h.app.zoomRedraw.hasPending()).toBe(false);
    });
    // its overview is up to date
    await new Promise((resolve) => setTimeout(resolve, 300));
    const context = GlobalTestState.canvas.getContext("2d") as any;
    vi.useFakeTimers();
    try {
      context.clearRect.mockClear();
      for (let index = 0; index < 50; index++) {
        act(() => {
          h.app.viewport.panBy({ x: 2, y: 0 }, { isPanStep: true });
          vi.advanceTimersByTime(16);
        });
        while (FakeImageWorker.busy.length) {
          FakeImageWorker.busy[0].finish();
        }
      }
      expect(context.clearRect).not.toHaveBeenCalled();
      act(() => vi.advanceTimersByTime(1000));
      expect(zoomOf("a")).toBe(0.9);
    } finally {
      vi.useRealTimers();
    }
  });

  it("goes on during a pan that starts before all images are sharp", async () => {
    await setupImages();
    vi.useFakeTimers();
    try {
      setZoom(0.5);
      for (let index = 0; index < 100; index++) {
        while (FakeImageWorker.busy.length) {
          FakeImageWorker.busy[0].finish();
        }
        act(() => {
          h.app.viewport.panBy({ x: -1, y: 0 }, { isPanStep: true });
          vi.advanceTimersByTime(16);
        });
      }
      expect(NAMES.map(zoomOf)).toEqual(Array(5).fill(0.5));
    } finally {
      vi.useRealTimers();
    }
  });

  it("draws the original of an image that no worker can decode", async () => {
    const images = await setupImages();
    setZoom(0.5);
    const failed = getJobNames()[0];
    FakeImageWorker.busy[0].fail();
    // the second try
    expect(getJobNames()[2]).toBe(failed);
    FakeImageWorker.busy[2].fail();
    await waitFor(() => expect(zoomOf(failed)).toBe(0.5));
    expect(drawnFrom(failed)).toEqual([images["abcde".indexOf(failed)]]);
  });

  it("draws the original when a worker never answers", async () => {
    await setupImages();
    vi.useFakeTimers();
    try {
      setZoom(0.5);
      act(() => vi.advanceTimersByTime(20_500));
      expect(NAMES.map(zoomOf)).toEqual(Array(5).fill(0.5));
    } finally {
      vi.useRealTimers();
    }
  });

  it("draws the originals when workers are not allowed", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    FakeImageWorker.failsToStart = true;
    const images = await setupImages();
    setZoom(0.5);
    await waitFor(() => expect(NAMES.map(zoomOf)).toEqual(Array(5).fill(0.5)));
    expect(drawnFrom("a")).toEqual([images[0]]);
  });

  it("redraws over several frames when the budget is used up", async () => {
    await setup();
    API.setElements(
      Array.from({ length: 4 }, (_, index) =>
        API.createElement({
          type: "rectangle",
          id: `r${index}`,
          x: index * 200,
          width: 100,
          height: 100,
        }),
      ),
    );
    await waitFor(() => expect(zoomOf("r3")).toBe(1));

    // each look at the clock takes longer than the budget
    let now = performance.now();
    vi.spyOn(performance, "now").mockImplementation(() => (now += 20));
    setZoom(0.5);
    const sharp = () =>
      h.elements.filter((element) => zoomOf(element.id) === 0.5).length;
    expect(sharp()).toBe(1);
    await waitFor(() => expect(sharp()).toBe(4));
  });

  it("goes on while the view moves and elements change", async () => {
    await setupImages();
    setZoom(0.5);
    const waiting = getJobNames()[0];
    API.setAppState({ scrollX: -10 });
    expect(FakeImageWorker.instances).toHaveLength(3);

    // the other three run, so a new image waits too
    setImage("new");
    API.setElements([...h.elements, createImageElement("new", 1100)]);
    expect(zoomOf("new")).toBe(undefined);
    expect(zoomOf(waiting)).toBe(1);

    FakeImageWorker.busy[0].finish();
    await waitFor(() => expect(zoomOf(waiting)).toBe(0.5));
  });

  it("redraws at once when more than the zoom changed", async () => {
    await setupImages();
    setZoom(0.5);
    API.setAppState({ theme: THEME.DARK });
    expect(NAMES.map(zoomOf)).toEqual(Array(5).fill(0.5));
  });

  it("waits before it repaints for the next image", async () => {
    await setupImages();
    setZoom(0.5);
    const waiting = getJobNames()[0];
    FakeImageWorker.busy[0].finish();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(zoomOf(waiting)).toBe(1);
    await waitFor(() => expect(zoomOf(waiting)).toBe(0.5));
  });

  it("redraws an image in the crop editor at once", async () => {
    await setupImages();
    API.setAppState({ croppingElementId: "a" });
    setZoom(0.5);
    expect(zoomOf("a")).toBe(0.5);
    expect(NAMES.filter((id) => zoomOf(id) === 1)).toHaveLength(4);
  });

  it("redraws a label with its container", async () => {
    await setup();
    API.setElements([
      {
        ...API.createElement({
          type: "rectangle",
          id: "box",
          width: 200,
          height: 100,
        }),
        boundElements: [{ type: "text", id: "label" }],
      },
      API.createElement({ type: "text", id: "label", containerId: "box" }),
    ]);
    await waitFor(() => expect(zoomOf("label")).toBe(1));
    let now = performance.now();
    vi.spyOn(performance, "now").mockImplementation(() => (now += 20));
    setZoom(0.5);
    // one for each frame
    expect(["box", "label"].map(zoomOf).sort()).toEqual([0.5, 1]);
    await waitFor(() =>
      expect(["box", "label"].map(zoomOf)).toEqual([0.5, 0.5]),
    );
  });

  it("works on in a new owner window", async () => {
    await setupImages();
    setZoom(0.5);
    const oldWorkers = [...FakeImageWorker.busy];
    const otherWindow = Object.create(window, {
      setTimeout: { value: window.setTimeout.bind(window) },
      clearTimeout: { value: window.clearTimeout.bind(window) },
      requestAnimationFrame: { value: window.requestAnimationFrame },
    });
    const ownerWindow = vi
      .spyOn(h.app, "ownerWindow", "get")
      .mockReturnValue(otherWindow);
    API.setAppState({ scrollX: -1 });
    for (const worker of oldWorkers) {
      expect(worker.terminate).toHaveBeenCalled();
    }
    expect(FakeImageWorker.busy).toHaveLength(3);
    ownerWindow.mockRestore();
  });

  it("leaves small images, SVGs, GIFs and hidden images on the main thread", async () => {
    await setup();
    setImage("small", MIME_TYPES.png, 300, 200);
    setImage("svg", MIME_TYPES.svg);
    setImage("gif", MIME_TYPES.gif);
    setImage("hidden");
    setImage("shown");
    API.setElements([
      createImageElement("shown", 0),
      createImageElement("svg", 200),
      createImageElement("hidden", 400),
      createImageElement("small", 600),
      createImageElement("gif", 800),
    ]);
    act(() => h.app.api.markFileSpoilered("hidden" as FileId, true));
    await drawNewImages();
    setZoom(0.5);
    await waitFor(() =>
      expect(["svg", "gif", "small", "hidden"].map(zoomOf)).toEqual(
        Array(4).fill(0.5),
      ),
    );
    expect(getJobNames()).toEqual(["shown"]);
  });

  it("uses the pixels of the whole image for a crop", async () => {
    await setup();
    setImage("cropped");
    API.setElements([
      createImageElement("cropped", 0, {
        x: 0,
        y: 0,
        width: 400,
        height: 300,
        naturalWidth: 4000,
        naturalHeight: 3000,
      }),
    ]);
    await drawNewImages();
    setZoom(2);
    // the whole image would be 2000 wide on screen
    expect(getJobNames()).toEqual(["cropped"]);
    expect(FakeImageWorker.busy[0].job!.steps).toEqual([
      { size: { width: 2000, height: 1500 }, quality: "medium" },
    ]);
  });

  describe("image that was not on the canvas before", () => {
    const setupFarImage = async () => {
      const images = await setupImages();
      images.push(setImage("far"));
      API.setElements([...h.elements, createImageElement("far", 5000)]);
      return images;
    };

    it("shows a placeholder until a worker has decoded it, also after a pan", async () => {
      await setupFarImage();
      expect(FakeImageWorker.busy).toHaveLength(0);
      const context = GlobalTestState.canvas.getContext("2d") as any;
      context.fillRect.mockClear();
      API.setAppState({ scrollX: -4900 });
      expect(zoomOf("far")).toBe(undefined);
      // the grey box
      expect(context.fillRect).toHaveBeenCalledWith(0, 0, 100, 75);
      expect(getJobNames()).toEqual(["far"]);

      const copy = FakeImageWorker.busy[0].finish();
      await waitFor(() => expect(zoomOf("far")).toBe(1));
      expect(drawnFrom("far")).toEqual([copy]);
    });

    it("appears during a long pan that never stops", async () => {
      await setupFarImage();
      const context = GlobalTestState.canvas.getContext("2d") as any;
      vi.useFakeTimers();
      try {
        const step = () =>
          act(() => {
            h.app.viewport.panBy({ x: -10, y: 0 }, { isPanStep: true });
            vi.advanceTimersByTime(16);
          });
        API.setAppState({ scrollX: -3010 });
        context.clearRect.mockClear();
        step();
        expect(getJobNames()).toEqual(["far"]);
        FakeImageWorker.busy[0].finish();
        for (let index = 0; index < 30; index++) {
          step();
        }
        expect(zoomOf("far")).toBe(1);
        expect(context.clearRect.mock.calls.length).toBeLessThanOrEqual(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("is not decoded during a zoom, even when the scene is drawn", async () => {
      await setupFarImage();
      API.setAppState({
        zoom: { value: 0.1 as NormalizedZoomValue },
        scrollX: 100,
        shouldCacheIgnoreZoom: true,
      });
      // a real draw
      API.updateElement(h.elements[0], { x: 10 });
      expect(zoomOf("far")).toBe(undefined);
      expect(FakeImageWorker.busy).toHaveLength(0);
      API.setAppState({ shouldCacheIgnoreZoom: false });
      expect(getJobNames()).toContain("far");
    });

    it("is drawn at once when the same file was on the canvas", async () => {
      await setupImages();
      API.setElements([
        ...h.elements,
        { ...createImageElement("copy", 1100), fileId: "a" as FileId },
      ]);
      expect(zoomOf("copy")).toBe(1);
      API.updateElement(h.elements[0], { width: 120 });
      expect(zoomOf("a")).toBe(1);
      expect(FakeImageWorker.busy).toHaveLength(0);
    });

    it("shows its thumbnail until a worker has decoded it, with no cross-fade", async () => {
      await setupFarImage();
      const thumbnail = createLoadedImage(250, 188);
      const entry = h.app.imageCache.get("far" as FileId)!;
      entry.placeholderImage = thumbnail;
      entry.transitionStart = performance.now() + 10_000;
      const context = GlobalTestState.canvas.getContext("2d") as any;
      context.drawImage.mockClear();
      API.setAppState({ scrollX: -4900 });
      expect(context.drawImage.mock.calls.map(([image]: any) => image)).toEqual(
        [thumbnail],
      );
      expect(zoomOf("far")).toBe(undefined);
      expect(getJobNames()).toEqual(["far"]);

      const copy = FakeImageWorker.busy[0].finish();
      await waitFor(() => expect(zoomOf("far")).toBe(1));
      expect(drawnFrom("far")).toEqual([copy]);
      expect(entry.transitionStart).toBe(undefined);
    });

    it("keeps the thumbnail of a photo that is also there at another size", async () => {
      await setupFarImage();
      const small = {
        ...createImageElement("small", 5200),
        fileId: "far" as FileId,
        width: 20,
        height: 15,
      };
      API.setElements([...h.elements, small]);
      const thumbnail = createLoadedImage(250, 188);
      const entry = h.app.imageCache.get("far" as FileId)!;
      entry.placeholderImage = thumbnail;
      entry.transitionStart = performance.now();
      API.setAppState({ scrollX: -4900 });
      expect(getJobNames()).toEqual(["far", "far"]);
      const context = GlobalTestState.canvas.getContext("2d") as any;
      context.drawImage.mockClear();
      context.fillRect.mockClear();

      const copy = FakeImageWorker.busy[0].finish();
      await waitFor(() => expect(context.drawImage).toHaveBeenCalled());
      // one is sharp, and the other shows its thumbnail, not the grey box
      expect(["far", "small"].map(zoomOf).sort()).toEqual([1, undefined]);
      expect(context.drawImage.mock.calls.map(([image]: any) => image)).toEqual(
        expect.arrayContaining([thumbnail]),
      );
      expect(context.fillRect).not.toHaveBeenCalledWith(0, 0, 20, 15);

      // a draw for another reason does not decode the original
      API.updateElement(h.elements[0], { x: 10 });
      expect(["far", "small"].map(zoomOf).sort()).toEqual([1, undefined]);

      const otherCopy = FakeImageWorker.busy[0].finish();
      await waitFor(() => expect(["far", "small"].map(zoomOf)).toEqual([1, 1]));
      expect([...drawnFrom("far"), ...drawnFrom("small")]).toEqual(
        expect.arrayContaining([copy, otherCopy]),
      );
    });
  });

  it("shows a small copy of a photo that was dropped while it was off screen, until a worker has decoded it", async () => {
    await setupImages();
    const canvasOf = (id: string) =>
      elementWithCanvasCache.get(h.elements.find((el) => el.id === id)!)!
        .canvas;
    const original = canvasOf("a");
    // only "e" stays in the view
    API.setAppState({ scrollX: -790 });
    // more than the limit, and it is on screen
    const last = h.elements.find(({ id }) => id === "e")!;
    elementWithCanvasCache.set(last, {
      ...elementWithCanvasCache.get(last)!,
      canvas: Object.assign(document.createElement("canvas"), {
        width: ELEMENT_CANVASES_MAX_BYTES / 4,
        height: 1,
      }),
    });
    expect(canvasOf("a").width).toBe(STAND_IN_SIZE);
    // freed a moment later, see `FREE_DELAY`
    await waitFor(() => expect(original.width).toBe(0));

    const context = GlobalTestState.canvas.getContext("2d") as any;
    context.drawImage.mockClear();
    API.setAppState({ scrollX: 0 });
    const standIn = canvasOf("a");
    expect(standIn.width).toBe(STAND_IN_SIZE);
    // at the size of the photo
    const call = context.drawImage.mock.calls.find(
      ([source]: unknown[]) => source === standIn,
    );
    expect(call[3]).toBeCloseTo(140);
    expect(zoomOf("a")).toBe(0);

    while (FakeImageWorker.busy.length) {
      FakeImageWorker.busy[0].finish();
    }
    await waitFor(() => expect(zoomOf("a")).toBe(1));
    expect(standIn.width).toBe(0);
  });

  it("stops everything on unmount", async () => {
    await setupImages();
    setZoom(0.5);
    const running = [...FakeImageWorker.busy];
    unmountComponent();
    expect(running).toHaveLength(3);
    for (const worker of running) {
      expect(worker.terminate).toHaveBeenCalled();
    }
  });

  it("settles 80 ms after the last zoom step", async () => {
    await setup();
    vi.useFakeTimers();
    try {
      fireEvent.wheel(GlobalTestState.interactiveCanvas, {
        deltaY: -100,
        ctrlKey: true,
      });
      expect(h.state.shouldCacheIgnoreZoom).toBe(true);
      act(() => vi.advanceTimersByTime(79));
      expect(h.state.shouldCacheIgnoreZoom).toBe(true);
      act(() => vi.advanceTimersByTime(1));
      expect(h.state.shouldCacheIgnoreZoom).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends a pinch when a finger lifts or the fingers rest, not after a slow step", async () => {
    await setup();
    const canvas = GlobalTestState.interactiveCanvas;
    const finger = (pointerId: number, clientX: number) => ({
      pointerType: "touch",
      pointerId,
      clientX,
      clientY: 10,
    });
    vi.useFakeTimers();
    try {
      fireEvent.pointerDown(canvas, finger(1, 600));
      fireEvent.pointerDown(canvas, finger(2, 700));
      for (const x of [710, 720, 730]) {
        fireEvent.pointerMove(canvas, finger(2, x));
        act(() => vi.advanceTimersByTime(300));
        expect(h.state.shouldCacheIgnoreZoom).toBe(true);
      }
      act(() => vi.advanceTimersByTime(380));
      expect(h.state.shouldCacheIgnoreZoom).toBe(false);

      fireEvent.pointerMove(canvas, finger(2, 740));
      expect(h.state.shouldCacheIgnoreZoom).toBe(true);
      fireEvent.pointerUp(canvas, finger(1, 600));
      act(() => vi.advanceTimersByTime(79));
      expect(h.state.shouldCacheIgnoreZoom).toBe(true);
      act(() => vi.advanceTimersByTime(1));
      expect(h.state.shouldCacheIgnoreZoom).toBe(false);
      fireEvent.pointerUp(canvas, finger(2, 740));
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["cancel", "third finger", "blur"])(
    "ends a pinch also after this: %s",
    async (end) => {
      await setup();
      const canvas = GlobalTestState.interactiveCanvas;
      const finger = (pointerId: number, clientX: number) => ({
        pointerType: "touch",
        pointerId,
        clientX,
        clientY: 10,
      });
      vi.useFakeTimers();
      try {
        fireEvent.pointerDown(canvas, finger(1, 600));
        fireEvent.pointerDown(canvas, finger(2, 700));
        fireEvent.pointerMove(canvas, finger(2, 710));
        expect(h.state.shouldCacheIgnoreZoom).toBe(true);
        if (end === "cancel") {
          fireEvent.pointerCancel(canvas, finger(1, 600));
          act(() => vi.advanceTimersByTime(80));
        } else {
          if (end === "blur") {
            fireEvent.blur(window);
          } else {
            fireEvent.pointerDown(canvas, finger(3, 650));
          }
          act(() => vi.advanceTimersByTime(680));
        }
        expect(h.state.shouldCacheIgnoreZoom).toBe(false);
        for (const pointerId of [1, 2, 3]) {
          fireEvent.pointerUp(canvas, finger(pointerId, 600));
        }
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("is on in other browsers, and checks the rotation of photos only once", async () => {
    browser.isChrome = false;
    mockTurnedPhoto({ isUpright: true });
    await setupImages();
    setZoom(0.5);
    const [name] = getJobNames();
    // the first images have shown it
    expect(FakeImageWorker.busy[0].job!.checks).toBeUndefined();
    const copy = FakeImageWorker.busy[0].finish();
    await waitFor(() => expect(zoomOf(name)).toBe(0.5));
    expect(drawnFrom(name)).toEqual([copy]);
  });
});
