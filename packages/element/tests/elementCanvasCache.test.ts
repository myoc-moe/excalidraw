import { vi } from "vitest";

import { newElement, newImageElement } from "../src/newElement";

import type { ExcalidrawElementWithCanvas } from "../src/renderElement";
import type { ExcalidrawElement } from "../src/types";

const MB = 1024 * 1024;

/** the limits are set when the module loads */
const loadCache = async (device: { isIOS?: boolean } = {}) => {
  vi.resetModules();
  vi.doMock("@excalidraw/common", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@excalidraw/common")>()),
    isIOS: false,
    isAndroid: false,
    ...device,
  }));
  return import("../src/elementCanvasCache");
};

const createElement = () =>
  newElement({ type: "rectangle", x: 0, y: 0, width: 100, height: 100 });

const createCanvas = (width: number, height: number) =>
  Object.assign(document.createElement("canvas"), { width, height });

const createEntry = (element: ExcalidrawElement, width = 4096, height = 3584) =>
  ({
    element,
    canvas: createCanvas(width, height),
    scale: 2,
    zoomValue: 2,
    environment: { createCanvas: () => document.createElement("canvas") },
  } as unknown as ExcalidrawElementWithCanvas);

describe("MyOC regression: limit on the canvases of the elements", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.doUnmock("@excalidraw/common");
    vi.resetModules();
  });

  it("is lower on iPads and phones, also for one photo", async () => {
    const desktop = await loadCache();
    const iPad = await loadCache({ isIOS: true });
    expect(desktop.ELEMENT_CANVASES_MAX_BYTES).toBe(512 * MB);
    expect(desktop.IMAGE_CANVAS_MAX_PIXELS).toBeUndefined();
    expect(iPad.ELEMENT_CANVASES_MAX_BYTES).toBe(128 * MB);
    // four photos on screen fit
    expect(iPad.IMAGE_CANVAS_MAX_PIXELS! * 4 * 4).toBeLessThanOrEqual(
      iPad.ELEMENT_CANVASES_MAX_BYTES,
    );
  });

  it("shrinks what is off screen, least recently drawn first", async () => {
    // room for two canvases of 56 MB
    const { elementWithCanvasCache: cache, FREE_DELAY } = await loadCache({
      isIOS: true,
    });
    const [a, b, c] = [createElement(), createElement(), createElement()];
    const canvases = [a, b].map((element) => {
      cache.startDraw([element], 1);
      const entry = createEntry(element);
      cache.set(element, entry);
      return entry.canvas;
    });
    // "a" was drawn after "b"
    cache.startDraw([a], 1);
    cache.startDraw([c], 1);
    cache.set(c, createEntry(c));

    // Safari stops for half a second when it is freed right after the copy
    expect(canvases.map(({ width }) => width)).toEqual([4096, 4096]);
    vi.advanceTimersByTime(FREE_DELAY);
    expect(canvases.map(({ width }) => width)).toEqual([4096, 0]);
    const standIn = cache.get(b)!;
    expect([standIn.canvas.width, standIn.canvas.height]).toEqual([128, 112]);
    // the same size on the board, and never sharp
    expect(standIn.canvas.width / standIn.scale).toBe(4096 / 2);
    expect(standIn.zoomValue).toBe(0);
    const [[source, , , width]] = (standIn.canvas.getContext("2d") as any)
      .drawImage.mock.calls;
    expect(source).toBe(canvases[1]);
    expect(width).toBe(128);
  });

  it("lets no more than half the limit wait to be freed", async () => {
    const { elementWithCanvasCache: cache } = await loadCache({ isIOS: true });
    const canvases = Array.from({ length: 8 }, () => {
      const element = createElement();
      const entry = createEntry(element);
      cache.startDraw([element], 1);
      cache.set(element, entry);
      return entry.canvas;
    });
    // two in use, and one of 56 MB that waits
    expect(canvases.map(({ width }) => width)).toEqual([
      0, 0, 0, 0, 0, 4096, 4096, 4096,
    ]);
    cache.freeWaiting();
    expect(canvases.map(({ width }) => width)).toEqual([
      0, 0, 0, 0, 0, 0, 4096, 4096,
    ]);
  });

  it("divides the limit between the images on screen, small ones first", async () => {
    const { getPixelCap } = await loadCache();
    expect(getPixelCap([], 100)).toBe(Infinity);
    expect(getPixelCap([30, 40], 100)).toBe(Infinity);
    expect(getPixelCap([80, 80], 100)).toBe(50);
    // 10 and 20 leave 70 for two
    expect(getPixelCap([200, 10, 80, 20], 100)).toBe(35);
  });

  it("caps the images on screen only when they need more than the limit", async () => {
    const { elementWithCanvasCache: cache, ...iPad } = await loadCache({
      isIOS: true,
    });
    const images = Array.from({ length: 8 }, () =>
      newImageElement({ type: "image", x: 0, y: 0, width: 4000, height: 3000 }),
    );
    cache.startDraw(images.slice(0, 4), 1);
    expect(cache.getMaxImagePixels()).toBe(iPad.IMAGE_CANVAS_MAX_PIXELS);
    cache.startDraw(images, 1);
    expect(cache.getMaxImagePixels()! * 4 * 8).toBe(128 * MB);
    // zoomed out
    cache.startDraw(images, 0.1);
    expect(cache.getMaxImagePixels()).toBe(iPad.IMAGE_CANVAS_MAX_PIXELS);

    const desktop = await loadCache();
    desktop.elementWithCanvasCache.startDraw(images, 1);
    expect(desktop.elementWithCanvasCache.getMaxImagePixels()).toBeUndefined();
  });

  it("starts again after a loss, with half the limit", async () => {
    const { elementWithCanvasCache: cache } = await loadCache({ isIOS: true });
    const [large, small] = [createElement(), createElement()];
    const { canvas } = createEntry(large);
    cache.startDraw([large, small], 1);
    cache.set(large, { ...createEntry(large), canvas });
    cache.set(small, createEntry(small, 100, 100));
    cache.clear();
    cache.lowerLimit();
    expect(canvas.width).toBe(0);
    expect([large, small].map((element) => cache.has(element))).toEqual([
      false,
      false,
    ]);
    // two of 56 MB were within the limit before
    const [a, b] = [createElement(), createElement()];
    cache.startDraw([a], 1);
    cache.set(a, createEntry(a));
    cache.startDraw([b], 1);
    cache.set(b, createEntry(b));
    expect(cache.get(a)!.canvas.width).toBe(128);
  });

  it("makes a canvas out of date when its share of the limit has changed much", async () => {
    const { elementWithCanvasCache: cache } = await loadCache({ isIOS: true });
    const images = Array.from({ length: 32 }, () =>
      newImageElement({ type: "image", x: 0, y: 0, width: 4000, height: 3000 }),
    );
    const add = (image: typeof images[number], size: number) => {
      cache.set(image, createEntry(image, size, size));
      return cache.get(image)!;
    };
    cache.startDraw(images, 1);
    const small = add(images[0], 1000);
    const { zoomValue } = small;
    // the other images are still there after a small pan
    cache.startDraw(images.slice(0, 20), 1);
    expect(small.zoomValue).toBe(zoomValue);
    cache.startDraw(images.slice(0, 4), 1);
    expect(small.zoomValue).toBe(0);
    // it stays until there is a new one
    expect(small.canvas.width).toBe(1000);

    const large = images.slice(0, 4).map((image) => add(image, 2800));
    // within the limit: nothing to gain
    cache.startDraw([images[0], ...images.slice(8)], 1);
    expect(large[0].zoomValue).toBe(zoomValue);
    cache.startDraw(images, 1);
    add(images[4], 2800);
    cache.startDraw(images, 1);
    expect(large.map((entry) => entry.zoomValue)).toEqual([0, 0, 0, 0]);
  });

  it("does not go below a limit of 32 MB", async () => {
    const { elementWithCanvasCache: cache } = await loadCache({ isIOS: true });
    for (let index = 0; index < 5; index++) {
      cache.lowerLimit();
    }
    const element = createElement();
    cache.startDraw([element], 1);
    cache.set(element, createEntry(element, 2048, 3500));
    const other = createElement();
    cache.startDraw([other], 1);
    cache.set(other, createEntry(other, 200, 200));
    expect(cache.get(element)!.canvas.width).toBe(2048);
  });

  it("frees all that is not on screen for the background", async () => {
    const { elementWithCanvasCache: cache } = await loadCache({ isIOS: true });
    const [off, on] = [createElement(), createElement()];
    const offCanvas = createEntry(off).canvas;
    cache.startDraw([off], 1);
    cache.set(off, { ...createEntry(off), canvas: offCanvas });
    cache.startDraw([on], 1);
    cache.set(on, createEntry(on));
    expect(cache.get(off)!.canvas.width).toBe(4096);
    cache.freeUnseen();
    // at once: a timer waits in the background
    expect(offCanvas.width).toBe(0);
    expect(cache.get(off)!.canvas.width).toBe(128);
    expect(cache.get(on)!.canvas.width).toBe(4096);
  });

  it("frees the canvases of an editor that closes, also those that wait", async () => {
    const { elementWithCanvasCache: cache } = await loadCache({ isIOS: true });
    const add = (environment?: ExcalidrawElementWithCanvas["environment"]) => {
      const element = createElement();
      const entry = createEntry(element);
      entry.environment = environment ?? entry.environment;
      cache.startDraw([element], 1);
      cache.set(element, entry);
      return { element, canvas: entry.canvas, entry };
    };
    const first = add();
    const { environment } = first.entry;
    const closed = [first, add(environment)];
    const other = add();
    expect(first.canvas.width).toBe(4096);
    cache.release(environment);
    expect(closed.map(({ canvas }) => canvas.width)).toEqual([0, 0]);
    expect(cache.has(closed[1].element)).toBe(false);
    expect(other.canvas.width).toBe(4096);
    expect(cache.has(other.element)).toBe(true);
  });

  it("frees an outdated canvas before it shrinks a good one", async () => {
    const { elementWithCanvasCache: cache } = await loadCache({ isIOS: true });
    const [good, outdated, next] = Array.from({ length: 3 }, createElement);
    for (const element of [good, outdated, next]) {
      cache.startDraw([element], 1);
      if (element === next) {
        cache.invalidate(outdated);
      }
      cache.set(element, createEntry(element));
    }
    expect(cache.get(good)!.canvas.width).toBe(4096);
    expect(cache.has(outdated)).toBe(false);
  });

  it("keeps the proportions of a thin element", async () => {
    const { elementWithCanvasCache: cache } = await loadCache({ isIOS: true });
    const [line, large] = [createElement(), createElement()];
    cache.set(line, createEntry(line, 30_000, 100));
    cache.startDraw([large], 1);
    cache.set(large, createEntry(large, 8192, 4096));
    const { canvas } = cache.get(line)!;
    expect([canvas.width, canvas.height]).toEqual([128, 1]);
    const [call] = (canvas.getContext("2d") as any).drawImage.mock.calls;
    expect(call[4]).toBeCloseTo((100 * 128) / 30_000);
  });

  it("never shrinks what is on screen, and does it when that has left", async () => {
    const { elementWithCanvasCache: cache } = await loadCache({ isIOS: true });
    const elements = Array.from({ length: 4 }, createElement);
    cache.startDraw(elements, 1);
    elements.forEach((element) => cache.set(element, createEntry(element)));
    const widths = () => elements.map((el) => cache.get(el)!.canvas.width);
    expect(widths()).toEqual([4096, 4096, 4096, 4096]);
    cache.startDraw(elements, 1);
    expect(widths()).toEqual([4096, 4096, 4096, 4096]);
    cache.startDraw([elements[3]], 1);
    expect(widths()).toEqual([128, 128, 4096, 4096]);
  });

  it("has one canvas for an element whose object is replaced again and again", async () => {
    // Safari takes a record of an old object long before its canvas
    vi.stubGlobal(
      "WeakRef",
      class {
        deref() {
          return undefined;
        }
      },
    );
    const { elementWithCanvasCache: cache } = await loadCache({ isIOS: true });
    const elements = Array.from({ length: 30 }, createElement);
    const { environment } = createEntry(elements[0]);
    const canvases: HTMLCanvasElement[] = [];
    const getLive = () => canvases.filter(({ width }) => width > 0);
    for (let round = 0; round < 10; round++) {
      const copies = elements.map((element) => ({ ...element }));
      cache.startDraw(copies, 1);
      for (const copy of copies) {
        // 1 MB each
        const entry = { ...createEntry(copy, 512, 512), environment };
        cache.set(copy, entry);
        canvases.push(entry.canvas);
        expect(getLive().length).toBeLessThanOrEqual(30);
      }
    }
    expect(getLive()).toEqual(canvases.slice(-30));
  });

  it("keeps the canvases of an embed and its label, which has the same id", async () => {
    const { elementWithCanvasCache: cache } = await loadCache();
    const embed = createElement();
    const label = { ...embed, type: "text" } as unknown as ExcalidrawElement;
    const { environment } = createEntry(embed);
    const entries = [embed, label].map((element) => {
      const entry = { ...createEntry(element, 512, 512), environment };
      cache.set(element, entry);
      return entry;
    });
    expect(entries.map(({ canvas }) => canvas.width)).toEqual([512, 512]);
    cache.release(environment);
    expect(entries.map(({ canvas }) => canvas.width)).toEqual([0, 0]);
  });

  it("keeps the canvases of the same element in two editors", async () => {
    const { elementWithCanvasCache: cache } = await loadCache();
    const element = createElement();
    const copy = { ...element };
    const [first, second] = [createEntry(element), createEntry(copy)];
    cache.set(element, first);
    cache.set(copy, second);
    expect([first.canvas.width, second.canvas.width]).toEqual([4096, 4096]);
    cache.release(first.environment);
    expect([first.canvas.width, second.canvas.width]).toEqual([0, 4096]);
  });

  it("frees the canvases of deleted elements above the limit", async () => {
    const { elementWithCanvasCache: cache } = await loadCache({ isIOS: true });
    const canvases = Array.from({ length: 6 }, () => {
      const element = createElement();
      cache.startDraw([element], 1);
      const entry = createEntry(element);
      cache.set(element, entry);
      return entry.canvas;
    });
    vi.runAllTimers();
    // 56 MB each
    expect(canvases.filter(({ width }) => width > 0)).toHaveLength(2);
  });

  it("frees a canvas that is replaced, and counts it no more", async () => {
    const { elementWithCanvasCache: cache } = await loadCache({ isIOS: true });
    const [a, b] = [createElement(), createElement()];
    cache.set(b, createEntry(b));
    cache.startDraw([a], 1);
    for (let index = 0; index < 5; index++) {
      const previous = cache.get(a)?.canvas;
      cache.set(a, createEntry(a, 4096, 2048));
      expect(previous?.width ?? 0).toBe(0);
    }
    expect(cache.get(b)!.canvas.width).toBe(4096);
  });

  it("keeps an outdated canvas for the draw that uses it, then frees it", async () => {
    const { elementWithCanvasCache: cache } = await loadCache({ isIOS: true });
    const [a, b, c] = [createElement(), createElement(), createElement()];
    const canvases = [a, b].map((element) => {
      const entry = createEntry(element);
      cache.set(element, entry);
      cache.invalidate(element);
      expect(cache.has(element)).toBe(false);
      expect(entry.canvas.width).toBe(4096);
      return entry.canvas;
    });
    cache.set(a, createEntry(a));
    expect(canvases.map(({ width }) => width)).toEqual([0, 4096]);
    // above the limit, with no small copy: it would show the old look
    cache.startDraw([c], 1);
    cache.set(c, createEntry(c, 8192, 4096));
    expect(canvases.map(({ width }) => width)).toEqual([0, 0]);
    expect(cache.has(b)).toBe(false);
  });

  it.each([
    ["gives no context", () => null],
    [
      "throws",
      () => {
        throw new DOMException("no memory", "InvalidStateError");
      },
    ],
  ])("forgets a canvas when the small one %s", async (_, getContext) => {
    const { elementWithCanvasCache: cache } = await loadCache({ isIOS: true });
    const canvases = Array.from({ length: 3 }, () => {
      const element = createElement();
      const other = createEntry(element);
      cache.startDraw([element], 1);
      cache.set(element, other);
      return other.canvas;
    });
    // the first has a small copy, and waits to be freed
    expect(canvases[0].width).toBe(4096);
    const [a, b] = [createElement(), createElement()];
    const entry = createEntry(a);
    const { canvas } = entry;
    entry.environment.createCanvas = () =>
      Object.assign(document.createElement("canvas"), {
        getContext,
      });
    cache.set(a, entry);
    cache.startDraw([b], 1);
    cache.set(b, createEntry(b, 8192, 4096));
    expect(cache.has(a)).toBe(false);
    expect(canvas.width).toBe(0);
    // frees all that it can, before the delay
    expect(canvases.map(({ width }) => width)).toEqual([0, 0, 0]);
  });
});
