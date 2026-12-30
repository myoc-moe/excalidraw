import React from "react";
import { vi } from "vitest";

import { MIME_TYPES } from "@excalidraw/common";
import {
  elementWithCanvasCache,
  getLoadedThumbnail,
} from "@excalidraw/element";

import type { IMAGE_MIME_TYPES } from "@excalidraw/common";
import type { ValueOf } from "@excalidraw/common/utility-types";
import type { FileId } from "@excalidraw/element/types";

import { MAX_ORIGINAL_BYTES } from "../components/App.lateImages";
import { Excalidraw, exportToCanvas } from "../index";

import { API } from "./helpers/api";
import { FakeImageWorker } from "./helpers/fakeImageWorker";
import {
  act,
  GlobalTestState,
  render,
  unmountComponent,
  waitFor,
} from "./test-utils";

import type { BinaryFileData, NormalizedZoomValue } from "../types";

const { h } = window;

const THUMBNAIL = { width: 250, height: 188 };
const COPY = { width: 1600, height: 1200 };
const BROKEN_COPY = { width: 0, height: 0 };
const ORIGINAL = { width: 4000, height: 3000 };
const FAR = 10_000;
/** the content of a file that is not small */
const LARGE = "x".repeat(100_000);

/** the size of the images that load now */
let imageSize = ORIGINAL;
let isOriginalBroken = false;
/** when set, originals load only when the test calls these */
let heldLoads: (() => void)[] | null = null;
/** how many originals were loaded */
let originals = 0;

const mockImageLoads = () => {
  const BaseImage = globalThis.Image;
  vi.stubGlobal(
    "Image",
    class extends BaseImage {
      constructor() {
        super();
        const { width, height } = imageSize;
        originals += Number(imageSize === ORIGINAL);
        Object.defineProperties(this, {
          naturalWidth: { value: width },
          naturalHeight: { value: height },
        });
        const isBroken =
          imageSize === BROKEN_COPY ||
          (isOriginalBroken && imageSize === ORIGINAL);
        if (imageSize === BROKEN_COPY) {
          imageSize = ORIGINAL;
        }
        const load = () =>
          isBroken
            ? this.onerror?.(new Event("error"))
            : this.onload?.({} as Event);
        if (heldLoads && imageSize === ORIGINAL) {
          heldLoads.push(load);
        } else {
          queueMicrotask(load);
        }
      }
    },
  );
};

const createImageElement = (name: string, x: number, width: number) =>
  API.createElement({
    type: "image",
    id: name,
    fileId: name as FileId,
    status: "saved",
    x,
    y: 0,
    width,
    height: (width * 3) / 4,
  });

const getEntry = (name: string) => h.app.imageCache.get(name as FileId);

/** whether the `<img>` of the original was made */
const hasOriginal = (name: string) => {
  const entry = getEntry(name);
  return !!entry && !entry.isPlaceholder;
};

const addFile = async (
  name: string,
  mimeType: ValueOf<typeof IMAGE_MIME_TYPES> = MIME_TYPES.jpg,
  content = name,
  thumbnailType: ValueOf<typeof IMAGE_MIME_TYPES> = MIME_TYPES.jpg,
) => {
  imageSize = THUMBNAIL;
  await h.app.api.addImagePlaceholder(
    name as FileId,
    new File(["thumbnail"], name, { type: thumbnailType }),
  );
  imageSize = ORIGINAL;
  await act(async () => {
    h.app.api.addFiles([
      {
        id: name as FileId,
        fileName: name,
        mimeType,
        blob: new Blob([content], { type: mimeType }),
        created: 1,
      },
    ]);
  });
};

/** longer than it takes to look at the view again */
const rest = () =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 250)));

