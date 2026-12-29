/** Longest side of the middle copy of an image. A file of this size decodes in a
 * tenth of the time of a photo of 12 megapixels. */
export const MIDDLE_SIZE = 1280;

/**
 * Runs from a `blob:` URL, so that no bundler or host has to know a file.
 *
 * - `probe`: the size and the kind of each file, from its first bytes
 * - `decode`: a picture with at most `size` px on its longest side, in strips
 *
 * After a decode of an original, with nothing else to do, it makes the middle
 * copy of it from the pixels that are there already.
 */
export const DECODE_WORKER_SOURCE = `
const options = { premultiplyAlpha: "premultiply" };
const MIDDLE = ${MIDDLE_SIZE};
let left = null;

const readJpeg = (view) => {
  let at = 2;
  const info = { type: "image/jpeg", isTurned: false, isPlain: true };
  while (at + 9 < view.byteLength) {
    if (view.getUint8(at) !== 0xff) { at++; continue; }
    const marker = view.getUint8(at + 1);
    if (marker === 0xff) { at++; continue; }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 1) { at += 2; continue; }
    const length = view.getUint16(at + 2);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      info.height = view.getUint16(at + 5);
      info.width = view.getUint16(at + 7);
      if (info.isTurned) { [info.width, info.height] = [info.height, info.width]; }
      return info;
    }
    if (marker === 0xe1 && at + 20 < view.byteLength && view.getUint32(at + 4) === 0x45786966) {
      const start = at + 10;
      const little = view.getUint16(start) === 0x4949;
      const ifd = start + view.getUint32(start + 4, little);
      if (ifd + 2 < view.byteLength) {
        const count = view.getUint16(ifd, little);
        for (let i = 0; i < count && ifd + 14 + i * 12 < view.byteLength; i++) {
          if (view.getUint16(ifd + 2 + i * 12, little) === 0x112) {
            const orientation = view.getUint16(ifd + 10 + i * 12, little);
            info.isTurned = orientation > 4;
            if (orientation > 1) { info.isPlain = false; }
          }
        }
      }
    }
    if (marker === 0xe2) {
      // another color profile than sRGB: only the slower way converts it
      const end = Math.min(at + 2 + length, view.byteLength, at + 700);
      let text = "";
      for (let i = at + 4; i < end; i++) {
        const code = view.getUint8(i);
        if (code) { text += String.fromCharCode(code); }
      }
      if (text.startsWith("ICC_PROFILE") && !text.includes("sRGB")) { info.isPlain = false; }
    }
    at += 2 + length;
  }
  return null;
};

const readInfo = async (blob) => {
  const view = new DataView(await blob.slice(0, 131072).arrayBuffer());
  if (view.byteLength < 30) { return null; }
  if (view.getUint16(0) === 0xffd8) { return readJpeg(view); }
  if (view.getUint32(0) === 0x89504e47) {
    return { type: "image/png", width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57454250) {
    const kind = view.getUint32(12);
    if (kind === 0x56503858) {
      const read = (at) => 1 + view.getUint8(at) + (view.getUint8(at + 1) << 8) + (view.getUint8(at + 2) << 16);
      return { type: "image/webp", width: read(24), height: read(27) };
    }
    if (kind === 0x5650384c) {
      const bits = view.getUint32(21, true);
      return { type: "image/webp", width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
    return { type: "image/webp", width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
  }
  return null;
};

/** JPEG can leave out the detail while it decodes. */
const decodeSmall = async (blob, info, size) => {
  const longest = Math.max(info?.width ?? 0, info?.height ?? 0);
  if (!self.ImageDecoder || info?.type !== "image/jpeg" || !info.isPlain || size > longest / 2) { return null; }
  let decoder;
  try {
    const scale = size / longest;
    decoder = new ImageDecoder({
      data: await blob.arrayBuffer(),
      type: info.type,
      desiredWidth: Math.ceil(info.width * scale),
      desiredHeight: Math.ceil(info.height * scale),
    });
    const { image } = await decoder.decode();
    try {
      return Math.max(image.displayWidth, image.displayHeight) >= size - 1
        ? await createImageBitmap(image, options)
        : null;
    } finally {
      image.close();
    }
  } catch {
    return null;
  } finally {
    decoder?.close();
  }
};

const scaleTo = (bitmap, width, height, resizeQuality) =>
  createImageBitmap(bitmap, {
    ...options,
    resizeWidth: Math.max(1, Math.round(width)),
    resizeHeight: Math.max(1, Math.round(height)),
    resizeQuality,
  });

/** Halves first and then goes to the size. In one step, a browser mixes two
 * halved pictures, which is softer. */
const resize = async (bitmap, size, isStepwise) => {
  const { width, height } = bitmap;
  const longest = Math.max(width, height);
  const half = 2 ** Math.floor(Math.log2(longest / size) + 0.001);
  const scale = size / longest;
  if (half < 2) {
    return scaleTo(bitmap, width * scale, height * scale, "low");
  }
  let halved;
  if (isStepwise) {
    // WebKit and Firefox leave out most px of a large picture when they make it
    // much smaller at once: thin lines turn into dots. Half the size takes in
    // each of them.
    halved = bitmap;
    for (let part = 2; part <= half; part *= 2) {
      const next = await scaleTo(halved, width / part, height / part, "low");
      if (halved !== bitmap) { halved.close(); }
      halved = next;
    }
  } else {
    halved = await scaleTo(bitmap, width / half, height / half, "medium");
  }
  if (Math.max(halved.width, halved.height) <= size * 1.01) {
    return halved;
  }
  const result = await scaleTo(halved, width * scale, height * scale, "low");
  halved.close();
  return result;
};

const forgetLeft = () => {
  if (left?.timer) {
    clearTimeout(left.timer);
    left.bitmap.close();
    left = null;
  }
};

const makeMiddle = async () => {
  const { id, bitmap, isOpaque, isStepwise } = left;
  left = null;
  let small;
  try {
    small = await resize(bitmap, MIDDLE, isStepwise);
    const canvas = new OffscreenCanvas(small.width, small.height);
    canvas.getContext("2d").drawImage(small, 0, 0);
    const blob = await canvas.convertToBlob(
      isOpaque ? { type: "image/jpeg", quality: 0.92 } : { type: "image/png" },
    );
    canvas.width = 0;
    self.postMessage({ type: "middle", id, blob });
  } catch {
    // it is only faster with it
  } finally {
    small?.close();
    bitmap.close();
  }
};

const decode = async ({ id, blob, info, size, stripPixels, wantsMiddle, isStepwise }) => {
  let bitmap = await decodeSmall(blob, info, size);
  const isFull = !bitmap;
  bitmap ??= await createImageBitmap(blob, options);
  const natural = isFull ? { width: bitmap.width, height: bitmap.height } : null;
  const longest = Math.max(bitmap.width, bitmap.height);
  const source = longest > size * 1.02 ? await resize(bitmap, size, isStepwise) : bitmap;
  const { width, height } = source;
  const rows = Math.max(1, Math.floor(stripPixels / width));
  const strips = [];
  for (let y = 0; y < height; y += rows) {
    strips.push({
      y,
      bitmap: await createImageBitmap(source, 0, y, width, Math.min(rows, height - y), options),
    });
  }
  if (source !== bitmap) { source.close(); }
  const makesMiddle = isFull && wantsMiddle !== "no" && longest > MIDDLE * 1.5;
  if (makesMiddle) {
    left = { id, bitmap, isStepwise, isOpaque: info?.type === "image/jpeg", timer: wantsMiddle === "now" ? 0 : setTimeout(makeMiddle, 40) };
  } else {
    bitmap.close();
  }
  self.postMessage({ type: "decoded", id, natural, width, height, strips }, strips.map(({ bitmap }) => bitmap));
  if (makesMiddle && wantsMiddle === "now") {
    await makeMiddle();
  }
};

self.onmessage = async ({ data }) => {
  forgetLeft();
  if (data.type === "probe") {
    const infos = [];
    for (const { id, blob } of data.files) {
      infos.push([id, await readInfo(blob).catch(() => null)]);
    }
    self.postMessage({ type: "probed", infos });
    return;
  }
  try {
    await decode(data);
  } catch (error) {
    self.postMessage({ type: "failed", id: data.id, error: String(error) });
  }
};
`;

