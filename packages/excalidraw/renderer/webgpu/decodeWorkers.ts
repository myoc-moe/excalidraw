/** The longest side of a size of an image. 0 stands for the full size. */
export type Level = number;

/** Up to this one, sizes are stretched to a square, so that the images can share
 * a texture. */
export const MAX_SHARED_LEVEL = 512;

export type DecodedLevel = { level: Level; bitmap: ImageBitmap };
export type Decoded = {
  width: number;
  height: number;
  levels: DecodedLevel[];
};

/** Text and not a file, like `REDUCED_IMAGE_WORKER_SOURCE`. */
const SOURCE = `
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

/** JPEG can leave out the detail while it decodes, which takes a fraction of the
 * time. Null when that is not possible. */
const decodeSmall = async (blob, size) => {
  if (!self.ImageDecoder || blob.type !== "image/jpeg") { return null; }
  let decoder;
  try {
    const head = new DataView(await blob.slice(0, 131072).arrayBuffer());
    const info = readJpeg(head);
    const longest = Math.max(info?.width ?? 0, info?.height ?? 0);
    if (!info?.isPlain || size > longest / 2) { return null; }
    const scale = size / longest;
    decoder = new ImageDecoder({
      data: await blob.arrayBuffer(),
      type: blob.type,
      desiredWidth: Math.ceil(info.width * scale),
      desiredHeight: Math.ceil(info.height * scale),
    });
    const { image } = await decoder.decode();
    try {
      return Math.max(image.displayWidth, image.displayHeight) >= size - 1
        ? { bitmap: await createImageBitmap(image), width: info.width, height: info.height }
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

// The last files that a part was cut from: the next part of a pan comes from the
// same one.
const kept = [];
let timer = 0;
const getKept = async (key, blob) => {
  let entry = kept.find((other) => other.key === key);
  if (!entry) {
    while (kept.length > 1) {
      kept.shift().bitmap.close();
    }
    entry = { key, bitmap: await createImageBitmap(blob) };
    kept.push(entry);
  }
  clearTimeout(timer);
  timer = setTimeout(() => {
    kept.splice(0).forEach(({ bitmap }) => bitmap.close());
  }, 8000);
  return entry.bitmap;
};
const cut = async ({ key, blob, part, density }) => {
  const full = await getKept(key, blob);
  const x = Math.floor(part[0] * full.width);
  const y = Math.floor(part[1] * full.height);
  const width = Math.max(1, Math.min(full.width, Math.ceil(part[2] * full.width)) - x);
  const height = Math.max(1, Math.min(full.height, Math.ceil(part[3] * full.height)) - y);
  const scale = Math.min(1, density / Math.max(full.width, full.height));
  const bitmap = await createImageBitmap(full, x, y, width, height, {
    resizeWidth: Math.max(1, Math.round(width * scale)),
    resizeHeight: Math.max(1, Math.round(height * scale)),
    resizeQuality: "high",
  });
  return {
    bitmap,
    part: [
      x / full.width,
      y / full.height,
      (x + width) / full.width,
      (y + height) / full.height,
    ],
  };
};
self.onmessage = async ({ data }) => {
  const { id, blob, levels, maxSize } = data;
  try {
    if (data.part) {
      const result = await cut(data);
      self.postMessage({ id, result }, [result.bitmap]);
      return;
    }
    const small = levels.includes(0)
      ? null
      : await decodeSmall(blob, Math.max(...levels));
    const full = small?.bitmap ?? (await createImageBitmap(blob));
    // of the file
    const { width, height } = small ?? full;
    const longest = Math.max(width, height);
    const resize = (width, height) =>
      createImageBitmap(full, {
        resizeWidth: Math.max(1, Math.round(width)),
        resizeHeight: Math.max(1, Math.round(height)),
        resizeQuality: "high",
      });
    const made = [];
    let isFullUsed = false;
    for (const level of levels) {
      if (small && level > ${MAX_SHARED_LEVEL}) {
        // it has this size already, and is the last one
        isFullUsed = true;
        made.push({ level, bitmap: full });
        continue;
      }
      if (level && level <= ${MAX_SHARED_LEVEL}) {
        made.push({ level, bitmap: await resize(level, level) });
        continue;
      }
      const scale = Math.min(1, (level || maxSize) / longest, maxSize / longest);
      if (scale < 1) {
        made.push({ level, bitmap: await resize(width * scale, height * scale) });
      } else if (!isFullUsed) {
        isFullUsed = true;
        made.push({ level: 0, bitmap: full });
      }
    }
    if (!isFullUsed) {
      full.close();
    }
    self.postMessage(
      { id, result: { width, height, levels: made } },
      made.map(({ bitmap }) => bitmap),
    );
  } catch (error) {
    self.postMessage({ id, error: String(error) });
  }
};
`;

