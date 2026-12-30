/** Longest side of the middle copy of an image. A file of this size decodes in a
 * tenth of the time of a photo of 12 megapixels. */
export const MIDDLE_SIZE = 1280;

/** a file with more px takes much memory */
export const PHOTO_PIXELS = 3e6;

/**
 * Runs from a `blob:` URL, so that no bundler or host has to know a file.
 *
 * - `probe`: the size and the kind of each file, from its first bytes
 * - `decode`: a picture with at most `size` px on its longest side, as bytes
 *
 * - `thumbnails`: some small files at once, each at the size that it needs
 * - `prepare`: only the middle copy, for later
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
  let file;
  try {
    const scale = size / longest;
    file = await blob.arrayBuffer();
    decoder = new ImageDecoder({
      data: file,
      type: info.type,
      desiredWidth: Math.ceil(info.width * scale),
      desiredHeight: Math.ceil(info.height * scale),
    });
    const { image } = await decoder.decode();
    try {
      return Math.max(image.displayWidth, image.displayHeight) >= Math.floor(size)
        ? await createImageBitmap(image, options)
        : null;
    } finally {
      image.close();
    }
  } catch {
    return null;
  } finally {
    decoder?.close();
    // now, and not when the garbage collector runs
    file?.transfer?.(0);
  }
};

/** The picture of the file, but not all px of it when fewer are enough: at half the
 * size, a photo takes a quarter of the memory. Safari has no other way. Half of it
 * has the same px as a later step from the whole one, and less than half is not
 * better. */
const decodeWhole = (blob, info, size, isStepwise) => {
  const longest = Math.max(info?.width ?? 0, info?.height ?? 0);
  const scale = Math.max(0.5, size / longest);
  if (!isStepwise || !longest || info.isPlain === false || scale >= 1) {
    return createImageBitmap(blob, options);
  }
  return createImageBitmap(blob, {
    ...options,
    resizeWidth: Math.max(1, Math.round(info.width * scale)),
    resizeHeight: Math.max(1, Math.round(info.height * scale)),
    resizeQuality: "low",
  });
};

const scaleTo = (bitmap, width, height, resizeQuality) =>
  createImageBitmap(bitmap, {
    ...options,
    resizeWidth: Math.max(1, Math.round(width)),
    resizeHeight: Math.max(1, Math.round(height)),
    resizeQuality,
  });

/** Half the size, again and again, while it is still at least \`size\`. In one
 * step, a browser mixes two halved pictures, which is softer. The rest of the way
 * is a plain scale. */
const halve = async (bitmap, size, isStepwise) => {
  const { width, height } = bitmap;
  const half = 2 ** Math.floor(Math.log2(Math.max(width, height) / size) + 0.001);
  if (half < 2) {
    return bitmap;
  }
  if (!isStepwise) {
    return scaleTo(bitmap, width / half, height / half, "medium");
  }
  // WebKit and Firefox leave out most px of a large picture when they make it
  // much smaller at once: thin lines turn into dots. Half the size takes in
  // each of them.
  let halved = bitmap;
  for (let part = 2; part <= half; part *= 2) {
    try {
      const next = await scaleTo(halved, width / part, height / part, "low");
      if (halved !== bitmap) { halved.close(); }
      halved = next;
    } catch (error) {
      if (halved !== bitmap) { halved.close(); }
      throw error;
    }
  }
  return halved;
};

let canvas = null;

/** Draws the picture on the canvas of this worker, at most \`size\` px long. Two
 * jobs can take turns here, so \`use\` has to read it at once. */
