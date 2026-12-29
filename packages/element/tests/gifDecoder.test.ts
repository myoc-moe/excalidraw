import fs from "node:fs";
import { createRequire } from "node:module";

import { decodeAnimated, init } from "@discourse/gif/decode.js";

import {
  getGifDelays,
  GifDecoder,
  GifFormatError,
  readGifIndex,
} from "../src/gifDecoder";

import { createRandom, createRandomGif, encodeGif } from "./encodeGif";

/** the decoder that made all frames at once, until 2026 */
const decodeAll = async (file: Uint8Array<ArrayBuffer>) => {
  const frames = await decodeAnimated(file.slice().buffer as ArrayBuffer);
  return frames.map(({ imageData, duration }) => ({
    pixels: imageData.data,
    delay: Math.max(duration, 16),
  }));
};

const open = async (file: Uint8Array<ArrayBuffer>) => {
  const blob = new Blob([file]);
  const index = await readGifIndex(blob);
  return { index, decoder: new GifDecoder(blob, index) };
};

const isSame = (a: Uint8ClampedArray, b: Uint8ClampedArray) =>
  Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

const ONE = { moving: 1, kept: 0 };
const PALETTE = [255, 0, 0, 0, 255, 0, 0, 0, 255, 9, 9, 9];
const fill = (width: number, height: number, color: number) => ({
  width,
  height,
  colors: new Uint8Array(width * height).fill(color),
});

beforeAll(async () => {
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
  await init(
    fs.readFileSync(
      createRequire(import.meta.url).resolve(
        "@discourse/gif/codec/pkg/squoosh_gif_bg.wasm",
      ),
    ) as unknown as BufferSource,
  );
});

afterAll(() => {
  vi.unstubAllGlobals();
});

it("gives the same pixels and times as the decoder before, for 150 GIFs", async () => {
  let compared = 0;
  for (let seed = 0; seed < 150; seed++) {
    const file = createRandomGif(seed);
    // it cannot read some narrow interlaced frames
    const expected = await decodeAll(file).catch(() => null);
    const { index, decoder } = await open(file);
    expect(index.frameCount).toBe(12);
    if (!expected) {
      continue;
    }
    compared++;
    expect(getGifDelays(index)).toEqual(expected.map(({ delay }) => delay));
    for (const [frame, { pixels }] of expected.entries()) {
      const isEqual = isSame(await decoder.decode(frame, ONE), pixels);
      expect({ seed, frame, isEqual }).toEqual({ seed, frame, isEqual: true });
    }
  }
  expect(compared).toBeGreaterThan(120);
});

it("gives the same pixels in any order, with any number of pictures", async () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const { decoder, index } = await open(createRandomGif(seed, 40));
    const expected: Uint8ClampedArray[] = [];
    for (let frame = 0; frame < 40; frame++) {
      expected.push((await decoder.decode(frame, ONE)).slice());
    }
    for (const limit of [
      ONE,
      { moving: 2, kept: 0 },
      { moving: 1, kept: 4 },
      { moving: 3, kept: 8 },
    ]) {
      for (let step = 0; step < 60; step++) {
        const frame = (step * 17 + seed * 5 + (step % 3)) % index.frameCount;
        const isEqual = isSame(
          await decoder.decode(frame, limit),
          expected[frame],
        );
        expect({ seed, limit, frame, isEqual }).toMatchObject({
          isEqual: true,
        });
        expect(decoder.pictureCount).toBeLessThanOrEqual(
          limit.moving + limit.kept,
        );
      }
    }
  }
});

it("reads an interlaced frame like one that is not", async () => {
  for (const [width, height] of [
    [3, 12],
    [4, 22],
    [5, 1],
    [17, 33],
  ]) {
    const colors = Uint8Array.from(
      { length: width * height },
      (_, index) => (index * 7) % 4,
    );
    const [plain, interlaced] = await Promise.all(
      [false, true].map(async (isInterlaced) => {
        const { decoder } = await open(
          encodeGif({
            width,
            height,
            palette: PALETTE,
            frames: [{ width, height, colors, isInterlaced }],
          }),
        );
        return decoder.decode(0, ONE);
      }),
    );
    expect(isSame(plain, interlaced)).toBe(true);
  }
});

it("draws frames that go over the edge of the GIF", async () => {
  const file = encodeGif({
    width: 20,
    height: 20,
    palette: PALETTE,
    frames: [
      fill(20, 20, 0),
      { ...fill(20, 20, 1), left: 10, top: 10, disposal: 2 },
      { ...fill(2, 2, 2), left: 30, top: 5 },
      { ...fill(30, 30, 3), disposal: 3 },
      fill(2, 2, 2),
    ],
  });
  const expected = await decodeAll(file);
  const { decoder } = await open(file);
  for (const [frame, { pixels }] of expected.entries()) {
    expect(isSame(await decoder.decode(frame, ONE), pixels)).toBe(true);
  }
});

