import React from "react";
import { vi } from "vitest";

import { MIME_TYPES, THEME } from "@excalidraw/common";
import { elementWithCanvasCache } from "@excalidraw/element";

import type { FileId, ImageCrop } from "@excalidraw/element/types";

import { Excalidraw } from "../index";

import { API } from "./helpers/api";
import { createLoadedImage, FakeImageWorker } from "./helpers/fakeImageWorker";
import {
  act,
  fireEvent,
  GlobalTestState,
  render,
  unmountComponent,
  waitFor,
} from "./test-utils";

import type { NormalizedZoomValue } from "../types";

const { h } = window;

const browser = vi.hoisted(() => ({ isChrome: true }));

vi.mock("@excalidraw/common", async (importOriginal) => {
  const module = await importOriginal<typeof import("@excalidraw/common")>();
  const { mockThrottleRAF } = await import("./helpers/mocks");
  return {
    ...module,
    throttleRAF: mockThrottleRAF,
    get isChrome() {
      return browser.isChrome;
    },
  };
});

const setImage = (
  name: string,
  mimeType: typeof MIME_TYPES.jpg | typeof MIME_TYPES.svg = MIME_TYPES.jpg,
) => {
  const image = createLoadedImage(name);
  h.app.imageCache.set(name as FileId, { image, mimeType });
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

const jobNames = () =>
  FakeImageWorker.busy.map((worker) => worker.job!.source.split(",")[1]);

/** what the bitmap of the element was drawn from */
const drawnFrom = (id: string) =>
  (
    elementWithCanvasCache
      .get(h.elements.find((el) => el.id === id)!)!
      .canvas.getContext("2d") as any
  ).drawImage.mock.calls.map((args: unknown[]) => args[0]);

const setup = async () => {
  await render(<Excalidraw />);
  API.setAppState({ width: 2000, height: 1000, scrollX: 0, scrollY: 0 });
};

/** a, b, c, d, e from left to right, drawn at 100% */
const setupImages = async () => {
  await setup();
  const images = ["a", "b", "c", "d", "e"].map((name) => setImage(name));
  API.setElements(
    ["a", "b", "c", "d", "e"].map((name, index) =>
      createImageElement(name, index * 200),
    ),
  );
  await waitFor(() => expect(zoomOf("e")).toBe(1));
  return images;
};

describe("redraw after a zoom", () => {
  beforeEach(() => {
    browser.isChrome = true;
    FakeImageWorker.install();
  });

  afterEach(() => {
    unmountComponent();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("draws the nearest image at once and decodes the others in workers, nearest first", async () => {
    const images = await setupImages();
    // over "d"
    act(() => {
      h.app.resetShouldCacheIgnoreZoomDebounced({ x: 325, y: 10 });
      h.app.resetShouldCacheIgnoreZoomDebounced.flush();
    });
    setZoom(0.5);

    expect(zoomOf("d")).toBe(0.5);
    expect(drawnFrom("d")).toEqual([images[3]]);
    expect(jobNames()).toEqual(["e", "c", "b"]);
    expect(["a", "b", "c", "e"].map(zoomOf)).toEqual([1, 1, 1, 1]);

    const copy = FakeImageWorker.busy[0].finish();
    await waitFor(() => expect(zoomOf("e")).toBe(0.5));
    expect(drawnFrom("e")).toEqual([copy]);

    // nothing else triggers a render
    while (FakeImageWorker.busy.length) {
      FakeImageWorker.busy[0].finish();
    }
    await waitFor(() =>
      expect(["a", "b", "c", "d", "e"].map(zoomOf)).toEqual(Array(5).fill(0.5)),
    );
  });

  it("starts at the middle of the view for a zoom without a position", async () => {
    await setupImages();
    API.setAppState({ width: 450 });
    setZoom(0.5);
    // the middle is at 450 in the scene
    expect(zoomOf("c")).toBe(0.5);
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

  it("drops the waiting jobs when a new zoom starts", async () => {
    await setupImages();
    setZoom(0.5);
    expect(FakeImageWorker.busy).toHaveLength(3);

    API.setAppState({
      zoom: { value: 0.4 as NormalizedZoomValue },
      shouldCacheIgnoreZoom: true,
    });
    while (FakeImageWorker.busy.length) {
      FakeImageWorker.busy[0].finish();
    }
    // three ran and none of the others started
    expect(FakeImageWorker.instances).toHaveLength(3);
    expect(
      ["a", "b", "c", "d", "e"].filter((id) => zoomOf(id) === 1),
    ).toHaveLength(4);
  });

  it("draws the original of an image that no worker can decode", async () => {
    const images = await setupImages();
    setZoom(0.5);
    const failed = jobNames()[0];
    FakeImageWorker.busy[0].fail();
    await waitFor(() => expect(zoomOf(failed)).toBe(0.5));
    expect(drawnFrom(failed)).toEqual([images["abcde".indexOf(failed)]]);
  });

  it("draws the originals when workers are not allowed", async () => {
    FakeImageWorker.failsToStart = true;
    const images = await setupImages();
    setZoom(0.5);
    await waitFor(() =>
      expect(["a", "b", "c", "d", "e"].map(zoomOf)).toEqual(Array(5).fill(0.5)),
    );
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
    const waiting = jobNames()[0];
    API.setAppState({ scrollX: -10 });
    expect(FakeImageWorker.instances).toHaveLength(3);

    // a new image has no bitmap yet, so it is drawn at once
    setImage("new");
    API.setElements([...h.elements, createImageElement("new", 1100)]);
    expect(zoomOf("new")).toBe(0.5);
    expect(zoomOf(waiting)).toBe(1);

    FakeImageWorker.busy[0].finish();
    await waitFor(() => expect(zoomOf(waiting)).toBe(0.5));
  });

  it("redraws at once when more than the zoom changed", async () => {
    await setupImages();
    setZoom(0.5);
    API.setAppState({ theme: THEME.DARK });
    expect(["a", "b", "c", "d", "e"].map(zoomOf)).toEqual(Array(5).fill(0.5));
  });

  it("leaves SVGs and hidden images on the main thread", async () => {
    await setup();
    setImage("svg", MIME_TYPES.svg);
    setImage("hidden");
    setImage("shown");
    API.setElements([
      createImageElement("shown", 0),
      createImageElement("svg", 200),
      createImageElement("hidden", 400),
    ]);
    act(() => h.app.api.markFileSpoilered("hidden" as FileId, true));
    await waitFor(() => expect(zoomOf("hidden")).toBe(1));
    setZoom(0.5);
    await waitFor(() =>
      expect(["svg", "hidden"].map(zoomOf)).toEqual([0.5, 0.5]),
    );
    expect(FakeImageWorker.instances).toHaveLength(0);
  });

  it("uses the pixels of the whole image for a crop", async () => {
    await setup();
    setImage("lead");
    setImage("cropped");
    API.setElements([
      createImageElement("lead", 450),
      createImageElement("cropped", 0, {
        x: 0,
        y: 0,
        width: 400,
        height: 300,
        naturalWidth: 4000,
        naturalHeight: 3000,
      }),
    ]);
    await waitFor(() => expect(zoomOf("cropped")).toBe(1));
    setZoom(2);
    // the whole image would be 2000 wide on screen
    expect(jobNames()).toEqual(["cropped"]);
    expect(FakeImageWorker.busy[0].job!.steps).toEqual([
      { size: { width: 2000, height: 1500 }, quality: "medium" },
    ]);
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

  it("MyOC regression: other browsers redraw everything at once after 300 ms", async () => {
    browser.isChrome = false;
    await setupImages();
    setZoom(0.5);
    expect(["a", "b", "c", "d", "e"].map(zoomOf)).toEqual(Array(5).fill(0.5));
    expect(FakeImageWorker.instances).toHaveLength(0);

    vi.useFakeTimers();
    try {
      fireEvent.wheel(GlobalTestState.interactiveCanvas, {
        deltaY: -100,
        ctrlKey: true,
      });
      act(() => vi.advanceTimersByTime(299));
      expect(h.state.shouldCacheIgnoreZoom).toBe(true);
      act(() => vi.advanceTimersByTime(1));
      expect(h.state.shouldCacheIgnoreZoom).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