const draw = async (bitmap, size, isStepwise, use) => {
  const scale = Math.min(1, size / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const source = await halve(bitmap, size, isStepwise);
  canvas ??= new OffscreenCanvas(1, 1);
  try {
    let context;
    try {
      // clears it too
      canvas.width = width;
      canvas.height = height;
      context = canvas.getContext("2d", { willReadFrequently: true });
      context.imageSmoothingQuality = "low";
      context.drawImage(source, 0, 0, width, height);
    } finally {
      if (source !== bitmap) { source.close(); }
    }
    return await use(context, width, height);
  } finally {
    // no picture stays in memory between two jobs, unless another one draws now
    if (canvas.width === width && canvas.height === height) { canvas.width = 0; }
  }
};

/** With the colors multiplied by the alpha, as the graphics chip wants them. */
const premultiply = (data) => {
  const pixels = new Uint32Array(data.buffer);
  for (let i = 0; i < pixels.length; i++) {
    const pixel = pixels[i];
    const alpha = pixel >>> 24;
    if (alpha === 0) {
      pixels[i] = 0;
    } else if (alpha !== 255) {
      const j = i * 4;
      data[j] = (data[j] * alpha + 127) / 255;
      data[j + 1] = (data[j + 1] * alpha + 127) / 255;
      data[j + 2] = (data[j + 2] * alpha + 127) / 255;
    }
  }
};

const forgetLeft = () => {
  if (left?.timer) {
    clearTimeout(left.timer);
    left.bitmap.close();
    left = null;
  }
};

const encodeMiddle = (bitmap, isOpaque, isStepwise) =>
  draw(bitmap, MIDDLE, isStepwise, () =>
    canvas.convertToBlob(
      isOpaque ? { type: "image/jpeg", quality: 0.86 } : { type: "image/png" },
    ),
  );

const makeMiddle = async () => {
  const { id, bitmap, isOpaque, isStepwise } = left;
  left = null;
  try {
    const blob = await encodeMiddle(bitmap, isOpaque, isStepwise);
    self.postMessage({ type: "middle", id, blob });
  } catch {
    // it is only faster with it
  } finally {
    bitmap.close();
  }
};

const decode = async ({ id, blob, info, size, wantsMiddle, isStepwise }) => {
  // on an open board, the first images are here before all files are probed
  info ??= await readInfo(blob).catch(() => null);
  let bitmap = await decodeSmall(blob, info, size);
  const isFull = !bitmap;
  // the middle copy needs its px too
  const least = wantsMiddle === "no" ? size : Math.max(size, MIDDLE);
  bitmap ??= await decodeWhole(blob, info, least, isStepwise);
  const natural = isFull
    ? { width: info?.width ?? bitmap.width, height: info?.height ?? bitmap.height }
    : null;
  const longest = Math.max(natural?.width ?? 0, natural?.height ?? 0);
  let picture;
  try {
    picture = await draw(
      bitmap, size, isStepwise,
      (context, width, height) => context.getImageData(0, 0, width, height),
    );
  } catch (error) {
    bitmap.close();
    throw error;
  }
  const { data, width, height } = picture;
  if (info?.type !== "image/jpeg") { premultiply(data); }
  const makesMiddle = isFull && wantsMiddle !== "no" && longest > MIDDLE * 1.5;
  if (makesMiddle) {
    left = { id, bitmap, isStepwise, isOpaque: info?.type === "image/jpeg", timer: wantsMiddle === "now" ? 0 : setTimeout(makeMiddle, 40) };
  } else {
    bitmap.close();
  }
  self.postMessage({ type: "decoded", id, natural, width, height, pixels: data.buffer }, [data.buffer]);
  if (makesMiddle && wantsMiddle === "now") {
    await makeMiddle();
  }
};

const prepare = async ({ id, blob, info, isStepwise }) => {
  let middle = null;
  let bitmap = null;
  try {
    info ??= await readInfo(blob);
    bitmap = (await decodeSmall(blob, info, MIDDLE)) ?? (await decodeWhole(blob, info, MIDDLE, isStepwise));
    middle = await encodeMiddle(bitmap, info?.type === "image/jpeg", isStepwise);
  } catch {
    // it is only faster with it
  } finally {
    bitmap?.close();
  }
  self.postMessage({ type: "prepared", id, blob: middle });
};

const decodeThumbnails = async ({ files, isStepwise }) => {
  const images = [];
  const buffers = [];
  for (const { id, blob, size } of files) {
    let bitmap = null;
    try {
      bitmap = await createImageBitmap(blob, options);
      const natural = { width: bitmap.width, height: bitmap.height };
      const { data, width, height } = await draw(
        bitmap, size, isStepwise,
        (context, width, height) => context.getImageData(0, 0, width, height),
      );
      if (blob.type !== "image/jpeg") { premultiply(data); }
      images.push({ id, natural, width, height, pixels: data.buffer });
      buffers.push(data.buffer);
    } catch {
      images.push({ id, natural: null });
    } finally {
      bitmap?.close();
    }
  }
  self.postMessage({ type: "thumbnails", images }, buffers);
};

self.onmessage = async ({ data }) => {
  forgetLeft();
  if (data.type === "thumbnails") {
    await decodeThumbnails(data);
    return;
  }
  if (data.type === "prepare") {
    await prepare(data);
    return;
  }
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
  /** RGBA, premultiplied. The page uploads any number of rows at a time. An
   * `ImageBitmap` takes about five times as long there. */
  pixels: ArrayBuffer;
};

/** `natural` is null when the file cannot be read. */
export type DecodedThumbnail = DecodedImage | { id: string; natural: null };

type Message =
  | { type: "thumbnails"; images: DecodedThumbnail[] }
  | ({ type: "decoded" } & DecodedImage)
  | { type: "failed"; id: string }
  | { type: "probed"; infos: [string, ImageInfo | null][] }
  | { type: "middle"; id: string; blob: Blob }
  | { type: "prepared"; id: string; blob: Blob | null };

type Job = {
  ids: string[];
  /** of the file, which the worker has in memory */
  pixels: number;
  timer?: number;
};

/** ms after which a worker that does not answer is replaced */
const JOB_TIMEOUT = 30_000;

export class DecodeWorkers {
  private url: string | null = null;
  private idle: Worker[] = [];
  /** when the last decode of a photo ended */
  lastPhoto = 0;
  /** photos that each worker has decoded */
  private photos = new Map<Worker, number>();
  private busy = new Map<Worker, Job>();
  /** workers with thumbnails */
  private batches = 0;
  private probes = new Set<Worker>();

  constructor(
    private readonly window: Window & typeof globalThis,
    private readonly limits: {
      workers: number;
      /** of them, while the view moves */
      moving: number;
      pixels: number;
      /** A worker ends after that many photos, and a new one starts when it is
       * needed. That gives back all memory that it still holds. */
      photos: number;
    },
    private readonly on: {
      decoded: (image: DecodedImage) => void;
      failed: (id: string) => void;
      probed: (infos: [string, ImageInfo | null][]) => void;
      middle: (id: string, blob: Blob) => void;
      prepared: (id: string, blob: Blob | null) => void;
      thumbnails: (images: DecodedThumbnail[]) => void;
      noWorker: () => void;
    },
  ) {}

  isBusy(id: string) {
    for (const job of this.busy.values()) {
      if (job.ids.includes(id)) {
        return true;
      }
    }
    return false;
  }

  /** Whether one of them has a photo in memory. */
  hasPhoto() {
    return [...this.busy.values()].some(({ pixels }) => pixels > PHOTO_PIXELS);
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

  /** While the view moves, one worker at most: an original is worth more then. */
  canStartThumbnails(isMoving: boolean) {
    return this.hasFreeWorker(isMoving) && (!isMoving || !this.batches);
  }

  /** Fewer while the view moves: the page and the graphics chip need the
   * processor then too. */
  hasFreeWorker(isMoving: boolean) {
    const { workers, moving } = this.limits;
    return this.busy.size < (isMoving ? Math.min(moving, workers) : workers);
  }

  /** `failure`: what counts as the answer when none comes. One stuck worker
   * would else keep its place, on iOS that of the only photo. */
  private setBusy(
    worker: Worker,
    ids: string[],
    pixels: number,
    failure: Message,
  ) {
    const job: Job = { ids, pixels };
    this.busy.set(worker, job);
    const wait = () => {
      const start = performance.now();
      job.timer = this.window.setTimeout(() => {
        if (
          this.window.document.hidden ||
          performance.now() - start > JOB_TIMEOUT * 1.5
        ) {
          // the browser stopped the page, and the worker with it
          wait();
        } else {
          this.take(worker, failure, true);
        }
      }, JOB_TIMEOUT);
    };
    wait();
  }

  start(job: DecodeJob, pixels: number) {
    const worker = this.idle.pop() ?? this.create();
    if (worker) {
      this.setBusy(worker, [job.id], pixels, { type: "failed", id: job.id });
      worker.postMessage({ type: "decode", ...job });
    }
  }

  prepare(job: Pick<DecodeJob, "id" | "blob" | "info" | "isStepwise">) {
    const worker = this.idle.pop() ?? this.create();
    if (worker) {
      const pixels = job.info ? job.info.width * job.info.height : 12e6;
      this.setBusy(worker, [job.id], pixels, {
        type: "prepared",
        id: job.id,
        blob: null,
      });
      worker.postMessage({ type: "prepare", ...job });
    }
  }

  startThumbnails(
    files: { id: string; blob: Blob; size: number }[],
    isStepwise: boolean,
  ) {
    const worker = this.idle.pop() ?? this.create();
    if (worker) {
      this.batches++;
      const ids = files.map(({ id }) => id);
      this.setBusy(worker, ids, 0, {
        type: "thumbnails",
        images: ids.map((id) => ({ id, natural: null })),
      });
      worker.postMessage({ type: "thumbnails", files, isStepwise });
    }
  }

  /** Gives back the memory of the workers that have nothing to do. New ones start
   * with the next job. */
  endIdle() {
    for (const worker of this.idle) {
      worker.terminate();
      this.photos.delete(worker);
    }
    this.idle = [];
  }

  readInfos(files: { id: string; blob: Blob }[]) {
    const worker = this.create();
    if (worker) {
      this.probes.add(worker);
      worker.postMessage({ type: "probe", files });
    }
  }

  /** Starts the workers, which takes longer than the first decode does. */
  warmUp() {
    while (this.idle.length + this.busy.size < this.limits.workers) {
      const worker = this.create();
      if (!worker) {
        return;
      }
      this.idle.push(worker);
    }
  }

  private create() {
    const { URL, Blob, Worker } = this.window;
    try {
      this.url ??= URL.createObjectURL(
        new Blob([DECODE_WORKER_SOURCE], { type: "text/javascript" }),
      );
      const worker = new Worker(this.url);
      worker.onmessage = ({ data }: MessageEvent<Message>) =>
        this.take(worker, data);
      worker.onerror = () => this.on.noWorker();
      return worker;
    } catch {
      this.on.noWorker();
      return null;
    }
  }

  private take(worker: Worker, data: Message, isStuck = false) {
    if (data.type === "probed") {
      // each has one job only
      this.probes.delete(worker);
      worker.terminate();
      this.on.probed(data.infos);
      return;
    }
    if (data.type === "middle") {
      this.on.middle(data.id, data.blob);
      return;
    }
    const job = this.busy.get(worker);
    const isPhoto = (job?.pixels ?? 0) > PHOTO_PIXELS;
    this.window.clearTimeout(job?.timer);
    this.busy.delete(worker);
    if (isPhoto) {
      this.lastPhoto = performance.now();
      this.photos.set(worker, (this.photos.get(worker) ?? 0) + 1);
    }
    if (
      isStuck ||
      (this.photos.get(worker) ?? 0) >= this.limits.photos ||
      // see `endIdle`
      this.window.document.hidden
    ) {
      this.photos.delete(worker);
      worker.terminate();
    } else {
      this.idle.push(worker);
    }
    if (data.type === "thumbnails") {
      this.batches--;
      this.on.thumbnails(data.images);
    } else if (data.type === "prepared") {
      this.on.prepared(data.id, data.blob);
    } else if (data.type === "decoded") {
      this.on.decoded(data);
    } else {
      this.on.failed(data.id);
    }
  }

  destroy() {
    for (const worker of [...this.idle, ...this.busy.keys(), ...this.probes]) {
      worker.terminate();
    }
    this.idle = [];
    for (const { timer } of this.busy.values()) {
      this.window.clearTimeout(timer);
    }
    this.busy.clear();
    this.probes.clear();
    if (this.url) {
      this.window.URL.revokeObjectURL(this.url);
      this.url = null;
    }
  }
}