it("shows what a broken file still has", async () => {
  const file = createRandomGif(5);
  const whole = await open(file);
  const cut = await open(file.slice(0, Math.floor(file.length * 0.7)));
  const { frameCount } = cut.index;
  expect(frameCount).toBeGreaterThan(3);
  for (let frame = 0; frame < frameCount - 1; frame++) {
    expect(
      isSame(
        await cut.decoder.decode(frame, ONE),
        await whole.decoder.decode(frame, ONE),
      ),
    ).toBe(true);
  }
  await cut.decoder.decode(frameCount - 1, ONE);

  for (const broken of [
    new Uint8Array(0),
    new TextEncoder().encode("not a GIF at all"),
    file.slice(0, 13),
    file.slice(0, 40),
  ]) {
    await expect(open(broken)).rejects.toThrow(/GIF/);
  }
});

it("ends with a picture or an error for 1,500 broken files", async () => {
  const random = createRandom(7);
  const pick = (max: number) => Math.floor(random() * max);
  const files = [1, 7, 12, 30, 44].map((seed) => createRandomGif(seed, 6));
  let opened = 0;
  let refused = 0;
  for (let round = 0; round < 1500; round++) {
    let file = files[round % files.length].slice();
    // half of the changes hit the header and the lengths at the start
    for (let count = 1 + pick(6); count > 0; count--) {
      file[pick(round % 2 ? file.length : 60)] = pick(256);
    }
    if (round % 3 === 0) {
      file = file.slice(0, pick(file.length));
    }
    if (round % 7 === 0) {
      // no end mark, and zeros or anything else in its place
      file.fill(round % 2 ? 0 : 255, -1 - pick(40));
    }
    const blob = new Blob([file]);
    const index = await readGifIndex(blob).catch((error) => {
      expect(error).toBeInstanceOf(GifFormatError);
      return null;
    });
    if (!index) {
      refused++;
      continue;
    }
    opened++;
    // the store never loads a GIF that is this large
    if (index.width * index.height > 1_000_000) {
      continue;
    }
    const decoder = new GifDecoder(blob, index);
    for (let frame = 0; frame < Math.min(index.frameCount, 12); frame++) {
      const pixels = await decoder.decode(frame, { moving: 1, kept: 1 });
      expect(pixels.length).toBe(index.width * index.height * 4);
    }
    decoder.free();
  }
  expect(opened).toBeGreaterThan(200);
  expect(refused).toBeGreaterThan(200);
}, 60_000);

it("refuses a GIF without a size", async () => {
  const file = createRandomGif(3);
  file.set([0, 0], 6);
  await expect(open(file)).rejects.toThrow(GifFormatError);
});

it("does not give a broken frame the memory that it asks for", async () => {
  const grow = vi.spyOn(WebAssembly.Memory.prototype, "grow");
  const file = encodeGif({
    width: 10,
    height: 10,
    palette: PALETTE,
    frames: [fill(10, 10, 1), fill(10, 10, 2)],
  });
  // the size of the second frame
  const second = file.lastIndexOf(0x2c);
  file.set([0x20, 0x4e, 0x20, 0x4e], second + 5);
  const { decoder } = await open(file);
  const first = (await decoder.decode(0, ONE)).slice();
  expect(isSame(await decoder.decode(1, ONE), first)).toBe(true);
  expect(grow).not.toHaveBeenCalled();
});

it("reads a large file in parts", async () => {
  // 40 frames of 100 KB
  let seed = 1;
  const file = encodeGif({
    width: 400,
    height: 200,
    palette: Array.from({ length: 768 }, (_, index) => index & 255),
    frames: Array.from({ length: 40 }, () => ({
      width: 400,
      height: 200,
      colors: Uint8Array.from({ length: 80_000 }, () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed >>> 24;
      }),
    })),
  });
  expect(file.length).toBeGreaterThan(4_000_000);
  const blob = new Blob([file]);
  const slice = vi.spyOn(blob, "slice");
  vi.spyOn(blob, "arrayBuffer").mockRejectedValue(new Error("all at once"));
  const decoder = new GifDecoder(blob, await readGifIndex(blob));
  for (let frame = 0; frame < 40; frame++) {
    await decoder.decode(frame, ONE);
  }
  for (const [start, end] of slice.mock.calls) {
    expect(end! - start!).toBeLessThanOrEqual(1024 * 1024);
  }
});
