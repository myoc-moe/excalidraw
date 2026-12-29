import { GIF_WASM } from "./gifWasm";

/**
 * MyOC: decodes a GIF one frame at a time. The Rust crate `gif` unpacks a frame,
 * and this finds the frames in the file and puts them together.
 *
 * The frames of a GIF build on each other, so a decoder has to go forward from
 * a full picture. This one keeps as few of them as it is told to, and reads the
 * file in parts. So a file of 50 MB needs no more memory than a small one.
 */

/** where a frame is in the file, and how to draw it: numbers of `INDEX_SIZE` */
const enum Field {
  /** offset of the color table, 0 for none */
  palette,
  paletteSize,
  /** offset of the LZW code size */
  data,
  end,
  left,
  top,
  width,
  height,
  /** in ms */
  delay,
  disposal,
  /** -1 for none */
  transparent,
  isInterlaced,
  /** 1 when the frame does not need the one before it */
  isKey,
}
const INDEX_SIZE = 13;

const DISPOSE_TO_BACKGROUND = 2;
const DISPOSE_TO_PREVIOUS = 3;

/** as little as this is read at once */
const READ_SIZE = 1024 * 1024;

export type GifIndex = {
  width: number;
  height: number;
  frameCount: number;
  frames: Float64Array;
  globalPalette: Uint32Array | null;
  /** whether a picture can need a second one, to go back to */
  hasPrevious: boolean;
};

/** a file that is not a GIF, or has no frame that can be drawn */
export class GifFormatError extends Error {}

/** the parts of a file that were read last */
class GifReader {
  private bytes = new Uint8Array(0);
  private start = 0;

  constructor(private blob: Blob, private onRead?: () => void) {}

  get size() {
    return this.blob.size;
  }

  /** The bytes from `offset`: at least `length` of them, or up to the end of
   * the file. They are gone after the next read. Not a promise when they are
   * there already. */
  read(offset: number, length: number): Uint8Array | Promise<Uint8Array> {
    const end = Math.min(offset + length, this.size);
    if (offset >= this.start && end <= this.start + this.bytes.length) {
      return this.bytes.subarray(offset - this.start);
    }
    return this.load(offset, Math.max(end, offset + READ_SIZE));
  }

  private async load(offset: number, end: number) {
    // first, so that the old bytes are not there while the new ones come
    this.release();
    this.bytes = new Uint8Array(
      await this.blob.slice(offset, end).arrayBuffer(),
    );
    this.start = offset;
    this.onRead?.();
    return this.bytes;
  }

  release() {
    freeBuffer(this.bytes.buffer as ArrayBuffer);
    this.bytes = new Uint8Array(0);
  }
}

/** Gives the memory back now, where the browser can. Else the garbage collector
 * does it later. */
export const freeBuffer = (buffer: ArrayBuffer) => {
  if (buffer.byteLength) {
    (buffer as ArrayBuffer & { transfer?: (size: number) => void }).transfer?.(
      0,
    );
  }
};

const readUint16 = (bytes: Uint8Array, offset: number) =>
  bytes[offset] | (bytes[offset + 1] << 8);

/** RGBA in the order of the bytes, for a little endian machine */
const readPalette = (bytes: Uint8Array, size: number) => {
  const palette = new Uint32Array(256);
  for (let index = 0; index < size; index++) {
    palette[index] =
      (0xff000000 |
        (bytes[index * 3 + 2] << 16) |
        (bytes[index * 3 + 1] << 8) |
        bytes[index * 3]) >>>
      0;
  }
  return palette;
};

/** Finds the frames of the file, without decoding them. */
export const readGifIndex = async (
  blob: Blob,
  onProgress?: () => void,
): Promise<GifIndex> => {
  const reader = new GifReader(blob, onProgress);
  try {
    const index = await scan(reader);
    const unpack = await loadUnpacker();
    const start = get(index, 0, Field.data);
    const end = get(index, 0, Field.end);
    const bytes = await reader.read(start, end - start);
    if (!unpackFrame(unpack, index, 0, bytes.subarray(0, end - start))) {
      throw new GifFormatError("The first frame of the GIF file is broken");
    }
    return index;
  } finally {
    reader.release();
  }
};