describe("original of a photo that has a thumbnail", () => {
  beforeEach(async () => {
    FakeImageWorker.install();
    mockImageLoads();
    await render(
      <Excalidraw
        generateIdForFile={() => "a"}
        compressImageFile={async (file) => file}
      />,
    );
    // the editor loads the icons of links
    originals = 0;
    isOriginalBroken = false;
    heldLoads = null;
    API.setAppState({ width: 1000, height: 800, scrollX: 0, scrollY: 0 });
  });

  afterEach(() => {
    unmountComponent();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("loads at once when the photo is on screen and larger than its thumbnail", async () => {
    API.setElements([createImageElement("a", 0, 800)]);
    await addFile("a");
    await waitFor(() => expect(hasOriginal("a")).toBe(true));
  });

  it("waits while the thumbnail has enough pixels, and loads after a zoom in", async () => {
    API.setElements([createImageElement("a", 0, 200)]);
    await addFile("a");
    await rest();
    expect(hasOriginal("a")).toBe(false);
    // the file is there for an export or a copy
    expect(h.app.api.getFiles().a).toBeDefined();

    API.setAppState({ zoom: { value: 2 as NormalizedZoomValue } });
    await waitFor(() => expect(hasOriginal("a")).toBe(true));
  });

  it("draws the thumbnail on the scene, with no bitmap at the size on screen", async () => {
    API.setElements([createImageElement("a", 0, 200)]);
    await addFile("a");
    const context = GlobalTestState.canvas.getContext("2d") as any;
    context.drawImage.mockClear();
    API.setAppState({ scrollX: 10 });
    expect(context.drawImage.mock.calls.map(([image]: any) => image)).toEqual([
      getEntry("a")!.image,
    ]);
    expect(elementWithCanvasCache.has(h.elements[0])).toBe(false);
  });

  it("counts the pixels of the whole photo for a crop", async () => {
    API.setElements([
      {
        ...createImageElement("a", 0, 200),
        crop: {
          x: 0,
          y: 0,
          width: 1000,
          height: 750,
          naturalWidth: 4000,
          naturalHeight: 3000,
        },
      },
    ]);
    await addFile("a");
    await waitFor(() => expect(hasOriginal("a")).toBe(true));
  });

  it("waits while the photo is far from the view, and loads when a pan ends near it", async () => {
    API.setElements([createImageElement("a", FAR, 800)]);
    await addFile("a");
    await rest();
    expect(hasOriginal("a")).toBe(false);

    // less than half a view away
    API.setAppState({ scrollX: -FAR + 1400 });
    await waitFor(() => expect(hasOriginal("a")).toBe(true));
  });

  const pan = async (pixelsPerStep: number) => {
    for (let step = 0; step < 10; step++) {
      API.setAppState({ scrollX: -FAR - step * pixelsPerStep });
      await act(() => new Promise<void>((done) => setTimeout(done, 40)));
    }
  };

  it("does not load during a fast pan, but when it ends", async () => {
    API.setElements([createImageElement("a", FAR, 800)]);
    await addFile("a");
    await pan(60);
    expect(hasOriginal("a")).toBe(false);
    await waitFor(() => expect(hasOriginal("a")).toBe(true));
  });

  it("loads for a height that is larger than the thumbnail's", async () => {
    API.setElements([{ ...createImageElement("a", 0, 200), height: 240 }]);
    await addFile("a");
    await waitFor(() => expect(hasOriginal("a")).toBe(true));
  });

  it("loads for a photo that the host shows at another place", async () => {
    API.setElements([createImageElement("a", FAR, 800)]);
    await addFile("a");
    await rest();
    expect(hasOriginal("a")).toBe(false);
    act(() =>
      h.app.api.setElementRenderOverrides(
        new Map([["a", { offset: { x: -FAR, y: 0 } }]]),
      ),
    );
    await waitFor(() => expect(hasOriginal("a")).toBe(true));
  });

  it("keeps the thumbnail when the original does not load, and tries again later", async () => {
    isOriginalBroken = true;
    API.setElements([createImageElement("a", 0, 800)]);
    await addFile("a");
    const thumbnail = getEntry("a")!.image;
    await waitFor(() => expect(originals).toBe(1));
    await rest();
    API.setAppState({ scrollX: 10 });
    await rest();
    expect(getEntry("a")!.image).toBe(thumbnail);
    expect(originals).toBe(1);

    // e.g. the device is online again
    isOriginalBroken = false;
    const now = performance.now();
    vi.spyOn(performance, "now").mockReturnValue(now + 11_000);
    API.setAppState({ scrollX: 20 });
    vi.mocked(performance.now).mockReturnValue(now + 11_200);
    await waitFor(() => expect(hasOriginal("a")).toBe(true));
  });

  it("keeps the thumbnail of a PNG too when the original does not load", async () => {
    isOriginalBroken = true;
    API.setElements([createImageElement("a", 0, 800)]);
    await addFile("a", MIME_TYPES.png, LARGE, MIME_TYPES.webp);
    await waitFor(() => expect(originals).toBe(1));
    await rest();
    expect(getLoadedThumbnail(getEntry("a"))).toBeDefined();
  });

  it("tries again while the user only looks at the board", async () => {
    isOriginalBroken = true;
    API.setElements([createImageElement("a", 0, 800)]);
    await addFile("a");
    await waitFor(() => expect(originals).toBe(1));
    await rest();
    isOriginalBroken = false;
    // the clock goes on, and nothing else happens
    const { lateImages } = h.app as any;
    expect(lateImages.retryTimer).not.toBe(null);
    const now = performance.now();
    vi.spyOn(performance, "now").mockReturnValue(now + 11_000);
    lateImages.scheduleRetry(0);
    await waitFor(() => expect(hasOriginal("a")).toBe(true));
  });

  it("tries at once when the page asks for it, also when a load never ended", async () => {
    heldLoads = [];
    API.setElements([
      createImageElement("a", 0, 400),
      createImageElement("b", 500, 400),
    ]);
    await addFile("a");
    await waitFor(() => expect(originals).toBe(1));
    // "a" never ends, and "b" fails
    heldLoads = null;
    isOriginalBroken = true;
    await addFile("b");
    await waitFor(() => expect(originals).toBe(2));
    isOriginalBroken = false;
    await rest();
    expect(hasOriginal("a") || hasOriginal("b")).toBe(false);

    act(() => h.app.lateImages.retryNow());
    await waitFor(() =>
      expect(hasOriginal("a") && hasOriginal("b")).toBe(true),
    );
  });

  it("loads the originals in the view again from their files after a loss of memory", async () => {
    API.setElements([
      createImageElement("a", 0, 800),
      createImageElement("b", FAR, 800),
    ]);
    await addFile("a");
    await addFile("b");
    await waitFor(() => expect(hasOriginal("a")).toBe(true));
    API.setAppState({ scrollX: -FAR });
    await waitFor(() => expect(hasOriginal("b")).toBe(true));
    const lost = getEntry("b")!.image;
    const element = h.elements[1];
    elementWithCanvasCache.set(element, {
      element,
      canvas: document.createElement("canvas"),
    } as any);

    act(() => h.app.lateImages.reload());
    expect(hasOriginal("a") || hasOriginal("b")).toBe(false);
    expect(elementWithCanvasCache.has(element)).toBe(false);
    await waitFor(() => expect(hasOriginal("b")).toBe(true));
    expect(getEntry("b")!.image).not.toBe(lost);
    // far from the view
    expect(hasOriginal("a")).toBe(false);
  });

  it("shows the thumbnail at once after a loss of memory, and loads the original after the delay", async () => {
    API.setElements([createImageElement("a", 0, 800)]);
    await addFile("a", MIME_TYPES.png, LARGE, MIME_TYPES.webp);
    await waitFor(() => expect(hasOriginal("a")).toBe(true));
    act(() => h.app.lateImages.reload(60_000));
    expect(getLoadedThumbnail(getEntry("a"))).toBeDefined();
    // the page comes back, and the view moves
    act(() => h.app.lateImages.retryNow());
    API.setAppState({ scrollX: 10 });
    await rest();
    expect(hasOriginal("a")).toBe(false);

    // the last call counts
    act(() => h.app.lateImages.reload(600));
    await rest();
    expect(hasOriginal("a")).toBe(false);
    await waitFor(() => expect(hasOriginal("a")).toBe(true));
  });

  it("keeps the thumbnail when a load ends that a loss of memory has dropped", async () => {
    heldLoads = [];
    API.setElements([createImageElement("a", 0, 800)]);
    await addFile("a");
    await waitFor(() => expect(heldLoads).toHaveLength(1));
    act(() => h.app.lateImages.reload(60_000));
    await act(async () => heldLoads![0]());
    await rest();
    expect(hasOriginal("a")).toBe(false);
    expect(originals).toBe(1);
  });

  it("does not draw the scene again for each original that loads during a pan", async () => {
    const names = Array.from({ length: 6 }, (_, index) => `p${index}`);
    API.setElements(names.map((name) => createImageElement(name, 0, 800)));
    const held: (() => void)[] = [];
    heldLoads = held;
    for (const name of names) {
      await addFile(name);
    }
    await waitFor(() => expect(held).toHaveLength(6));
    // makes the small picture of the board that fills the edges
    await rest();
    await rest();
    const step = () =>
      act(() => {
        h.app.viewport.panBy({ x: -2, y: 0 }, { isPanStep: true });
      });
    step();
    const context = GlobalTestState.canvas.getContext("2d") as any;
    context.clearRect.mockClear();
    for (const load of held) {
      await act(async () => load());
      step();
    }
    expect(context.clearRect).not.toHaveBeenCalled();
    await waitFor(() => expect(names.every(hasOriginal)).toBe(true));
  });

  /** adds a file that gets the id "a" */
  const addAgain = async () => {
    const known = new Set(h.elements.map(({ id }) => id));
    await act(async () => {
      await h.app.api.addImageElementsToScene(
        [{ file: await API.loadFile("./fixtures/deer.png"), customData: {} }],
        500,
        300,
      );
    });
    return h.elements.find(({ id }) => !known.has(id))!;
  };

  it("gives a photo that is added again the size of the original", async () => {
    API.setElements([createImageElement("a", 0, 100)]);
    await addFile("a");
    await rest();
    expect(hasOriginal("a")).toBe(false);
    const added = await addAgain();
    expect(added).toEqual(expect.objectContaining({ fileId: "a" }));
    // half of the view
    expect(added.height).toBe(400);
    // one for its dimensions, and one to show it
    await waitFor(() => expect(originals).toBe(2));
  });

  it("loads a file that is added while the board has only its thumbnail", async () => {
    API.setElements([createImageElement("a", 0, 100)]);
    imageSize = THUMBNAIL;
    await h.app.api.addImagePlaceholder(
      "a" as FileId,
      new File(["thumbnail"], "a", { type: MIME_TYPES.jpg }),
    );
    imageSize = ORIGINAL;
    // a PNG, which does not wait
    expect((await addAgain()).height).toBe(400);
    expect(hasOriginal("a")).toBe(true);
  });

  it("has no cross-fade in the crop editor", async () => {
    API.setElements([createImageElement("a", 0, 200)]);
    await addFile("a");
    API.setAppState({ croppingElementId: "a" });
    await waitFor(() => expect(hasOriginal("a")).toBe(true));
    expect(getEntry("a")!.transitionStart).toBe(undefined);
  });

  it("does not load between two steps of a fast pan on a slow device", async () => {
    API.setElements([createImageElement("a", FAR, 800)]);
    await addFile("a");
    API.setAppState({ scrollX: -FAR + 5000 });
    await rest();
    // a frame takes longer than two looks at the view are apart
    for (let step = 0; step < 6; step++) {
      act(() => {
        h.app.viewport.panBy(
          { x: step ? -210 : -5000, y: 0 },
          { isPanStep: true },
        );
      });
      h.app.canvasLayers.addPanStep();
      await act(() => new Promise<void>((done) => setTimeout(done, 60)));
      h.app.canvasLayers.addPanStep();
      await act(() => new Promise<void>((done) => setTimeout(done, 70)));
    }
    expect(hasOriginal("a")).toBe(false);
    await waitFor(() => expect(hasOriginal("a")).toBe(true));
  });

  it("loads 6 at one time, those in the view first", async () => {
    const names = Array.from({ length: 12 }, (_, index) => `p${index}`);
    // the last ones are in the view
    API.setElements(
      names.map((name, index) =>
        createImageElement(name, index < 8 ? 1100 + index : 0, 300),
      ),
    );
    imageSize = THUMBNAIL;
    for (const name of names) {
      await h.app.api.addImagePlaceholder(
        name as FileId,
        new File(["thumbnail"], name, { type: MIME_TYPES.jpg }),
      );
    }
    imageSize = ORIGINAL;
    const held: (() => void)[] = [];
    heldLoads = held;
    act(() =>
      h.app.api.addFiles(
        names.map((name) => ({
          id: name as FileId,
          fileName: name,
          mimeType: MIME_TYPES.jpg,
          blob: new Blob([name], { type: MIME_TYPES.jpg }),
          created: 1,
        })),
      ),
    );
    await waitFor(() => expect(held).toHaveLength(6));
    await rest();
    expect(held).toHaveLength(6);

    await act(async () => held.splice(0).forEach((load) => load()));
    await waitFor(() => expect(names.filter(hasOriginal)).toHaveLength(6));
    expect(names.filter(hasOriginal)).toEqual(
      expect.arrayContaining(["p8", "p9", "p10", "p11"]),
    );
    await waitFor(() => expect(held).toHaveLength(6));
    held.forEach((load) => load());
    await waitFor(() => expect(names.every(hasOriginal)).toBe(true));
  });

  it("starts no more loads while the view zooms", async () => {
    const names = Array.from({ length: 12 }, (_, index) => `p${index}`);
    API.setElements(names.map((name) => createImageElement(name, 0, 800)));
    imageSize = THUMBNAIL;
    for (const name of names) {
      await h.app.api.addImagePlaceholder(
        name as FileId,
        new File(["thumbnail"], name, { type: MIME_TYPES.jpg }),
      );
    }
    imageSize = ORIGINAL;
    const held: (() => void)[] = [];
    heldLoads = held;
    act(() =>
      h.app.api.addFiles(
        names.map((name) => ({
          id: name as FileId,
          fileName: name,
          mimeType: MIME_TYPES.jpg,
          blob: new Blob([name], { type: MIME_TYPES.jpg }),
          created: 1,
        })),
      ),
    );
    await waitFor(() => expect(held).toHaveLength(6));

    // as a pinch in Safari on a Mac, which does not say that it is a zoom
    for (let step = 1; step <= 10; step++) {
      API.setAppState({
        zoom: { value: (1 + step / 100) as NormalizedZoomValue },
      });
      if (step === 5) {
        await act(async () => held[0]());
      }
      await act(() => new Promise<void>((done) => setTimeout(done, 30)));
      expect(held).toHaveLength(6);
    }
    await waitFor(() => expect(held).toHaveLength(7));
  });

  it("goes on in a new owner window when loads of the last one never end", async () => {
    heldLoads = [];
    API.setElements([createImageElement("a", 0, 800)]);
    await addFile("a");
    await waitFor(() => expect(originals).toBe(1));
    heldLoads = null;
    const popOut = Object.create(window, {
      setTimeout: { value: window.setTimeout.bind(window) },
      clearTimeout: { value: window.clearTimeout.bind(window) },
      devicePixelRatio: { value: 1 },
    });
    vi.spyOn(h.app, "ownerWindow", "get").mockReturnValue(popOut);
    API.setAppState({ scrollX: 10 });
    await waitFor(() => expect(hasOriginal("a")).toBe(true));
  });

  it("loads during a slow pan", async () => {
    API.setElements([createImageElement("a", FAR, 800)]);
    await addFile("a");
    await pan(1);
    expect(hasOriginal("a")).toBe(true);
  });

  it("loads for the crop editor at any size", async () => {
    API.setElements([createImageElement("a", 0, 200)]);
    await addFile("a");
    API.setAppState({ croppingElementId: "a" });
    await waitFor(() => expect(hasOriginal("a")).toBe(true));
  });

  it.each([
    [MIME_TYPES.png, MIME_TYPES.webp],
    [MIME_TYPES.png, MIME_TYPES.png],
    [MIME_TYPES.webp, MIME_TYPES.webp],
  ])(
    "waits for a file of type %s whose thumbnail is of type %s, which keeps the transparency",
    async (mimeType, thumbnailType) => {
      API.setElements([createImageElement("a", 0, 200)]);
      await addFile("a", mimeType, LARGE, thumbnailType);
      await rest();
      expect(hasOriginal("a")).toBe(false);

      API.setAppState({ zoom: { value: 2 as NormalizedZoomValue } });
      await waitFor(() => expect(hasOriginal("a")).toBe(true));
    },
  );

  it("loads a small PNG at once: its thumbnail is less sharp", async () => {
    API.setElements([createImageElement("a", 0, 200)]);
    await addFile("a", MIME_TYPES.png, "a", MIME_TYPES.webp);
    await waitFor(() => expect(hasOriginal("a")).toBe(true));
  });

  it("lets a PNG wait when Safari has lost its file and gives 0 as its size", async () => {
    vi.spyOn(Blob.prototype, "size", "get").mockReturnValue(0);
    API.setElements([createImageElement("a", 0, 200)]);
    await addFile("a", MIME_TYPES.png, LARGE, MIME_TYPES.webp);
    await rest();
    expect(hasOriginal("a")).toBe(false);
  });

  it("tries a file of an unknown type once, and not again and again", async () => {
    API.setElements([createImageElement("a", 0, 800)]);
    const reads = vi.spyOn(h.app.imageCache, "set");
    await addFile("a", MIME_TYPES.binary as any, LARGE, MIME_TYPES.webp);
    await rest();
    expect(reads.mock.calls.length).toBeLessThan(5);
    expect(getLoadedThumbnail(getEntry("a"))).toBeDefined();
  });

  it("loads a GIF at once, also when its thumbnail keeps the transparency", async () => {
    API.setElements([createImageElement("a", 0, 200)]);
    await addFile("a", MIME_TYPES.gif, "a", MIME_TYPES.webp);
    await waitFor(() => expect(originals).toBe(1));
  });

  it.each([MIME_TYPES.gif, MIME_TYPES.svg, MIME_TYPES.png, MIME_TYPES.webp])(
    "loads at once for %s, at any size and place",
    async (mimeType) => {
      API.setElements([createImageElement("a", FAR, 200)]);
      await addFile("a", mimeType, "<svg xmlns='http://www.w3.org/2000/svg'/>");
      await waitFor(() => expect(originals).toBe(1));
      // and only once
      await rest();
      expect(originals).toBe(1);
    },
  );

  it("loads once", async () => {
    API.setElements([createImageElement("a", 0, 800)]);
    await addFile("a");
    API.setAppState({ scrollX: -10 });
    await waitFor(() => expect(hasOriginal("a")).toBe(true));
    API.setAppState({ scrollX: 0 });
    await rest();
    expect(originals).toBe(1);
  });

  it("is in an export while the canvas shows the thumbnail", async () => {
    API.setElements([createImageElement("a", 0, 200)]);
    await addFile("a");
    const createObjectURL = vi.spyOn(URL, "createObjectURL");
    await exportToCanvas({
      elements: h.app.scene.getNonDeletedElements(),
      files: h.app.api.getFiles(),
    });
    expect(hasOriginal("a")).toBe(false);
    const blobs = createObjectURL.mock.calls.map(([blob]) => blob as Blob);
    expect(blobs).toContain(h.app.api.getFiles().a.blob);
  });

  describe("when the loaded originals take too much", () => {
    /** 100 MB each, 2 views apart */
    const NAMES = ["a", "b", "c", "d"];
    const goTo = async (name: string) => {
      API.setAppState({ scrollX: -NAMES.indexOf(name) * 3000 });
      await waitFor(() => expect(hasOriginal(name)).toBe(true));
      await rest();
    };
    const loaded = () => NAMES.filter(hasOriginal);

    beforeEach(async () => {
      // two of them fit after a trim, and three before it
      expect(MAX_ORIGINAL_BYTES).toBe(300_000_000);
      vi.spyOn(Blob.prototype, "size", "get").mockReturnValue(100_000_000);
      API.setElements(
        NAMES.map((name, index) => createImageElement(name, index * 3000, 800)),
      );
      for (const name of NAMES) {
        await addFile(name);
      }
    });

    it("goes back to the thumbnail for the photos that were near the view the longest ago", async () => {
      const thumbnail = getEntry("c")!.image;
      await goTo("a");
      await goTo("b");
      await goTo("c");
      expect(loaded()).toEqual(["a", "b", "c"]);
      await goTo("a");
      await goTo("d");
      expect(loaded()).toEqual(["a", "d"]);

      // the file is still there, and the photo loads again
      expect(h.app.api.getFiles().b).toBeDefined();
      await goTo("b");
      expect(loaded()).toContain("b");
      expect(getEntry("c")!.image).toBe(thumbnail);
    });

    it("keeps a photo in the crop editor, but not those that are only selected", async () => {
      API.setAppState({
        selectedElementIds: Object.fromEntries(
          NAMES.map((name) => [name, true as const]),
        ),
      });
      await goTo("a");
      API.setAppState({ croppingElementId: "a" });
      await goTo("b");
      await goTo("c");
      await goTo("d");
      expect(loaded()).toEqual(["a", "d"]);
    });

    it("keeps a photo that came back into the view just before a load ends", async () => {
      await goTo("a");
      await goTo("b");
      await goTo("c");
      const held: (() => void)[] = [];
      heldLoads = held;
      API.setAppState({ scrollX: -3 * 3000 });
      await waitFor(() => expect(held).toHaveLength(1));
      // The others went before the load of "d". The last step is a slow one.
      expect(loaded()).toEqual(["c"]);
      API.setAppState({ scrollX: -2 * 3000 - 10 });
      API.setAppState({ scrollX: -2 * 3000 });
      await act(async () => held[0]());
      expect(loaded()).toEqual(["c", "d"]);
      await rest();
      expect(loaded()).toContain("c");
    });

    it("still counts them after a change of the owner window", async () => {
      await goTo("a");
      await goTo("b");
      const popOut = Object.create(window, {
        setTimeout: { value: window.setTimeout.bind(window) },
        clearTimeout: { value: window.clearTimeout.bind(window) },
        devicePixelRatio: { value: 1 },
      });
      vi.spyOn(h.app, "ownerWindow", "get").mockReturnValue(popOut);
      await goTo("c");
      await goTo("d");
      expect(loaded()).toEqual(["c", "d"]);
    });

    describe("and all are in the view", () => {
      const setWidths = (...widths: number[]) =>
        API.setElements(
          widths.map((width, index) =>
            createImageElement(NAMES[index], index * 3000, width),
          ),
        );

      beforeEach(async () => {
        // "a" can have its original already, but gives way: 800 * 1.25 < 1100
        setWidths(800, 1100, 1200, 1700);
        API.setAppState({
          zoom: { value: 0.33 as NormalizedZoomValue },
          width: 4000,
        });
        await waitFor(() => expect(loaded()).toEqual(["b", "c", "d"]));
      });

      it("loads only those that fit, the least sharp first", async () => {
        const before = originals;
        API.setAppState({ scrollX: 5 });
        await rest();
        expect(loaded()).toEqual(["b", "c", "d"]);
        // "a" does not load, also not for a moment
        expect(originals).toBe(before);
      });

      it("swaps them only for a photo that is much less sharp", async () => {
        setWidths(1300, 1100, 1200, 1700);
        await rest();
        expect(loaded()).toEqual(["b", "c", "d"]);
        setWidths(2800, 1100, 1200, 1700);
        await waitFor(() => expect(loaded()).toContain("a"));
        await rest();
        expect(loaded()).toContain("d");
        expect(loaded()).not.toContain("b");
      });

      it("draws those again that go back to their thumbnail in the view", async () => {
        setWidths(2800, 1100, 1200, 1700);
        const element = h.elements[1];
        elementWithCanvasCache.set(element, {
          element,
          canvas: document.createElement("canvas"),
        } as any);
        const onUpdate = vi.fn();
        h.app.imagePlaceholderUpdateEmitter.on(onUpdate);
        await waitFor(() => expect(hasOriginal("b")).toBe(false));
        expect(onUpdate).toHaveBeenCalled();
        expect(elementWithCanvasCache.has(element)).toBe(false);
      });
    });

    describe("and one of them has a problem", () => {
      /** "a" to "c" fill the limit, and "d" is needed more */
      const showAll = async (...names: string[]) => {
        API.setElements(
          names.map((name) =>
            createImageElement(
              name,
              NAMES.indexOf(name) * 3000,
              name === "d" ? 1600 : 900,
            ),
          ),
        );
        API.setAppState({
          zoom: { value: 0.33 as NormalizedZoomValue },
          width: 4000,
        });
      };
      const lookAgain = async () => {
        act(() => h.app.lateImages.schedule());
        await rest();
      };

      it("does not load a photo of unknown size again and again", async () => {
        vi.spyOn(Blob.prototype, "size", "get").mockReturnValue(0);
        // 98 MB each: the first guess is that the fourth one fits
        imageSize = { width: 10_000, height: 9_800 };
        // the mock counts only loads at the usual size
        const loads = vi.spyOn(h.app.renderEnvironment, "createImage");
        await showAll(...NAMES);
        await waitFor(() => expect(loaded().length).toBeGreaterThan(2));
        await rest();
        await lookAgain();
        const { length } = loads.mock.calls;
        const names = loaded();
        for (let look = 0; look < 4; look++) {
          await lookAgain();
        }
        expect(loads).toHaveBeenCalledTimes(length);
        expect(loaded()).toEqual(names);
      });

      it("keeps the others sharp while a file that is gone is tried again", async () => {
        await showAll("a", "b", "c");
        await waitFor(() => expect(loaded()).toEqual(["a", "b", "c"]));
        const held: (() => void)[] = [];
        heldLoads = held;
        isOriginalBroken = true;
        await showAll(...NAMES);
        await waitFor(() => expect(held).toHaveLength(1));
        // only "d" is broken
        isOriginalBroken = false;
        heldLoads = null;
        await act(async () => held[0]());
        await waitFor(() => expect(loaded()).toEqual(["a", "b", "c"]));

        const images = NAMES.map((name) => getEntry(name)!.image);
        const before = originals;
        isOriginalBroken = true;
        for (let retry = 1; retry <= 3; retry++) {
          const now = performance.now() + 1_000_000;
          vi.spyOn(performance, "now").mockReturnValue(now);
          await lookAgain();
          expect(originals).toBe(before + retry);
          expect(NAMES.map((name) => getEntry(name)!.image)).toEqual(images);
        }
      });

      it("gives the place of a load that does not end to another photo", async () => {
        const held: (() => void)[] = [];
        heldLoads = held;
        await showAll("b", "c", "d");
        await waitFor(() => expect(held).toHaveLength(3));
        heldLoads = null;
        await showAll(...NAMES);
        await rest();
        expect(loaded()).toEqual([]);
        // no other reason to look again than the time
        await waitFor(() => expect(loaded()).toEqual(["a"]), { timeout: 5000 });
        await act(async () => held.forEach((load) => load()));
        await rest();
        expect(loaded()).toHaveLength(3);
        expect(loaded()).toContain("d");
      });
    });

    it("gives a photo that is added again its size, also when it goes back at once", async () => {
      await goTo("b");
      await goTo("c");
      await goTo("d");
      // all but "a" are near the view now, and "a" is on no element
      API.setElements(
        ["b", "c", "d"].map((name) => createImageElement(name, 0, 800)),
      );
      API.setAppState({ scrollX: 0 });
      await rest();
      expect(loaded()).toEqual(["b", "c", "d"]);
      expect((await addAgain()).height).toBe(400);
    });

    it("lets go of photos too when Safari has lost their files and gives 0 as their size", async () => {
      vi.spyOn(Blob.prototype, "size", "get").mockReturnValue(0);
      // counted from the pixels, so 100 MB each again
      imageSize = { width: 10_000, height: 10_000 };
      await goTo("a");
      await goTo("b");
      await goTo("c");
      await goTo("d");
      // the size of "d" was not known before its load
      expect(loaded()).toEqual(["b", "c", "d"]);
    });

    it("frees the bitmap of the photo", async () => {
      await goTo("a");
      const element = h.elements[0];
      const canvas = document.createElement("canvas");
      canvas.width = 800;
      canvas.height = 600;
      elementWithCanvasCache.set(element, { element, canvas } as any);
      await goTo("b");
      await goTo("c");
      await goTo("d");
      expect(hasOriginal("a")).toBe(false);
      expect(elementWithCanvasCache.has(element)).toBe(false);
      await waitFor(() => expect(canvas.width).toBe(0));
    });
  });
});

describe("medium copy of a photo", () => {
  const COPY_BLOB = new Blob(["copy"], { type: MIME_TYPES.webp });
  const read = vi.fn<(file: BinaryFileData) => Promise<Blob | null>>();
  const mediumImages = { maxSide: 1600, read };

  const giveCopy = async () => {
    imageSize = COPY;
    return COPY_BLOB;
  };
  const giveNothing = async () => {
    imageSize = ORIGINAL;
    return null;
  };
  /** the width of the picture on the canvas: 250, 1600 or 4000 */
  const getWidth = (name: string) => {
    const image = getEntry(name)?.image;
    return image instanceof HTMLImageElement ? image.naturalWidth : null;
  };
  const zoomTo = (value: number) => {
    imageSize = ORIGINAL;
    API.setAppState({ zoom: { value: value as NormalizedZoomValue } });
  };

  beforeEach(async () => {
    FakeImageWorker.install();
    mockImageLoads();
    await render(<Excalidraw mediumImages={mediumImages} />);
    originals = 0;
    isOriginalBroken = false;
    heldLoads = null;
    read.mockReset().mockImplementation(giveCopy);
    API.setAppState({ width: 1000, height: 800, scrollX: 0, scrollY: 0 });
  });

  afterEach(() => {
    unmountComponent();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("takes the place of the original while it has enough pixels", async () => {
    API.setElements([createImageElement("a", 0, 200)]);
    await addFile("a");
    await rest();
    // the thumbnail is enough
    expect(read).not.toHaveBeenCalled();

    zoomTo(4);
    await waitFor(() => expect(getWidth("a")).toBe(1600));
    expect(read.mock.calls).toEqual([[h.app.api.getFiles().a]]);
    // a worker decodes this one
    expect(getEntry("a")!.blob!.size).toBe(COPY_BLOB.size);
    await rest();
    expect(read).toHaveBeenCalledTimes(1);
    expect(originals).toBe(0);
  });

  it("gives way to the original when a zoom needs more, and is drawn until then", async () => {
    API.setElements([createImageElement("a", 0, 800)]);
    await addFile("a");
    await waitFor(() => expect(getWidth("a")).toBe(1600));
    const copy = getEntry("a")!.image;

    const held: (() => void)[] = [];
    heldLoads = held;
    zoomTo(3);
    await waitFor(() => expect(held).toHaveLength(1));
    expect(getEntry("a")!.image).toBe(copy);
    await act(async () => held[0]());
    await waitFor(() => expect(getWidth("a")).toBe(4000));
    expect(getEntry("a")!.placeholderImage ?? copy).toBe(copy);
    expect(read).toHaveBeenCalledTimes(1);

    // the original stays
    zoomTo(1);
    await rest();
    expect(getWidth("a")).toBe(4000);
    expect(read).toHaveBeenCalledTimes(1);

    // and it goes back to the thumbnail, not to the copy
    act(() => (h.app.lateImages as any).trim(new Set(), 0));
    expect(getWidth("a")).toBe(250);
  });

  it("stays when the original does not load", async () => {
    API.setElements([createImageElement("a", 0, 800)]);
    await addFile("a");
    await waitFor(() => expect(getWidth("a")).toBe(1600));
    isOriginalBroken = true;
    zoomTo(3);
    await waitFor(() => expect(originals).toBe(1));
    await rest();
    expect(getWidth("a")).toBe(1600);
  });

  it("is there after a zoom out when the original did not load", async () => {
    isOriginalBroken = true;
    API.setElements([createImageElement("a", 0, 2400)]);
    await addFile("a");
    await waitFor(() => expect(originals).toBe(1));
    await rest();
    expect(getWidth("a")).toBe(250);
    zoomTo(0.5);
    await waitFor(() => expect(getWidth("a")).toBe(1600));
  });

  it("is there for the smaller one of two elements when the original did not load", async () => {
    isOriginalBroken = true;
    API.setElements([createImageElement("a", 0, 1700)]);
    await addFile("a");
    await waitFor(() => expect(originals).toBe(1));
    API.setElements([
      { ...createImageElement("a", 0, 400), id: "a2" },
      createImageElement("a", 0, 1700),
    ]);
    await waitFor(() => expect(getWidth("a")).toBe(1600));
  });

  it("goes back to the thumbnail, also while its original loads", async () => {
    API.setElements([createImageElement("a", 0, 800)]);
    await addFile("a");
    await waitFor(() => expect(getWidth("a")).toBe(1600));
    const held: (() => void)[] = [];
    heldLoads = held;
    zoomTo(3);
    await waitFor(() => expect(held).toHaveLength(1));
    const trim = () => act(() => (h.app.lateImages as any).trim(new Set(), 0));
    trim();
    expect(getWidth("a")).toBe(250);
    await act(async () => held[0]());
    await waitFor(() => expect(getWidth("a")).toBe(4000));
    trim();
    expect(getWidth("a")).toBe(250);
  });

  it("is not asked for when the photo is larger on screen", async () => {
    API.setElements([createImageElement("a", 0, 1700)]);
    await addFile("a");
    await waitFor(() => expect(getWidth("a")).toBe(4000));
    expect(read).not.toHaveBeenCalled();
  });

  it("is not enough when another element with the file is larger", async () => {
    API.setElements([
      createImageElement("a", 0, 1700),
      { ...createImageElement("a", 0, 400), id: "a2" },
    ]);
    await addFile("a");
    await waitFor(() => expect(getWidth("a")).toBe(4000));
    expect(read).not.toHaveBeenCalled();
  });

  it.each([
    ["the host has none", giveNothing],
    [
      "the host fails",
      async () => {
        imageSize = ORIGINAL;
        throw new Error("cannot read");
      },
    ],
  ])("is the original when %s", async (_, answer) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    read.mockImplementation(answer);
    API.setElements([createImageElement("a", 0, 800)]);
    await addFile("a");
    await waitFor(() => expect(getWidth("a")).toBe(4000));
    await rest();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("is the original when the copy cannot be opened", async () => {
    read.mockImplementation(async () => {
      imageSize = BROKEN_COPY;
      return COPY_BLOB;
    });
    API.setElements([createImageElement("a", 0, 800)]);
    await addFile("a");
    await waitFor(() => expect(getWidth("a")).toBe(4000));
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("counts the pixels of the whole photo for a crop, and does not move the picture", async () => {
    // the editor draws the image itself, not a bitmap of a worker
    FakeImageWorker.failsToStart = true;
    const crop = {
      x: 1000,
      y: 300,
      width: 1000,
      height: 750,
      naturalWidth: 4000,
      naturalHeight: 3000,
    };
    // the whole photo is 1600 px wide
    API.setElements([{ ...createImageElement("a", 0, 400), crop }]);
    await addFile("a");
    await waitFor(() => expect(getWidth("a")).toBe(1600));
    await rest();
    // the crop in the pixels of the copy, drawn at the size of the element
    expect(
      vi
        .mocked(HTMLCanvasElement.prototype.getContext)
        .mock.results.flatMap(
          ({ value }) => (value as any)?.drawImage?.mock?.calls ?? [],
        )
        .filter(([image]) => image === getEntry("a")!.image)
        .map((args) => args.slice(1)),
    ).toContainEqual([400, 120, 400, 300, 0, 0, 400, 300]);

    // and 1640 px
    API.setElements([{ ...createImageElement("a", 0, 410), crop }]);
    imageSize = ORIGINAL;
    await waitFor(() => expect(getWidth("a")).toBe(4000));
  });

  it("is the original in the crop editor", async () => {
    API.setElements([createImageElement("a", 0, 800)]);
    await addFile("a");
    await waitFor(() => expect(getWidth("a")).toBe(1600));
    imageSize = ORIGINAL;
    API.setAppState({ croppingElementId: "a" });
    await waitFor(() => expect(getWidth("a")).toBe(4000));
  });

  it("is never in an export or in the files", async () => {
    API.setElements([createImageElement("a", 0, 800)]);
    await addFile("a");
    const file = h.app.api.getFiles().a;
    await waitFor(() => expect(getWidth("a")).toBe(1600));
    expect(h.app.api.getFiles().a).toBe(file);
    const createObjectURL = vi.spyOn(URL, "createObjectURL");
    await exportToCanvas({
      elements: h.app.scene.getNonDeletedElements(),
      files: h.app.api.getFiles(),
    });
    const blobs = createObjectURL.mock.calls.map(([blob]) => blob as Blob);
    expect(blobs).toContain(file.blob);
    expect(blobs.map(({ type }) => type)).not.toContain(COPY_BLOB.type);
  });

  it("is dropped when the file is replaced while the host reads it", async () => {
    let answer = (_: Blob | null) => {};
    read.mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve)),
    );
    API.setElements([createImageElement("a", 0, 800)]);
    await addFile("a");
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    const file = { ...h.app.files.a, version: 2 };
    h.app.files = { ...h.app.files, a: file };
    await act(async () => answer(new Blob(["old"])));
    await waitFor(() => expect(getWidth("a")).toBe(1600));
    expect(read.mock.calls[1]).toEqual([file]);
    expect(getEntry("a")!.blob!.size).toBe(COPY_BLOB.size);
  });

  it("makes no image when the editor closes while the host reads it", async () => {
    let answer = (_: Blob | null) => {};
    read.mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve)),
    );
    API.setElements([createImageElement("a", 0, 800)]);
    await addFile("a");
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    unmountComponent();
    const createObjectURL = vi.spyOn(URL, "createObjectURL");
    answer(COPY_BLOB);
    await rest();
    const blobs = createObjectURL.mock.calls.map(([blob]) => blob as Blob);
    expect(blobs.map(({ type }) => type)).not.toContain(COPY_BLOB.type);
  });

  describe("of files that are too large together", () => {
    const NAMES = ["a", "b", "c", "d"];
    const getWidths = () => NAMES.map(getWidth);

    beforeEach(() => {
      // 90 MB for each original: three fit
      vi.spyOn(Blob.prototype, "size", "get").mockImplementation(function (
        this: Blob,
      ) {
        return this.type === MIME_TYPES.jpg ? 90_000_000 : 100_000;
      });
      API.setElements(
        NAMES.map((name, index) => createImageElement(name, index * 1000, 900)),
      );
      zoomTo(0.4);
      API.setAppState({ width: 4000 });
    });

    it("fits for all of them", async () => {
      for (const name of NAMES) {
        await addFile(name);
      }
      await waitFor(() =>
        expect(getWidths()).toEqual([1600, 1600, 1600, 1600]),
      );
      expect(originals).toBe(0);
    });

    it("loads only the originals that fit when there are no copies, and asks again later", async () => {
      read.mockImplementation(giveNothing);
      for (const name of NAMES) {
        await addFile(name);
      }
      const isLoaded = (width: number | null) => width === 4000;
      await waitFor(() => expect(getWidths().filter(isLoaded)).toHaveLength(3));
      await rest();
      const soft = NAMES.find((name) => getWidth(name) === 250)!;

      // the host has made one meanwhile
      read.mockImplementation(giveCopy);
      const now = performance.now();
      vi.spyOn(performance, "now").mockReturnValue(now + 11_000);
      API.setAppState({ scrollX: 20 });
      vi.mocked(performance.now).mockReturnValue(now + 11_200);
      await waitFor(() => expect(getWidth(soft)).toBe(1600));
      expect(getWidths().filter(isLoaded)).toHaveLength(3);
    });
  });
});
