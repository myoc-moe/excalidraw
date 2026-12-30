/** One frame of a GIF for a test. */
export type TestGifFrame = {
  /** color numbers, row by row */
  colors: Uint8Array;
  width: number;
  height: number;
  left?: number;
  top?: number;
  /** r, g, b, r, g, b, ... of 2 to 256 colors, a power of 2 */
  palette?: readonly number[];
  /** in hundredths of a second */
  delay?: number;
  /** 0 to 3, see the GIF89a specification */
  disposal?: number;
  /** the color number that draws nothing */
  transparent?: number;
  isInterlaced?: boolean;
};

const uint16 = (value: number) => [value & 255, value >> 8];

const getSizeBits = (palette: readonly number[]) =>
  Math.log2(palette.length / 3) - 1;

const encodeLzw = (colors: Uint8Array, minCodeSize: number) => {
  const clearCode = 1 << minCodeSize;
  const bytes: number[] = [];
  let codeSize = minCodeSize + 1;
  let nextCode = clearCode + 2;
  let bits = 0;
  let bitCount = 0;
  const codes = new Map<number, number>();
  const write = (code: number) => {
    bits |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      bytes.push(bits & 255);
      bits >>>= 8;
      bitCount -= 8;
    }
  };
  write(clearCode);
  let current = colors[0];
  for (let index = 1; index < colors.length; index++) {
    const key = (current << 8) | colors[index];
    const known = codes.get(key);
    if (known !== undefined) {
      current = known;
      continue;
    }
    write(current);
    if (nextCode < 4096) {
      if (nextCode === 1 << codeSize) {
        codeSize++;
      }
      codes.set(key, nextCode++);
    } else {
      write(clearCode);
      codes.clear();
      codeSize = minCodeSize + 1;
      nextCode = clearCode + 2;
    }
    current = colors[index];
  }
  write(current);
  if (nextCode === 1 << codeSize && codeSize < 12) {
    codeSize++;
  }
  write(clearCode + 1);
  if (bitCount) {
    bytes.push(bits & 255);
  }
  return bytes;
};

const getRowOrder = (height: number, isInterlaced?: boolean) => {
  const rows = Array.from({ length: height }, (_, row) => row);
  return isInterlaced
    ? [
        ...rows.filter((row) => row % 8 === 0),
        ...rows.filter((row) => row % 8 === 4),
        ...rows.filter((row) => row % 4 === 2),
        ...rows.filter((row) => row % 2 === 1),
      ]
    : rows;
};

/** Makes a GIF file, with everything that the format allows. */
export const encodeGif = ({
  width,
  height,
  palette,
  frames,
}: {
  width: number;
  height: number;
  /** for the frames that have none */
  palette?: readonly number[];
  frames: readonly TestGifFrame[];
}): Uint8Array<ArrayBuffer> => {
  const parts: ArrayLike<number>[] = [
    Array.from("GIF89a", (letter) => letter.charCodeAt(0)),
    [
      ...uint16(width),
      ...uint16(height),
      palette ? 0x80 | getSizeBits(palette) : 0,
      0,
      0,
    ],
    palette ?? [],
  ];
  for (const frame of frames) {
    const minCodeSize = Math.max(
      2,
      getSizeBits(frame.palette ?? palette ?? []) + 1,
    );
    const colors = new Uint8Array(frame.colors.length);
    getRowOrder(frame.height, frame.isInterlaced).forEach((row, index) => {
      colors.set(
        frame.colors.subarray(row * frame.width, (row + 1) * frame.width),
        index * frame.width,
      );
    });
    parts.push(
      [
        0x21,
        0xf9,
        4,
        ((frame.disposal ?? 0) << 2) |
          (frame.transparent === undefined ? 0 : 1),
        ...uint16(frame.delay ?? 10),
        frame.transparent ?? 0,
        0,
      ],
      [
        0x2c,
        ...uint16(frame.left ?? 0),
        ...uint16(frame.top ?? 0),
        ...uint16(frame.width),
        ...uint16(frame.height),
        (frame.palette ? 0x80 | getSizeBits(frame.palette) : 0) |
          (frame.isInterlaced ? 0x40 : 0),
      ],
      frame.palette ?? [],
      [minCodeSize],
    );
    const data = encodeLzw(colors, minCodeSize);
    for (let start = 0; start < data.length; start += 255) {
      const block = data.slice(start, start + 255);
      parts.push([block.length], block);
    }
    parts.push([0]);
  }
  parts.push([0x3b]);
  const bytes = new Uint8Array(
    parts.reduce((size, part) => size + part.length, 0),
  );
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
};

/** numbers from 0 to 1 that are the same in each run */
export const createRandom = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

export const createRandomPalette = (random: () => number, size: number) =>
  Array.from({ length: size * 3 }, () => Math.floor(random() * 256));

/** A GIF with random frames: sizes, places, colors, transparency, interlace, and
 * all ways to take a frame away. */
export const createRandomGif = (seed: number, frameCount = 12) => {
  const random = createRandom(seed);
  const pick = (max: number) => Math.floor(random() * max);
  const width = 8 + pick(60);
  const height = 8 + pick(60);
  const palette = createRandomPalette(random, 2 << pick(8));
  return encodeGif({
    width,
    height,
    palette,
    frames: Array.from({ length: frameCount }, (_, index) => {
      const isWhole = index === 0 || random() < 0.2;
      const left = isWhole ? 0 : pick(width - 1);
      const top = isWhole ? 0 : pick(height - 1);
      const frame = {
        left,
        top,
        width: isWhole ? width : 1 + pick(width - left),
        height: isWhole ? height : 1 + pick(height - top),
        palette:
          random() < 0.3
            ? createRandomPalette(random, 2 << pick(8))
            : undefined,
      };
      const colorCount = (frame.palette ?? palette).length / 3;
      // runs of a color, as in a real picture
      let color = 0;
      return {
        ...frame,
        colors: Uint8Array.from({ length: frame.width * frame.height }, () => {
          if (random() < 0.3) {
            color = pick(colorCount);
          }
          return color;
        }),
        delay: pick(12),
        disposal: pick(4),
        transparent: random() < 0.6 ? pick(colorCount) : undefined,
        isInterlaced: random() < 0.4,
      };
    }),
  });
};

/**
 * A GIF like a video: a bar moves over a grainy picture, 10 times a second. Each
 * second is the same, so that a large one is ready soon. As parts for a Blob.
 */
export const createMovingGif = (
  width: number,
  height: number,
  frameCount: number,
  seed = 0,
) => {
  const random = createRandom(seed + 1);
  const palette = Array.from({ length: 256 }, (_, color) => [
    color,
    (color * 3 + seed * 40) % 256,
    255 - color,
  ]).flat();
  const steps = Math.min(frameCount, 10);
  const frames = Array.from({ length: steps }, (_, step) => {
    const colors = new Uint8Array(width * height);
    const barStart = Math.floor((width * step) / steps);
    const barEnd = barStart + width / 10;
    for (let y = 0, index = 0; y < height; y++) {
      for (let x = 0; x < width; x++, index++) {
        colors[index] =
          x >= barStart && x < barEnd
            ? 255
            : (((x + y) >> 3) % 200) + (random() < 0.12 ? 8 : 0);
      }
    }
    return { width, height, colors };
  });
  const headerSize = 13 + palette.length;
  const file = encodeGif({ width, height, palette, frames });
  const second = file.subarray(headerSize, -1);
  const parts = [file.subarray(0, headerSize)];
  for (let count = 0; count < frameCount; count += steps) {
    parts.push(second);
  }
  parts.push(file.subarray(-1));
  return parts;
};