export type ImageInfo = {
  type: string;
  width: number;
  height: number;
  isPlain?: boolean;
};

export type DecodeJob = {
  id: string;
  blob: Blob;
  info: ImageInfo | null;
  /** longest side in px */
  size: number;
  stripPixels: number;
  /** `idle`: when the worker has nothing else to do after it */
  wantsMiddle: "no" | "idle" | "now";
  /** not in Chromium, which makes a small picture from all px at once */
  isStepwise: boolean;
};

export type DecodedImage = {
  id: string;
  /** null when the file was not decoded at its full size */
  natural: { width: number; height: number } | null;
  width: number;
  height: number;
  strips: { y: number; bitmap: ImageBitmap }[];
};

type Message =
  | ({ type: "decoded" } & DecodedImage)
  | { type: "failed"; id: string }
  | { type: "probed"; infos: [string, ImageInfo | null][] }
  | { type: "middle"; id: string; blob: Blob };

export class DecodeWorkers {
  private url: string | null = null;
  private idle: Worker[] = [];
  /** the pixels of the file that each worker has in memory */
  private busy = new Map<Worker, { id: string; pixels: number }>();
  private probe: Worker | null = null;

  constructor(
    private readonly window: Window & typeof globalThis,
    private readonly limits: { workers: number; pixels: number },
    private readonly on: {
      decoded: (image: DecodedImage) => void;
      failed: (id: string) => void;
      probed: (infos: [string, ImageInfo | null][]) => void;
      middle: (id: string, blob: Blob) => void;
      noWorker: () => void;
    },
  ) {}

