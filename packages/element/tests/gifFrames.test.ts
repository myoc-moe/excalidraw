import { GIF_FRAMES_MAX_BYTES, gifFrames } from "../src/gifFrames";
import { GifHost } from "../src/gifHost";
import { configureGifWorkerUrl } from "../src/gifWorkers";

import { createRandom, encodeGif } from "./encodeGif";

import type { GifDemand } from "../src/gifFrames";
import type { GifRequest, GifResponse } from "../src/gifHost";
import type { ExcalidrawGifCache } from "../src/types";

const MB = 1024 * 1024;

const device = vi.hoisted(() => ({ isIOS: true }));
vi.mock("@excalidraw/common", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@excalidraw/common")>()),
  get isIOS() {
    return device.isIOS;
  },
}));

/** all pictures that are alive, also those on their way */
const pictures = { bytes: 0, peak: 0, count: 0 };
const addPicture = (bytes: number) => {
  pictures.bytes += bytes;
  pictures.count += Math.sign(bytes);
  pictures.peak = Math.max(pictures.peak, pictures.bytes);
};

class FakeBitmap {
  constructor(public width: number, public height: number) {
    addPicture(width * height * 4);
  }
  close() {
    addPicture(-this.width * this.height * 4);
    this.width = 0;
  }
}