const scan = async (reader: GifReader): Promise<GifIndex> => {
  const header = await reader.read(0, 13);
  if (
    header.length < 13 ||
    !/^GIF8[79]a$/.test(String.fromCharCode(...header.subarray(0, 6)))
  ) {
    throw new GifFormatError("Not a GIF file");
  }
  const width = readUint16(header, 6);
  const height = readUint16(header, 8);
  let position = 13;
  let globalPalette: Uint32Array | null = null;
  if (header[10] & 0x80) {
    const size = 2 << (header[10] & 7);
    globalPalette = readPalette(await reader.read(position, size * 3), size);
    position += size * 3;
  }

  const frames: number[] = [];
  let hasPrevious = false;
  let delay = 0;
  let disposal = 0;
  let transparent = -1;

  /** the offset after the blocks, or null when the file ends before */
  const skipBlocks = async (offset: number) => {
    let bytes = await reader.read(offset, 1);
    let index = 0;
    while (true) {
      if (index >= bytes.length) {
        offset += index;
        if (offset >= reader.size) {
          return null;
        }
        bytes = await reader.read(offset, 1);
        index = 0;
      }
      const size = bytes[index];
      index += 1 + size;
      if (!size) {
        return offset + index;
      }
    }
  };

  while (position < reader.size) {
    const block = await reader.read(position, 16);
    if (block[0] === 0x21) {
      if (block[1] === 0xf9 && block[2] >= 4) {
        disposal = (block[3] >> 2) & 7;
        delay = readUint16(block, 4) * 10;
        transparent = block[3] & 1 ? block[6] : -1;
      }
      const next = await skipBlocks(position + 2);
      if (next === null) {
        break;
      }
      position = next;
    } else if (block[0] === 0x2c) {
      const flags = block[9];
      const paletteSize = flags & 0x80 ? 2 << (flags & 7) : 0;
      const data = position + 10 + paletteSize * 3;
      if (block.length < 10 || data >= reader.size) {
        break;
      }
      const frame = {
        left: readUint16(block, 1),
        top: readUint16(block, 3),
        width: readUint16(block, 5),
        height: readUint16(block, 7),
      };
      // `block` is gone after this read. A file that is cut off still shows what
      // it has of its last frame.
      const end = (await skipBlocks(data + 1)) ?? reader.size;
      frames.push(
        paletteSize ? position + 10 : 0,
        paletteSize,
        data,
        end,
        frame.left,
        frame.top,
        frame.width,
        frame.height,
        delay,
        disposal,
        transparent,
        flags & 0x40 ? 1 : 0,
        0,
      );
      hasPrevious ||= disposal === DISPOSE_TO_PREVIOUS;
      position = end;
      delay = 0;
      disposal = 0;
      transparent = -1;
    } else if (block[0] === 0) {
      // some files have more ends of a block than they need
      position++;
    } else {
      // the end, or a broken file
      break;
    }
  }

  const frameCount = frames.length / INDEX_SIZE;
  if (!frameCount || !width || !height) {
    throw new GifFormatError("The GIF file has no frame");
  }
  const index = {
    width,
    height,
    frameCount,
    frames: Float64Array.from(frames),
    globalPalette,
    hasPrevious,
  };
  for (let frame = 0; frame < frameCount; frame++) {
    if (isKeyFrame(index, frame)) {
      index.frames[frame * INDEX_SIZE + Field.isKey] = 1;
    }
  }
  return index;
};

const isKeyFrame = (index: GifIndex, frame: number) => {
  if (frame === 0) {
    return true;
  }
  const coversAll = (at: number) =>
    get(index, at, Field.left) === 0 &&
    get(index, at, Field.top) === 0 &&
    get(index, at, Field.width) >= index.width &&
    get(index, at, Field.height) >= index.height;
  return (
    get(index, frame - 1, Field.disposal) === DISPOSE_TO_BACKGROUND &&
    coversAll(frame - 1)
  );
};

