import { vi } from "vitest";

import {
  ImageWorkerLimit,
  imageWorkerLimit,
} from "../renderer/imageWorkerLimit";
import {
  getReductionLevel,
  getReductionSteps,
  REDUCED_IMAGE_WORKER_SOURCE,
  REDUCED_IMAGES_MAX_BYTES,
  ReducedImages,
} from "../renderer/reducedImages";

import {
  createLoadedImage,
  FakeImageWorker,
  getJobNames,
  mockTurnedPhoto,
} from "./helpers/fakeImageWorker";

import type { ReducedImageRequest } from "../renderer/reducedImages";

const device = vi.hoisted(() => ({
  isAndroid: false,
  isIOS: false,
  isChrome: true,
}));

vi.mock("@excalidraw/common", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@excalidraw/common")>()),
  get isAndroid() {
    return device.isAndroid;
  },
  get isIOS() {
    return device.isIOS;
  },
  get isChrome() {
    return device.isChrome;
  },
}));

const size = (width: number, height: number) => ({ width, height });

describe("reduced image level", () => {
  it.each([
    [size(4000, 3000), size(4000, 3000), 0],
    [size(4000, 3000), size(2001, 1501), 0],
    [size(4000, 3000), size(2000, 1500), 1],
    [size(4000, 3000), size(999, 749), 2],
    // rounds up: 3001 / 2 = 1500.5
    [size(3001, 2001), size(1501, 1001), 1],
    // upscaled
    [size(100, 100), size(4000, 4000), 0],
    // a stretched image: the side that needs more pixels decides
    [size(4000, 3000), size(500, 3000), 0],
    // ends for an image that is not visible at all
    [size(4, 1), size(0, 0), 2],
  ])("of %o for %o device pixels is %i", (natural, target, level) => {
    expect(getReductionLevel(natural, target)).toBe(level);
  });

  it("resizes once when the size halves evenly, else twice", () => {
    expect(getReductionSteps(size(3001, 2003), 0)).toEqual([{}]);
    expect(getReductionSteps(size(4000, 3000), 2)).toEqual([
      { size: size(1000, 750), quality: "medium" },
    ]);
    expect(getReductionSteps(size(3001, 2003), 1)).toEqual([
      {},
      { size: size(1501, 1002), quality: "low" },
    ]);
    expect(getReductionSteps(size(3001, 2003), 3)).toEqual([
      { size: size(750, 500), quality: "medium" },
      { size: size(376, 251), quality: "low" },
    ]);
  });
});

describe("reduced image worker", () => {
  const run = async (
    data: { blob: Blob; steps: readonly unknown[]; checks?: unknown[] },
    decode: (source: unknown) => void = () => {},
  ) => {
    const scope = {
      postMessage: vi.fn(),
      onmessage: async (_: { data: unknown }) => {},
    };
    const bitmaps: { close: () => void }[] = [];
    const createImageBitmap = vi.fn(async (...args: unknown[]) => {
      decode(args[0]);
      bitmaps.push({ close: vi.fn() });
      return bitmaps[bitmaps.length - 1];
    });
    // eslint-disable-next-line no-new-func
    new Function("self", "createImageBitmap", REDUCED_IMAGE_WORKER_SOURCE)(
      scope,
      createImageBitmap,
    );
    await scope.onmessage({ data });
    return { scope, createImageBitmap, bitmaps };
  };

  it("decodes the file and does each resize on the last result", async () => {
    const blob = new Blob(["pixels"]);
    const { scope, createImageBitmap, bitmaps } = await run({
      blob,
      steps: getReductionSteps(size(3001, 2003), 1),
    });
    expect(createImageBitmap.mock.calls).toEqual([
      [blob, {}],
      [
        bitmaps[0],
        { resizeWidth: 1501, resizeHeight: 1002, resizeQuality: "low" },
      ],
    ]);
    expect(bitmaps[0].close).toHaveBeenCalled();
    expect(scope.postMessage).toHaveBeenCalledWith({ bitmap: bitmaps[1] }, [
      bitmaps[1],
    ]);
  });

  it("decodes the checks after the file", async () => {
    const [file, check] = [new Blob(["pixels"]), new Blob(["check"])];
    const { scope, createImageBitmap, bitmaps } = await run({
      blob: file,
      steps: [{}],
      checks: [{ blob: check, steps: [{}] }],
    });
    expect(createImageBitmap.mock.calls.map(([source]) => source)).toEqual([
      file,
      check,
    ]);
    expect(scope.postMessage).toHaveBeenCalledWith(
      { bitmap: bitmaps[0], checks: [bitmaps[1]] },
      bitmaps,
    );
  });

  it("keeps the file when a check fails", async () => {
    const check = new Blob(["check"]);
    const { scope, bitmaps } = await run(
      {
        blob: new Blob(["pixels"]),
        steps: [{}],
        checks: [{ blob: check, steps: [{}] }],
      },
      (source) => {
        if (source === check) {
          throw new Error("no image");
        }
      },
    );
    expect(scope.postMessage).toHaveBeenCalledWith(
      { bitmap: bitmaps[0], checks: [] },
      [bitmaps[0]],
    );
  });

  it("reports a file that it cannot decode", async () => {
    const { scope } = await run({ blob: new Blob([]), steps: [{}] }, () => {
      throw new Error("no image");
    });
    expect(scope.postMessage).toHaveBeenCalledWith({
      error: "Error: no image",
    });
  });
});

