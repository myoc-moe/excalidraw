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
    const full = await createImageBitmap(blob);
    const { width, height } = full;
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
  private readonly idle: Worker[] = [];
  private readonly all: Worker[] = [];
  private readonly running = new Map<Worker, DecodeJob>();
  private readonly url: string;

  constructor(
    ownerWindow: Window & typeof globalThis,
    count: number,
    private readonly maxSize: number,
  ) {
    this.url = ownerWindow.URL.createObjectURL(
      new ownerWindow.Blob([SOURCE], { type: "text/javascript" }),
    );
    for (let index = 0; index < count; index++) {
      const worker = new ownerWindow.Worker(this.url);
      worker.onmessage = ({ data }) => this.finish(worker, data.result ?? null);
      worker.onerror = () => this.finish(worker, null);
      this.idle.push(worker);
      this.all.push(worker);
    }
  }

  get idleCount() {
    return this.idle.length;
  }

  run(job: DecodeJob) {
    const worker = this.idle.pop()!;
    this.running.set(worker, job);
    worker.postMessage({
      blob: job.blob,
      levels: job.levels,
      maxSize: this.maxSize,
    });
  }

  private finish(worker: Worker, result: Decoded | null) {
    const job = this.running.get(worker);
    if (job) {
      this.running.delete(worker);
      this.idle.push(worker);
      job.onDone(result);
    }
  }

  destroy() {
    this.running.clear();
    this.all.forEach((worker) => worker.terminate());
    URL.revokeObjectURL(this.url);
  }
}