  isBusy(id: string) {
    for (const job of this.busy.values()) {
      if (job.id === id) {
        return true;
      }
    }
    return false;
  }

  get running() {
    return this.busy.size;
  }

  canStart(pixels: number) {
    if (!this.busy.size) {
      return true;
    }
    let sum = pixels;
    for (const job of this.busy.values()) {
      sum += job.pixels;
    }
    return this.busy.size < this.limits.workers && sum <= this.limits.pixels;
  }

  /** Fewer while the view moves: the page and the graphics chip need the
   * processor then too. */
  hasFreeWorker(isMoving: boolean) {
    const { workers } = this.limits;
    return (
      this.busy.size <
      (isMoving ? Math.max(1, Math.ceil(workers / 2)) : workers)
    );
  }

  start(job: DecodeJob, pixels: number) {
    const worker = this.idle.pop() ?? this.create();
    if (worker) {
      this.busy.set(worker, { id: job.id, pixels });
      worker.postMessage({ type: "decode", ...job });
    }
  }

  readInfos(files: { id: string; blob: Blob }[]) {
    this.probe ??= this.create();
    this.probe?.postMessage({ type: "probe", files });
  }

  private create() {
    const { URL, Blob, Worker } = this.window;
    try {
      this.url ??= URL.createObjectURL(
        new Blob([DECODE_WORKER_SOURCE], { type: "text/javascript" }),
      );
      const worker = new Worker(this.url);
      worker.onmessage = ({ data }: MessageEvent<Message>) => {
        if (data.type === "probed") {
          this.on.probed(data.infos);
          return;
        }
        if (data.type === "middle") {
          this.on.middle(data.id, data.blob);
          return;
        }
        this.busy.delete(worker);
        this.idle.push(worker);
        if (data.type === "decoded") {
          this.on.decoded(data);
        } else {
          this.on.failed(data.id);
        }
      };
      worker.onerror = () => this.on.noWorker();
      return worker;
    } catch {
      this.on.noWorker();
      return null;
    }
  }

  destroy() {
    for (const worker of [...this.idle, ...this.busy.keys(), this.probe]) {
      worker?.terminate();
    }
    this.idle = [];
    this.busy.clear();
    this.probe = null;
    if (this.url) {
      this.window.URL.revokeObjectURL(this.url);
      this.url = null;
    }
  }
}