const get = (index: GifIndex, frame: number, field: Field) =>
  index.frames[frame * INDEX_SIZE + field];

/** in ms. A frame with no time shows for 100 ms, as in browsers. */
export const getGifDelays = (index: GifIndex) =>
  Array.from({ length: index.frameCount }, (_, frame) =>
    Math.max(get(index, frame, Field.delay) || 100, 16),
  );

/** Gives the color numbers of the first frame of a small GIF file. */
type UnpackFrame = (
  /** the file, in parts */
  parts: readonly Uint8Array[],
  size: number,
) => Uint8Array | null;

type GifWasmExports = {
  memory: WebAssembly.Memory;
  input: (length: number) => number;
  decode: () => number;
};

let unpacker: Promise<UnpackFrame> | null = null;

/** The Rust crate `gif`, see `gif-wasm`. Its memory holds one packed and one
 * unpacked frame, and never gets smaller: end the worker for that. */
const loadUnpacker = () => {
  unpacker ??= (async () => {
    const { instance } = await WebAssembly.instantiate(
      Uint8Array.from(atob(GIF_WASM), (letter) => letter.charCodeAt(0)),
    );
    const { memory, input, decode } =
      instance.exports as unknown as GifWasmExports;
    return (parts: readonly Uint8Array[], size: number) => {
      let offset = input(parts.reduce((sum, part) => sum + part.length, 0));
      const bytes = new Uint8Array(memory.buffer);
      for (const part of parts) {
        bytes.set(part, offset);
        offset += part.length;
      }
      const output = decode();
      return output ? new Uint8Array(memory.buffer, output, size) : null;
    };
  })();
  return unpacker;
};

/** A frame can be larger than the GIF, but not much. In pixels. */
const MIN_BOX_LIMIT = 1024 * 1024;

/** a GIF file with this frame alone, and two colors: the caller has the real
 * ones */
const unpackFrame = (
  unpack: UnpackFrame,
  index: GifIndex,
  frame: number,
  bytes: Uint8Array,
) => {
  const { width, height } = index;
  const boxWidth = get(index, frame, Field.width);
  const boxHeight = get(index, frame, Field.height);
  if (boxWidth * boxHeight > Math.max(2 * width * height, MIN_BOX_LIMIT)) {
    // a broken file: it would need memory that nobody counts
    return null;
  }
  return unpack(
    [
      // prettier-ignore
      Uint8Array.of(
        0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
        width & 255, width >> 8, height & 255, height >> 8,
        0x80, 0, 0,
        0, 0, 0, 0, 0, 0,
        // The rows stay in the order of the file: the crate cannot read some
        // narrow interlaced frames.
        0x2c, 0, 0, 0, 0,
        boxWidth & 255, boxWidth >> 8, boxHeight & 255, boxHeight >> 8,
        0,
      ),
      bytes,
      Uint8Array.of(0x3b),
    ],
    boxWidth * boxHeight,
  );
};

/** a picture of the whole GIF, as it shows at a frame */
class GifPicture {
  /** -1 for an empty one */
  frame = -1;
  pixels: Uint32Array;
  /** what was under the frame, when it goes away again */
  under: Uint32Array | null = null;
  lastUse = 0;
  /** stays for jumps, and does not go forward itself */
  isKept = false;

  constructor(size: number) {
    this.pixels = new Uint32Array(size);
  }

  copyFrom(other: GifPicture) {
    this.frame = other.frame;
    this.pixels.set(other.pixels);
    this.setUnder(other.under?.slice() ?? null);
  }

  setUnder(under: Uint32Array | null) {
    if (this.under) {
      freeBuffer(this.under.buffer as ArrayBuffer);
    }
    this.under = under;
  }

  free() {
    this.setUnder(null);
    freeBuffer(this.pixels.buffer as ArrayBuffer);
  }
}

export type GifPictureLimit = {
  /** pictures that go forward, at least 1: one for each place in the GIF that
   * plays */
  moving: number;
  /** pictures that stay, spread over the GIF, for jumps */
  kept: number;
};