/** runs the real code of the worker, a moment later */
class FakeWorker {
  static all = new Set<FakeWorker>();
  static started = 0;
  static decoded: number[] = [];
  static isFailing = false;
  onmessage: ((event: { data: GifResponse }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  private isRunning = true;
  private host = new GifHost((data) => {
    setTimeout(() => {
      if (this.isRunning) {
        this.onmessage?.({ data });
      } else if (data.type === "frame") {
        // the browser frees what a worker had on its way
        (data.data as ImageBitmap).close();
      }
    });
  });

  constructor() {
    FakeWorker.all.add(this);
    FakeWorker.started++;
  }

  postMessage(request: GifRequest) {
    if (request.type === "decode") {
      FakeWorker.decoded.push(request.frame);
    }
    if (FakeWorker.isFailing) {
      setTimeout(() => this.onerror?.({ message: "no memory" }));
      return;
    }
    this.host.handle(request);
  }

  terminate() {
    this.isRunning = false;
    this.host.close();
    FakeWorker.all.delete(this);
  }
}

/** a GIF whose frames are as large as told, with small files */
const createGif = (
  width: number,
  height: number,
  frameCount: number,
  hasPrevious = false,
) =>
  new Blob([
    encodeGif({
      width,
      height,
      palette: [0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255],
      frames: Array.from({ length: frameCount }, (_, index) => ({
        disposal: hasPrevious && index ? 3 : 0,
        width: index ? 4 : width,
        height: index ? 4 : height,
        colors: new Uint8Array(index ? 16 : width * height).fill(index % 4),
      })),
    }),
  ]);

const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

/** until nothing loads any more */
const settle = async () => {
  let count = -1;
  while (count !== FakeWorker.decoded.length) {
    count = FakeWorker.decoded.length;
    await wait(80);
  }
};

const owner = {};
const loadedFrames = ({ frames }: ExcalidrawGifCache) =>
  frames.flatMap((frame, index) => (frame ? [index] : []));

const at = (
  gif: ExcalidrawGifCache,
  frame: number,
  dueAt = performance.now(),
): GifDemand => ({
  gif,
  shown: [frame],
  playing: [{ frame, dueAt }],
});

/** plays all of them, each as soon as its next frame is there */
const play = async (
  gifs: ExcalidrawGifCache[],
  steps: number,
  duration = 4000,
  start = 0,
) => {
  const frames = gifs.map(() => start);
  const done = gifs.map(() => 0);
  const dueAt = gifs.map(() => performance.now());
  const end = performance.now() + duration;
  while (Math.min(...done) < steps && performance.now() < end) {
    gifs.forEach((gif, index) => {
      const next = (frames[index] + 1) % gif.frames.length;
      if (gif.frames[frames[index]] && gif.frames[next]) {
        frames[index] = next;
        done[index]++;
        dueAt[index] = performance.now();
      }
    });
    gifFrames.show(
      owner,
      gifs.map((gif, index) => at(gif, frames[index], dueAt[index])),
    );
    expect(gifFrames.byteLength).toBeLessThanOrEqual(GIF_FRAMES_MAX_BYTES);
    await wait();
  }
  return done;
};

beforeEach(() => {
  vi.stubGlobal("Worker", FakeWorker);
  vi.stubGlobal(
    "createImageBitmap",
    async ({ width, height }: ImageData) => new FakeBitmap(width, height),
  );
  // the one of the canvas mock copies each byte
  vi.stubGlobal(
    "ImageData",
    class {
      constructor(
        public data: Uint8ClampedArray,
        public width: number,
        public height: number,
      ) {}
    },
  );
  configureGifWorkerUrl("gif.worker.js");
  FakeWorker.decoded = [];
  FakeWorker.isFailing = false;
  pictures.peak = 0;
});

afterEach(async () => {
  gifFrames.leave(owner);
  await settle();
  expect(gifFrames.byteLength).toBe(0);
  expect(pictures.bytes).toBe(0);
  expect(FakeWorker.all.size).toBe(0);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("has a limit of 96 MB on iPads and phones", () => {
  expect(GIF_FRAMES_MAX_BYTES).toBe(96 * MB);
});

it("loads nothing for a GIF that is not on screen", async () => {
  const gif = await gifFrames.open(createGif(100, 100, 5));
  gifFrames.show(owner, []);
  await settle();
  expect(gif.frames).toHaveLength(5);
  expect(gif.delays).toEqual([100, 100, 100, 100, 100]);
  expect(loadedFrames(gif)).toEqual([]);
});

it("keeps all frames of a small GIF, and unpacks them once", async () => {
  const gif = await gifFrames.open(createGif(100, 100, 5));
  expect(await play([gif], 12)).toEqual([12]);
  await settle();
  expect(loadedFrames(gif)).toEqual([0, 1, 2, 3, 4]);
  expect(FakeWorker.decoded).toEqual([0, 1, 2, 3, 4]);
  // no picture is left in the worker
  expect(gifFrames.byteLength).toBe(5 * 100 * 100 * 4);
});

it("has only a few frames of a large GIF at any moment", async () => {
  // 300 frames of 2 MB
  const gif = await gifFrames.open(createGif(960, 540, 300));
  expect(await play([gif], 30)).toEqual([30]);
  await settle();
  expect(loadedFrames(gif)).toHaveLength(3);
  expect(pictures.peak).toBeLessThanOrEqual(5 * 960 * 540 * 4);
});

it("plays 15 GIFs below the limit", async () => {
  const gifs = [];
  for (let index = 0; index < 15; index++) {
    gifs.push(await gifFrames.open(createGif(800, 600, 40)));
  }
  const steps = await play(gifs, 6);
  expect(Math.min(...steps)).toBeGreaterThanOrEqual(6);
  expect(pictures.peak).toBeLessThanOrEqual(GIF_FRAMES_MAX_BYTES);
});

it("stays below the limit with more than fits, and plays what it can", async () => {
  const gifs = [];
  for (let index = 0; index < 15; index++) {
    gifs.push(await gifFrames.open(createGif(1200, 1000, 10)));
  }
  const steps = await play(gifs, 2, 1500);
  expect(steps.filter((count) => count >= 2).length).toBe(6);
  expect(pictures.peak).toBeLessThanOrEqual(GIF_FRAMES_MAX_BYTES);
  // the others show their still image, which is their first frame
  await settle();
  expect(gifs.filter((gif) => loadedFrames(gif).length).length).toBe(6);
});

it.each([
  [
    "10 of 1080p and 5 small ones",
    [...Array(10).fill([1920, 1080]), ...Array(5).fill([300, 300])],
    false,
  ],
  [
    "11 of 1080p and 5 small ones",
    [...Array(11).fill([1920, 1080]), ...Array(5).fill([300, 300])],
    false,
  ],
  ["20 of 1200 x 1000", Array(20).fill([1200, 1000]), false],
  ["52 of 800 x 600", Array(52).fill([800, 600]), false],
  [
    "5 of 1080p that go back to an older frame",
    Array(5).fill([1920, 1080]),
    true,
  ],
])(
  "never stops all GIFs: %s",
  async (_, sizes, hasPrevious) => {
    const gifs = [];
    for (const [width, height] of sizes as [number, number][]) {
      gifs.push(
        await gifFrames.open(createGif(width, height, 10, hasPrevious)),
      );
    }
    const steps = await play(gifs, 3, 1500);
    expect(steps.filter((count) => count >= 3).length).toBeGreaterThan(0);
    expect(pictures.peak).toBeLessThanOrEqual(GIF_FRAMES_MAX_BYTES);
  },
  15_000,
);

it("plays some when all stand on a later frame", async () => {
  const gifs = [];
  for (let index = 0; index < 12; index++) {
    gifs.push(await gifFrames.open(createGif(1920, 1080, 10)));
  }
  const steps = await play(gifs, 3, 1500, 3);
  expect(steps.filter((count) => count >= 3).length).toBeGreaterThan(0);
});

it("a GIF whose next frame is not due for long does not stop one that is", async () => {
  const slow: ExcalidrawGifCache[] = [];
  for (let index = 0; index < 7; index++) {
    slow.push(await gifFrames.open(createGif(1681, 1064, 10)));
  }
  const fast = await gifFrames.open(createGif(1681, 1064, 10));
  const show = (frame: number) =>
    gifFrames.show(owner, [
      ...slow.map((gif) => at(gif, 1, performance.now() + 60_000)),
      { ...at(fast, frame), isSelected: true },
    ]);
  gifFrames.show(
    owner,
    slow.map((gif) => at(gif, 1, performance.now() + 60_000)),
  );
  await settle();
  for (let frame = 1; frame < 5; frame++) {
    show(frame);
    await vi.waitFor(() => expect(fast.frames[frame + 1]).toBeDefined(), 2000);
  }
});

it("plays some copies of a GIF when not all fit", async () => {
  const gif = await gifFrames.open(createGif(1920, 1080, 60));
  const places = Array.from({ length: 12 }, (_, index) => index * 5);
  gifFrames.show(owner, [
    {
      gif,
      shown: places,
      playing: places.map((frame) => ({ frame, dueAt: 0 })),
    },
  ]);
  await settle();
  const ready = places.filter(
    (frame) => gif.frames[frame] && gif.frames[frame + 1],
  );
  expect(ready.length).toBeGreaterThan(2);
  expect(pictures.peak).toBeLessThanOrEqual(GIF_FRAMES_MAX_BYTES);
});

it("comes to rest, whatever is on screen", async () => {
  const random = createRandom(5);
  const pick = (max: number) => Math.floor(random() * max);
  const mixes = [
    [
      [1000, 1048, 5],
      [2600, 2560, 20],
    ],
    ...[2000, 2050, 2100, 2140].map((height) => [
      [700, 700, 8],
      [2000, height, 20],
      [2000, height, 20],
    ]),
    ...Array.from({ length: 25 }, () =>
      Array.from({ length: 1 + pick(10) }, () => [
        100 + pick(1900),
        100 + pick(1300),
        2 + pick(12),
      ]),
    ),
  ];
  for (const mix of mixes) {
    const gifs = [];
    for (const [width, height, count] of mix) {
      gifs.push(await gifFrames.open(createGif(width, height, count)));
    }
    FakeWorker.decoded = [];
    gifFrames.show(
      owner,
      gifs.map((gif) =>
        random() < 0.7
          ? at(gif, pick(gif.frames.length))
          : { gif, shown: [pick(gif.frames.length)], playing: [] },
      ),
    );
    await settle();
    const frameCount = mix.reduce((sum, [, , count]) => sum + count, 0);
    expect(FakeWorker.decoded.length).toBeLessThanOrEqual(frameCount);
    expect(gifFrames.byteLength).toBeLessThanOrEqual(GIF_FRAMES_MAX_BYTES);
    gifFrames.show(owner, [], new Set());
    await settle();
  }
}, 60_000);

it("steps through one very large GIF", async () => {
  const gif = await gifFrames.open(createGif(3840, 2160, 5));
  for (let frame = 0; frame < 4; frame++) {
    gifFrames.show(owner, [
      {
        gif,
        shown: [frame],
        held: [Math.max(frame - 1, 0)],
        playing: [],
        isSelected: true,
      },
    ]);
    await vi.waitFor(() => expect(gif.frames[frame]).toBeDefined(), 2000);
  }
});

it("loads the other GIFs in time when one fails again and again", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const blob = createGif(300, 300, 5);
  const [bad, good] = [
    await gifFrames.open(blob),
    await gifFrames.open(createGif(300, 300, 5)),
  ];
  Object.defineProperty(blob, "slice", {
    value: () => {
      throw new Error("NotFoundError");
    },
  });
  gifFrames.show(owner, [at(bad, 0), at(good, 0)]);
  await settle();
  gifFrames.forget(owner, 100);
  expect(loadedFrames(good)).toEqual([]);
  await wait(300);
  expect(loadedFrames(good).length).toBeGreaterThan(0);
});

it("opens a GIF whose worker dies on the way", async () => {
  FakeWorker.isFailing = true;
  const promise = gifFrames.open(createGif(100, 100, 3));
  FakeWorker.isFailing = false;
  expect((await promise).frames).toHaveLength(3);
});

it("frees the GIFs out of view when others need the room", async () => {
  const [far, near] = [
    await gifFrames.open(createGif(1000, 1000, 100)),
    await gifFrames.open(createGif(3000, 2200, 100)),
  ];
  await play([far], 2);
  await settle();
  gifFrames.show(owner, []);
  await settle();
  // nobody needs the room
  expect(loadedFrames(far).length).toBeGreaterThan(0);
  await play([near], 2);
  await settle();
  expect(loadedFrames(far)).toEqual([]);
  expect(loadedFrames(near)).toHaveLength(2);
});

it("plays two elements with one file at different frames", async () => {
  const gif = await gifFrames.open(createGif(960, 540, 100));
  const frames = [10, 70];
  for (let step = 0; step < 6; step++) {
    gifFrames.show(owner, [
      {
        gif,
        shown: [...frames],
        playing: frames.map((frame) => ({ frame, dueAt: 0 })),
      },
    ]);
    await settle();
    for (const frame of frames) {
      expect(gif.frames[frame]).toBeDefined();
      expect(gif.frames[frame + 1]).toBeDefined();
    }
    frames[0]++;
    frames[1]++;
  }
});

it("gives frames for the gallery that do not stay", async () => {
  const gif = await gifFrames.open(createGif(960, 540, 100));
  gifFrames.show(owner, [{ gif, shown: [50], playing: [], isSelected: true }]);
  await settle();
  const widths: number[] = [];
  for (let frame = 0; frame < 20; frame++) {
    gifFrames.read(gif, frame, ({ width }) => widths.push(width));
  }
  const cancel = gifFrames.read(gif, 21, () => widths.push(-1));
  cancel();
  await settle();
  expect(widths).toEqual(Array(20).fill(960));
  expect(loadedFrames(gif)).toEqual([50]);
  expect(pictures.peak).toBeLessThanOrEqual(3 * 960 * 540 * 4);
});

it("waits for the frames of an export, and frees them", async () => {
  const gif = await gifFrames.open(createGif(300, 300, 20));
  const exportOwner = {};
  await gifFrames.load(exportOwner, [
    { gif, shown: [17, 3, 99], playing: [], isExport: true },
  ]);
  expect(loadedFrames(gif)).toEqual([3, 17]);
  gifFrames.leave(exportOwner);
  expect(loadedFrames(gif)).toEqual([]);
});

it("reads a file again that could not be read", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const blob = createGif(300, 300, 20);
  const good = blob.slice();
  const reread = vi.fn(async () => good);
  const gif = await gifFrames.open(blob, reread);
  Object.defineProperty(blob, "slice", {
    value: () => {
      throw new Error("NotFoundError");
    },
  });
  gifFrames.show(owner, [at(gif, 0)]);
  await vi.waitFor(() => expect(gif.frames[0]).toBeDefined(), 3000);
  expect(reread).toHaveBeenCalledTimes(1);
});

it("goes on after a worker has died", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const gif = await gifFrames.open(createGif(960, 540, 50));
  FakeWorker.isFailing = true;
  gifFrames.show(owner, [at(gif, 0)]);
  await wait(50);
  expect(gifFrames.byteLength).toBe(0);
  FakeWorker.isFailing = false;
  await vi.waitFor(() => expect(gif.frames[1]).toBeDefined(), 3000);
});

it("frees a GIF that an editor does not have any more", async () => {
  const gif = await gifFrames.open(createGif(960, 540, 50));
  gifFrames.show(owner, [at(gif, 0)], new Set([gif]));
  await settle();
  expect(gifFrames.byteLength).toBeGreaterThan(0);
  gifFrames.show(owner, [], new Set());
  await settle();
  expect(gifFrames.byteLength).toBe(0);
});

it("ends the workers when the editor closes, also in the middle of a frame", async () => {
  const gif = await gifFrames.open(createGif(960, 540, 50));
  gifFrames.show(owner, [at(gif, 0)]);
  expect(FakeWorker.all.size).toBeGreaterThan(0);
  gifFrames.leave(owner);
  expect(FakeWorker.all.size).toBe(0);
});