/** of an image, from 0 to 1 */
export type Part = readonly [x1: number, y1: number, x2: number, y2: number];
export type DecodedPart = { bitmap: ImageBitmap; part: Part };

export type DecodeJob = {
  /** a bitmap is a thumbnail that is loaded already */
  blob: Blob | ImageBitmap;
  levels: Level[];
  onDone: (result: Decoded | null) => void;
};

/** Cuts a part out of large photos: the view shows only that at a high zoom. */
export class PartWorker {
  private readonly worker: Worker;
  private readonly url: string;
  private onDone: ((result: DecodedPart | null) => void) | null = null;
  private nextKey = 1;
  private readonly keys = new WeakMap<Blob, number>();

  constructor(ownerWindow: Window & typeof globalThis) {
    this.url = ownerWindow.URL.createObjectURL(
      new ownerWindow.Blob([SOURCE], { type: "text/javascript" }),
    );
    this.worker = new ownerWindow.Worker(this.url);
    const finish = (result: DecodedPart | null) => {
      const { onDone } = this;
      this.onDone = null;
      onDone?.(result);
    };
    this.worker.onmessage = ({ data }) => finish(data.result ?? null);
    this.worker.onerror = () => finish(null);
  }

  get isBusy() {
    return !!this.onDone;
  }

  run(
    blob: Blob,
    part: Part,
    /** px that the longest side of the whole image has at this size */
    density: number,
    onDone: (result: DecodedPart | null) => void,
  ) {
    let key = this.keys.get(blob);
    if (!key) {
      key = this.nextKey++;
      this.keys.set(blob, key);
    }
    this.onDone = onDone;
    this.worker.postMessage({ key, blob, part, density });
  }

  destroy() {
    this.onDone = null;
    this.worker.terminate();
    URL.revokeObjectURL(this.url);
  }
}

/** A few workers that stay. */
export class DecodeWorkers {
  private readonly workers: { worker: Worker; jobs: Map<number, DecodeJob> }[] =
    [];
  private readonly url: string;
  private nextId = 1;

  constructor(
    ownerWindow: Window & typeof globalThis,
    count: number,
    private readonly maxSize: number,
    /** Jobs that a worker has at once. More than one for small files: it would
     * wait for the page after each of them. */
    private readonly depth = 1,
  ) {
    this.url = ownerWindow.URL.createObjectURL(
      new ownerWindow.Blob([SOURCE], { type: "text/javascript" }),
    );
    for (let index = 0; index < count; index++) {
      const worker = new ownerWindow.Worker(this.url);
      const jobs = new Map<number, DecodeJob>();
      worker.onmessage = ({ data }) => {
        const job = jobs.get(data.id);
        jobs.delete(data.id);
        job?.onDone(data.result ?? null);
      };
      worker.onerror = () => {
        const failed = [...jobs.values()];
        jobs.clear();
        failed.forEach(({ onDone }) => onDone(null));
      };
      this.workers.push({ worker, jobs });
    }
  }

  /** how many more jobs can start */
  get freeCount() {
    return this.workers.reduce(
      (sum, { jobs }) => sum + this.depth - jobs.size,
      0,
    );
  }

  run(job: DecodeJob) {
    const { worker, jobs } = this.workers.reduce((a, b) =>
      b.jobs.size < a.jobs.size ? b : a,
    );
    const id = this.nextId++;
    jobs.set(id, job);
    worker.postMessage({
      id,
      blob: job.blob,
      levels: job.levels,
      maxSize: this.maxSize,
    });
  }

  destroy() {
    for (const { worker, jobs } of this.workers) {
      jobs.clear();
      worker.terminate();
    }
    URL.revokeObjectURL(this.url);
  }
}