/** the order of the rows of an interlaced frame: first row, and step */
const PASSES = [
  [0, 8],
  [4, 8],
  [2, 4],
  [1, 2],
];

/** One frame at a time: call `decode` again only after the last call ended. */
export class GifDecoder {
  private reader: GifReader;
  private pictures: GifPicture[] = [];
  private uses = 0;

  constructor(blob: Blob, private index: GifIndex) {
    this.reader = new GifReader(blob);
  }

  /** The pixels of the GIF at `frame`, RGBA. They change with the next call. */
  async decode(frame: number, limit: GifPictureLimit, onProgress?: () => void) {
    if (!(frame >= 0 && frame < this.index.frameCount)) {
      throw new RangeError(`The GIF has no frame ${frame}`);
    }
    this.trim(limit);
    let from = frame;
    while (!get(this.index, from, Field.isKey)) {
      from--;
    }
    const nearest = this.pictures.reduce<GifPicture | null>(
      (best, picture) =>
        picture.frame >= from &&
        picture.frame <= frame &&
        // of two at the same frame, the one that can go on
        (!best ||
          picture.frame > best.frame ||
          (picture.frame === best.frame && best.isKept))
          ? picture
          : best,
      null,
    );
    const picture =
      nearest && !nearest.isKept ? nearest : this.getMovingPicture(limit);
    if (nearest && nearest !== picture) {
      picture.copyFrom(nearest);
    } else if (!nearest) {
      picture.frame = -1;
    }
    picture.lastUse = ++this.uses;

    const { frameCount } = this.index;
    const keepEvery = Math.ceil(frameCount / (limit.kept + 1));
    while (picture.frame !== frame) {
      const next = picture.frame < from ? from : picture.frame + 1;
      try {
        await this.draw(picture, next);
        onProgress?.();
      } catch (error) {
        // it can have a part of the frame
        picture.frame = -1;
        throw error;
      }
      if (limit.kept && next > 0 && next % keepEvery === 0) {
        this.keep(picture, limit);
      }
    }
    return new Uint8ClampedArray(picture.pixels.buffer as ArrayBuffer);
  }

  /** how many pictures it has, for tests */
  get pictureCount() {
    return this.pictures.length;
  }

  free() {
    this.pictures.forEach((picture) => picture.free());
    this.pictures = [];
    this.reader.release();
  }

  private addPicture() {
    const picture = new GifPicture(this.index.width * this.index.height);
    this.pictures.push(picture);
    return picture;
  }

  /** an unused one, or the one that waited longest */
  private getMovingPicture({ moving }: GifPictureLimit) {
    const all = this.pictures.filter(({ isKept }) => !isKept);
    return all.length < Math.max(moving, 1)
      ? this.addPicture()
      : all.reduce((a, b) => (b.lastUse < a.lastUse ? b : a));
  }

  /** frees what is above the limit, the pictures that waited longest first */
  trim({ moving, kept }: GifPictureLimit) {
    const drop = (isKept: boolean, count: number) => {
      const all = this.pictures
        .filter((picture) => picture.isKept === isKept)
        .sort((a, b) => b.lastUse - a.lastUse);
      for (const picture of all.slice(count)) {
        picture.free();
        this.pictures.splice(this.pictures.indexOf(picture), 1);
      }
    };
    drop(false, Math.max(moving, 1));
    drop(true, kept);
  }

  private keep(source: GifPicture, { kept }: GifPictureLimit) {
    const all = this.pictures.filter(({ isKept }) => isKept);
    if (all.some(({ frame }) => frame === source.frame)) {
      return;
    }
    // those of another distance are from before the limit changed
    const picture =
      all.length < kept
        ? this.addPicture()
        : all.reduce((a, b) => (b.lastUse < a.lastUse ? b : a));
    picture.isKept = true;
    picture.lastUse = this.uses;
    picture.copyFrom(source);
  }

