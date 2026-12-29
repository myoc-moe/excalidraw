/** The longest side of a size of an image. 0 stands for the full size. */
export type Level = number;

/** Up to this one, sizes are stretched to a square, so that the images can share
 * a texture. */
export const MAX_SHARED_LEVEL = 256;

export type DecodedLevel = { level: Level; bitmap: ImageBitmap };
export type Decoded = {
  width: number;
  height: number;
  levels: DecodedLevel[];
};

/** Text and not a file, like `REDUCED_IMAGE_WORKER_SOURCE`. */
const SOURCE = `
self.onmessage = async ({ data: { id, blob, levels, maxSize } }) => {
  try {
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

export type DecodeJob = {
  /** a bitmap is a thumbnail that is loaded already */
  blob: Blob | ImageBitmap;
  levels: Level[];
  onDone: (result: Decoded | null) => void;
};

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

  get hasIdle() {
    return this.idle.length > 0;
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