describe("reduced images", () => {
  const onSettled = vi.fn();
  const isOneByOne = vi.fn(() => false);
  let images: ReducedImages;

  const request = (
    name: string,
    { width, height }: { width?: number; height?: number } = {},
  ): ReducedImageRequest => ({
    key: name,
    image: createLoadedImage(width, height),
    blob: new File([], name),
    steps: [{}],
  });
  beforeEach(() => {
    Object.assign(device, { isAndroid: false, isIOS: false, isChrome: true });
    FakeImageWorker.install();
    onSettled.mockClear();
    isOneByOne.mockReturnValue(false);
    // it lives as long as the page
    Object.assign(imageWorkerLimit, new ImageWorkerLimit());
    images = new ReducedImages({ window, isOneByOne, onSettled });
  });

  afterEach(() => {
    images.destroy();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("decodes three at a time, in order", () => {
    images.request(["a", "b", "c", "d"].map((name) => request(name)));
    expect(getJobNames()).toEqual(["a", "b", "c"]);

    const copy = FakeImageWorker.busy[1].finish();
    expect(onSettled).toHaveBeenCalledWith("b");
    expect(images.get("b")).toBe(copy);
    expect(getJobNames()).toEqual(["a", "c", "d"]);
  });

  it("drops the waiting jobs for a new request, and starts none twice", () => {
    images.request(["a", "b", "c", "d"].map((name) => request(name)));
    images.request(["b", "x", "x"].map((name) => request(name)));
    FakeImageWorker.busy[0].finish();
    FakeImageWorker.busy[0].finish();
    expect(getJobNames()).toEqual(["c", "x"]);
  });

  it("stops each worker after its job, to free its memory", () => {
    images.request(["a", "b"].map((name) => request(name)));
    const [first, second] = FakeImageWorker.busy;
    first.finish();
    expect(first.terminate).toHaveBeenCalled();
    expect(second.terminate).not.toHaveBeenCalled();
    expect(images.has("a")).toBe(true);
  });

  describe("number of workers", () => {
    const NAMES = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"];
    /** the page opens on this device */
    const open = (os: "isAndroid" | "isIOS" | null) => {
      Object.assign(device, { isAndroid: false, isIOS: false });
      if (os) {
        device[os] = true;
      }
      Object.assign(imageWorkerLimit, new ImageWorkerLimit());
    };
    let now = 0;
    let nextFrame: (() => void) | null = null;

    beforeEach(() => {
      open("isAndroid");
      now = 0;
      nextFrame = null;
      vi.spyOn(window, "requestAnimationFrame").mockImplementation(
        (callback) => {
          nextFrame = () => callback(now);
          return 1;
        },
      );
      vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {
        nextFrame = null;
      });
    });

    const requestAll = () => images.request(NAMES.map((name) => request(name)));

    const finishAll = () => {
      while (FakeImageWorker.busy.length) {
        FakeImageWorker.busy[0].finish();
      }
    };

    const runFrame = () => {
      const run = nextFrame;
      nextFrame = null;
      run?.();
    };

    /** a zoom while the workers decode, which are done before its last frame */
    const zoom = (frames: number[], pause = 1000) => {
      now += pause;
      images.request([]);
      images.watchZoom();
      runFrame();
      frames.forEach((duration, index) => {
        if (index === frames.length - 1) {
          finishAll();
        }
        now += duration;
        images.watchZoom();
        runFrame();
      });
      images.ignoreFrames();
    };
    const SMOOTH = Array(8).fill(17);
    const JERKY = [17, 17, 50, 17, 17, 17, 17, 17];

    /** how many are decoded at the same time now */
    const getWorkerCount = () => {
      images.destroy();
      requestAll();
      return FakeImageWorker.busy.length;
    };

    it.each(["isAndroid", "isIOS"] as const)(
      "starts with two at a time: %s",
      (os) => {
        open(os);
        // says nothing about how fast it is
        vi.stubGlobal("navigator", {
          ...window.navigator,
          deviceMemory: 8,
          hardwareConcurrency: 8,
        });
        expect(getWorkerCount()).toBe(2);
      },
    );

    it("decodes one more after each smooth zoom, up to four", () => {
      const counts = [];
      for (let index = 0; index < 4; index++) {
        counts.push(getWorkerCount());
        zoom(SMOOTH);
      }
      expect(counts).toEqual([2, 3, 4, 4]);
    });

    it("starts with three on a computer, and goes up to eight", () => {
      open(null);
      const counts = [];
      for (let index = 0; index < 7; index++) {
        counts.push(getWorkerCount());
        zoom(SMOOTH);
      }
      expect(counts).toEqual([3, 4, 5, 6, 7, 8, 8]);
    });

    it("never goes below three on a computer", () => {
      open(null);
      getWorkerCount();
      zoom(JERKY);
      expect(getWorkerCount()).toBe(3);
    });

    it("limits the memory of very large photos on a computer", () => {
      open(null);
      // 432 MB each
      images.request(
        ["a", "b"].map((name) => request(name, size(12_000, 9_000))),
      );
      expect(getJobNames()).toEqual(["a"]);

      images.destroy();
      // 60 megapixels, 230 MB each
      images.request(NAMES.map((name) => request(name, size(9000, 6700))));
      expect(getJobNames()).toEqual(["a", "b", "c"]);
    });

    it("goes back after a jerky zoom, and does not try that number again", () => {
      const counts = [];
      for (const frames of [SMOOTH, SMOOTH, JERKY, SMOOTH, JERKY, SMOOTH]) {
        counts.push(getWorkerCount());
        zoom(frames);
      }
      expect(counts).toEqual([2, 3, 4, 3, 3, 2]);
      expect(getWorkerCount()).toBe(2);
    });

    it("notices that the last result makes a frame long", () => {
      getWorkerCount();
      zoom(SMOOTH);
      getWorkerCount();
      zoom([...SMOOTH, 50]);
      expect(getWorkerCount()).toBe(2);
    });

    it.each([
      // one frame of a 60 Hz screen is missing
      [33.4, 3],
      [36, 2],
    ])("a frame of %f ms leads to %i", (duration, count) => {
      getWorkerCount();
      zoom([17, 17, duration, 17, 17, 17]);
      expect(getWorkerCount()).toBe(count);
    });

    it("goes one back for several jerky zooms of a wheel", () => {
      learnFour();
      const counts = [];
      for (const pause of [1000, 100, 100, 1000]) {
        requestAll();
        zoom(JERKY, pause);
        counts.push(getWorkerCount());
        images.destroy();
      }
      expect(counts).toEqual([3, 3, 3, 2]);
    });

    it("goes one back for a zoom with several jerky frames", () => {
      learnFour();
      requestAll();
      zoom([17, 50, 17, 50, 50, 17]);
      expect(getWorkerCount()).toBe(3);
    });

    it("notices a jerky zoom right after one more", () => {
      getWorkerCount();
      zoom(SMOOTH);
      getWorkerCount();
      zoom(JERKY, 100);
      expect(getWorkerCount()).toBe(2);
      zoom(SMOOTH);
      expect(getWorkerCount()).toBe(2);
    });

    it("does not blame the jobs that are left from the higher number", () => {
      learnFour();
      requestAll();
      images.request([]);
      images.watchZoom();
      runFrame();
      for (const duration of [50, 2 * 500, 50]) {
        now += duration;
        runFrame();
      }
      expect(FakeImageWorker.busy).toHaveLength(4);
      expect(getWorkerCount()).toBe(3);
    });

    it("goes down in a window whose clock is behind", () => {
      learnFour();
      now += 3_600_000;
      requestAll();
      zoom(JERKY);
      now = 0;
      getWorkerCount();
      zoom(JERKY);
      expect(getWorkerCount()).toBe(2);
    });

    it("learns from the next zoom after one that ended early", () => {
      getWorkerCount();
      images.watchZoom();
      runFrame();
      images.ignoreFrames();
      zoom(SMOOTH);
      expect(getWorkerCount()).toBe(3);
    });

    it("learns nothing from a page that was hidden", () => {
      getWorkerCount();
      zoom([17, 5000]);
      getWorkerCount();
      zoom(SMOOTH);
      expect(getWorkerCount()).toBe(3);
    });

    it("learns nothing from a photo that failed alone", () => {
      open(null);
      images.request([request("a")]);
      FakeImageWorker.busy[0].fail();
      getWorkerCount();
      zoom(SMOOTH);
      expect(getWorkerCount()).toBe(4);
    });

    it("adds up short zooms, whose images are ready soon", () => {
      const counts = [];
      for (let index = 0; index < 4; index++) {
        getWorkerCount();
        zoom([17, 17]);
        counts.push(getWorkerCount());
      }
      expect(counts).toEqual([2, 2, 3, 3]);
    });

    it("learns nothing from a zoom with fewer images than it can decode", () => {
      images.request([request("a")]);
      zoom(SMOOTH);
      expect(getWorkerCount()).toBe(2);
    });

    it("learns nothing from the redraw after a zoom", () => {
      getWorkerCount();
      zoom(SMOOTH);
      expect(getWorkerCount()).toBe(3);
      images.watchZoom();
      nextFrame!();
      images.ignoreFrames();
      expect(nextFrame).toBeNull();
      expect(getWorkerCount()).toBe(3);
    });

    it("keeps the number for the next editor", () => {
      getWorkerCount();
      zoom(SMOOTH);
      images.destroy();
      images = new ReducedImages({ window, isOneByOne, onSettled });
      expect(getWorkerCount()).toBe(3);
    });

    it("stops to look at frames when the editor goes away", () => {
      getWorkerCount();
      images.watchZoom();
      images.destroy();
      expect(nextFrame).toBeNull();
    });

    it("decodes one at a time when the host asks for it, whatever it learned", () => {
      getWorkerCount();
      zoom(SMOOTH);
      isOneByOne.mockReturnValue(true);
      expect(getWorkerCount()).toBe(1);
      images.watchZoom();
      expect(nextFrame).toBeNull();
      isOneByOne.mockReturnValue(false);
      expect(getWorkerCount()).toBe(3);
    });

    it("decodes less at a time on an iPad than on Android", () => {
      const countLarge = (os: "isAndroid" | "isIOS") => {
        open(os);
        // 92 MB each
        images.request(["a", "b"].map((id) => request(id, size(6000, 4000))));
        return FakeImageWorker.busy.length;
      };
      expect(countLarge("isAndroid")).toBe(2);
      images.destroy();
      expect(countLarge("isIOS")).toBe(1);
    });

    it("decodes a very large photo alone", () => {
      images.request([
        request("a"),
        request("huge", size(12_000, 9_000)),
        request("b"),
      ]);
      expect(getJobNames()).toEqual(["a"]);
      FakeImageWorker.busy[0].finish();
      expect(getJobNames()).toEqual(["huge"]);
      FakeImageWorker.busy[0].finish();
      expect(getJobNames()).toEqual(["b"]);
    });

    const learnFour = () => {
      getWorkerCount();
      zoom(SMOOTH);
      getWorkerCount();
      zoom(SMOOTH);
      images.destroy();
    };

    it.each(["fail", "finishWithoutMemory"] as const)(
      "stays at two after a job that failed: %s",
      (fail) => {
        learnFour();
        requestAll();
        FakeImageWorker.busy[0][fail]();
        expect(getJobNames()).toEqual(["b", "c", "d"]);
        FakeImageWorker.busy[0].finish();
        expect(getJobNames()).toEqual(["c", "d"]);
        FakeImageWorker.busy[0].finish();
        // it was the memory: once more
        expect(getJobNames()).toEqual(["d", "a"]);
        zoom(SMOOTH);
        expect(getWorkerCount()).toBe(2);
      },
    );

    it("goes back to two when workers never answer", () => {
      learnFour();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      requestAll();
      expect(FakeImageWorker.busy).toHaveLength(4);
      vi.advanceTimersByTime(10_000);
      expect(FakeImageWorker.busy).toHaveLength(2);
    });

    it("goes back to three on a computer after a job that failed", () => {
      open(null);
      getWorkerCount();
      zoom(SMOOTH);
      expect(getWorkerCount()).toBe(4);
      FakeImageWorker.busy[0].fail();
      expect(getWorkerCount()).toBe(3);
    });

    it("counts the copies that the view has not drawn", () => {
      learnFour();
      const large = request("large", size(5000, 4000));
      images.request([
        ...["a", "b", "c", "d"].map((name) => request(name)),
        large,
      ]);
      // of full size
      FakeImageWorker.busy[0].finish(4000, 3000);
      expect(getJobNames()).toEqual(["b", "c", "d"]);
      // the view drew "a", and it is dropped for the next copy
      images.setNeeded(new Set(["b", "c", "d", "large"]));
      FakeImageWorker.busy[0].finish();
      expect(getJobNames()).toEqual(["c", "d", "large"]);
    });
  });

  it("does not check the rotation of photos in Chromium", () => {
    images.request([request("a")]);
    expect(FakeImageWorker.busy[0].job).not.toHaveProperty("checks");
  });

  describe("in other browsers", () => {
    beforeEach(() => {
      device.isChrome = false;
      images = new ReducedImages({ window, isOneByOne, onSettled });
    });

    it("checks once that a worker turns photos upright", () => {
      mockTurnedPhoto({ isUpright: true });
      images.request(["a", "b", "c", "d"].map((name) => request(name)));
      const { checks } = FakeImageWorker.busy[0].job!;
      expect(checks!.map(({ steps }) => steps.length)).toEqual([1, 1, 2]);
      expect(checks![0].blob.type).toBe("image/jpeg");
      const copy = FakeImageWorker.busy[0].finish();
      expect(images.get("a")).toBe(copy);
      const next = FakeImageWorker.busy.find(
        ({ job }) => (job!.blob as File).name === "d",
      )!;
      expect(next.job).not.toHaveProperty("checks");
    });

    it.each([
      ["photos are not turned upright", () => {}],
      [
        "the check cannot be decoded",
        () => (FakeImageWorker.failsChecks = true),
      ],
      [
        "there is no canvas for the check",
        () =>
          vi
            .spyOn(HTMLCanvasElement.prototype, "getContext")
            .mockReturnValue(null),
      ],
    ])("uses no worker when %s", (name, prepare) => {
      mockTurnedPhoto({ isUpright: name !== "photos are not turned upright" });
      prepare();
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const requests = ["a", "b", "c", "d"].map((name) => request(name));
      images.request(requests);
      // three workers at the same time are one attempt
      for (let index = 0; index < 7; index++) {
        expect(warn).not.toHaveBeenCalled();
        const copy = FakeImageWorker.busy[0].finish();
        expect(copy.close).toHaveBeenCalled();
      }
      expect(images.has("a")).toBe(false);
      expect(onSettled.mock.calls.flat().sort()).toEqual(["a", "b", "c", "d"]);
      expect(images.hasFailed(requests[3].image)).toBe(true);
      expect(warn.mock.calls.flat().join()).toContain("EXIF");
      images.request(requests);
      expect(FakeImageWorker.busy).toHaveLength(0);
    });
  });

  it("does not blame the workers when the browser has emptied the check", () => {
    device.isChrome = false;
    images = new ReducedImages({ window, isOneByOne, onSettled });
    vi.spyOn(
      CanvasRenderingContext2D.prototype,
      "getImageData",
    ).mockImplementation(((_x: number, _y: number, w: number, h: number) => ({
      data: new Uint8ClampedArray(w * h * 4),
    })) as any);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const requests = ["a", "b", "c", "d"].map((name) => request(name));
    images.request(requests);
    while (FakeImageWorker.busy.length) {
      const copy = FakeImageWorker.busy[0].finish();
      expect(copy.close).toHaveBeenCalledTimes(1);
    }
    expect(warn).not.toHaveBeenCalled();

    // all images can be tried again after it
    images.reset();
    mockTurnedPhoto({ isUpright: true });
    images.request(requests);
    expect(FakeImageWorker.busy[0].job).toHaveProperty("checks");
    FakeImageWorker.busy[0].finish();
    expect(images.has("a")).toBe(true);
    // the workers did not change
    images.reset();
    images.request(requests);
    expect(FakeImageWorker.busy[0].job).not.toHaveProperty("checks");
  });

  it("asks for a preview only when the image needs one", () => {
    const onPreview = vi.fn();
    images = new ReducedImages({
      window,
      isOneByOne,
      onSettled,
      getPreviewSize: (image) => (image === a.image ? 128 : undefined),
      onPreview,
    });
    const [a, b] = [request("a"), request("b")];
    images.request([a, b]);
    expect(FakeImageWorker.busy[0].job!.previewSize).toBe(128);
    expect(FakeImageWorker.busy[1].job).not.toHaveProperty("previewSize");
    FakeImageWorker.busy[0].finish();
    FakeImageWorker.busy[0].finish();
    expect(onPreview.mock.calls).toEqual([[a.image, expect.any(ImageData)]]);
  });

  it("still uses workers when the check of the rotation fails once", () => {
    device.isChrome = false;
    images = new ReducedImages({ window, isOneByOne, onSettled });
    mockTurnedPhoto({ isUpright: true });
    images.request([request("a"), request("b")]);
    FakeImageWorker.failsChecks = true;
    FakeImageWorker.busy[0].finish();
    FakeImageWorker.failsChecks = false;
    expect(getJobNames()).toEqual(["b", "a"]);
    FakeImageWorker.busy[0].finish();
    FakeImageWorker.busy[0].finish();
    expect(images.has("a")).toBe(true);
    expect(images.has("b")).toBe(true);
  });

  it("keeps the workers when a check fails after another one passed", () => {
    device.isChrome = false;
    images = new ReducedImages({ window, isOneByOne, onSettled });
    mockTurnedPhoto({ isUpright: true });
    images.request(["a", "b", "c"].map((name) => request(name)));
    FakeImageWorker.busy[0].finish();
    FakeImageWorker.failsChecks = true;
    FakeImageWorker.busy[0].finish();
    FakeImageWorker.busy[0].finish();
    expect(["a", "b", "c"].every((name) => images.has(name))).toBe(true);
  });

  it("ignores an error of a worker that was stopped", () => {
    const next = request("next");
    images.request([request("a")]);
    const [stopped] = FakeImageWorker.busy;
    images.destroy();
    images.request([next]);
    stopped.onerror!();
    expect(images.hasFailed(next.image)).toBe(false);
    expect(getJobNames()).toEqual(["next"]);
  });

  it("gives up on an image that fails, not on the others", () => {
    const [bad, good] = [request("bad"), request("good")];
    images.request([bad, good]);
    FakeImageWorker.busy[0].fail();
    // the other job can have taken the memory
    expect(onSettled).not.toHaveBeenCalled();
    expect(images.hasFailed(bad.image)).toBe(false);
    expect(getJobNames()).toEqual(["good", "bad"]);
    FakeImageWorker.busy[1].fail();
    expect(onSettled).toHaveBeenCalledWith("bad");
    expect(images.hasFailed(bad.image)).toBe(true);
    expect(images.hasFailed(good.image)).toBe(false);

    images.request([bad, good]);
    expect(getJobNames()).toEqual(["good"]);
  });

  it.each([false, true])(
    "draws the original when WebKit gives back no bitmap (during the check: %s)",
    (isChecking) => {
      device.isChrome = !isChecking;
      images = new ReducedImages({ window, isOneByOne, onSettled });
      const requests = ["a", "b", "c", "d"].map((name) => request(name));
      images.request(requests);
      const [worker] = FakeImageWorker.busy;
      const checks = worker.finishWithoutMemory();
      expect(worker.terminate).toHaveBeenCalled();
      expect(getJobNames()).toEqual(["b", "c", "a"]);
      FakeImageWorker.busy[2].finishWithoutMemory();
      expect(onSettled).toHaveBeenCalledWith("a");
      expect(images.has("a")).toBe(false);
      expect(images.hasFailed(requests[0].image)).toBe(true);
      // the other images still use workers
      expect(images.hasFailed(requests[1].image)).toBe(false);
      expect(getJobNames()).toEqual(["b", "c", "d"]);
      expect(checks).toHaveLength(isChecking ? 2 : 0);
      checks.forEach(({ close }) => expect(close).toHaveBeenCalled());
      expect(() => images.destroy()).not.toThrow();
    },
  );

  it("gives up on an image whose worker never answers", () => {
    vi.useFakeTimers();
    const dead = request("dead");
    images.request([dead]);
    const [worker] = FakeImageWorker.busy;
    vi.advanceTimersByTime(10_000);
    expect(worker.terminate).toHaveBeenCalled();
    expect(images.hasFailed(dead.image)).toBe(true);
    expect(onSettled).toHaveBeenCalledWith("dead");
  });

  it.each(["throws", "reports an error"])(
    "gives up on workers when starting one %s",
    (how) => {
      FakeImageWorker.failsToStart = how === "throws";
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const requests = ["a", "b", "c", "d"].map((name) => request(name));
      images.request(requests);
      if (how !== "throws") {
        FakeImageWorker.busy[0].onerror!();
      }
      expect(onSettled.mock.calls.flat().sort()).toEqual(["a", "b", "c", "d"]);
      expect(images.hasFailed(requests[3].image)).toBe(true);
      expect(warn).toHaveBeenCalledTimes(1);
      const workerCount = FakeImageWorker.instances.length;
      images.request(requests);
      expect(FakeImageWorker.instances).toHaveLength(workerCount);
    },
  );

  describe("memory", () => {
    // each a bit more than a third of the cap
    const width = 1024;
    const height = Math.ceil(REDUCED_IMAGES_MAX_BYTES / 4 / width / 3) + 1;
    const add = () => FakeImageWorker.busy[0].finish(width, height);

    it("keeps what the view waits for, then drops the largest first", () => {
      images.request(["small", "large", "medium"].map((name) => request(name)));
      const copies = [height, height * 2, height + 1].map((copyHeight) =>
        FakeImageWorker.busy[0].finish(width, copyHeight),
      );
      const kept = () =>
        ["small", "large", "medium"].map((key) => images.has(key));
      expect(kept()).toEqual([true, true, true]);

      images.setNeeded(new Set());
      expect(kept()).toEqual([true, false, true]);
      expect(copies.map(({ close }) => close.mock.calls.length)).toEqual([
        0, 1, 0,
      ]);
    });

    it("starts no job while the copies that wait are above the cap", () => {
      images.request(["a", "b", "c", "d", "e"].map((name) => request(name)));
      add();
      add();
      expect(getJobNames()).toEqual(["c", "d", "e"]);
      images.request(
        ["a", "b", "c", "d", "e", "f"].map((name) => request(name)),
      );
      add();
      expect(getJobNames()).toEqual(["d", "e"]);

      // the view drew "a"
      images.setNeeded(new Set(["b", "c", "d", "e", "f"]));
      expect(images.has("a")).toBe(false);
      expect(getJobNames()).toEqual(["d", "e", "f"]);
    });

    it("keeps an image above the cap until it is drawn", () => {
      images.request([request("huge")]);
      FakeImageWorker.busy[0].finish(8000, 6000);
      expect(images.get("huge")).toBeDefined();
      images.setNeeded(new Set());
      expect(images.has("huge")).toBe(false);
    });

    it("frees everything on destroy, and works again after it", () => {
      images.request(["a", "b", "c"].map((name) => request(name)));
      const copy = add();
      const running = [...FakeImageWorker.busy];
      images.destroy();
      expect(copy.close).toHaveBeenCalled();
      expect(images.has("a")).toBe(false);
      for (const worker of running) {
        expect(worker.terminate).toHaveBeenCalled();
      }
      expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:worker");

      images.request([request("a")]);
      expect(getJobNames()).toEqual(["a"]);
    });
  });
});