  /** turns the picture into the one of `frame`, which is the next one, or needs
   * no other */
  private async draw(picture: GifPicture, frame: number) {
    const { index } = this;
    const start =
      get(index, frame, Field.palette) || get(index, frame, Field.data);
    const end = get(index, frame, Field.end);
    const unpack = await loadUnpacker();
    // before the picture changes: this can fail
    const loaded = this.reader.read(start, end - start);
    const bytes = loaded instanceof Uint8Array ? loaded : await loaded;
    if (bytes.length < end - start) {
      throw new Error("Could not read all of the GIF file");
    }

    if (get(index, frame, Field.isKey)) {
      picture.pixels.fill(0);
      picture.setUnder(null);
    } else {
      this.dispose(picture);
    }

    const { pixels } = picture;
    const left = get(index, frame, Field.left);
    const top = get(index, frame, Field.top);
    const width = get(index, frame, Field.width);
    const height = get(index, frame, Field.height);
    const { right, bottom } = this.getVisibleBox(frame);
    if (get(index, frame, Field.disposal) === DISPOSE_TO_PREVIOUS) {
      picture.setUnder(this.copyBox(pixels, frame));
    }
    picture.frame = frame;

    const palette = get(index, frame, Field.palette)
      ? readPalette(bytes, get(index, frame, Field.paletteSize))
      : index.globalPalette;
    if (!palette) {
      return;
    }
    const colors = unpackFrame(
      unpack,
      index,
      frame,
      bytes.subarray(get(index, frame, Field.data) - start, end - start),
    );
    if (!colors) {
      // a broken frame shows the one before
      return;
    }

    const transparent = get(index, frame, Field.transparent);
    const visibleWidth = Math.max(right - left, 0);
    const drawRow = (row: number, source: number) => {
      const y = top + row;
      if (y >= bottom) {
        return;
      }
      let target = y * index.width + left;
      const sourceEnd = source + visibleWidth;
      if (transparent < 0) {
        while (source < sourceEnd) {
          pixels[target++] = palette[colors[source++]];
        }
      } else {
        while (source < sourceEnd) {
          const color = colors[source++];
          if (color !== transparent) {
            pixels[target] = palette[color];
          }
          target++;
        }
      }
    };
    if (get(index, frame, Field.isInterlaced)) {
      let source = 0;
      for (const [first, step] of PASSES) {
        for (let row = first; row < height; row += step) {
          drawRow(row, source);
          source += width;
        }
      }
    } else {
      for (let row = 0; row < height; row++) {
        drawRow(row, row * width);
      }
    }
  }

  /** takes away the frame that the picture shows, when the next one needs that */
  private dispose(picture: GifPicture) {
    const { index } = this;
    const { frame, pixels, under } = picture;
    const disposal = get(index, frame, Field.disposal);
    if (disposal !== DISPOSE_TO_BACKGROUND && !under) {
      return;
    }
    const { left, top, right, bottom } = this.getVisibleBox(frame);
    const width = Math.max(right - left, 0);
    for (let y = top; y < bottom && width; y++) {
      const target = y * index.width + left;
      if (under) {
        const source = (y - top) * width;
        pixels.set(under.subarray(source, source + width), target);
      } else {
        pixels.fill(0, target, target + width);
      }
    }
    picture.setUnder(null);
  }

  private copyBox(pixels: Uint32Array, frame: number) {
    const { left, top, right, bottom } = this.getVisibleBox(frame);
    const width = Math.max(right - left, 0);
    const copy = new Uint32Array(width * Math.max(bottom - top, 0));
    for (let y = top; y < bottom && width; y++) {
      const source = y * this.index.width + left;
      copy.set(pixels.subarray(source, source + width), (y - top) * width);
    }
    return copy;
  }

  /** the part of the frame that is inside the GIF */
  private getVisibleBox(frame: number) {
    const { index } = this;
    const left = get(index, frame, Field.left);
    const top = get(index, frame, Field.top);
    return {
      left,
      top,
      right: Math.min(left + get(index, frame, Field.width), index.width),
      bottom: Math.min(top + get(index, frame, Field.height), index.height),
    };
  }
}
