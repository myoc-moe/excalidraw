/** Rows of a large picture, so that no frame has to upload all of it. */
export type DecodedLevel = {
  level: number;
  width: number;
  height: number;
  strips: { y: number; bitmap: ImageBitmap }[];
};

export type Decoded = {
  natural: { width: number; height: number };
  levels: DecodedLevel[];
};

type Job = {
  id: string;
  blob: Blob;
  /** place in the list of sizes, and the longest side in px */
  sizes: { level: number; size: number }[];
  onDone: (result: Decoded | null) => void;
};

/** about 4 MB */
const STRIP_PIXELS = 1024 * 1024;

/** The file is decoded once, and each size is made from it: no browser keeps the
 * large picture after that. */
const WORKER_SOURCE = `
const options = { premultiplyAlpha: "premultiply" };
self.onmessage = async ({ data: { id, blob, sizes } }) => {
  let full;
  try {
    full = await createImageBitmap(blob, options);
    const natural = { width: full.width, height: full.height };
    const levels = [];
    for (const { level, size } of sizes) {
      const scale = Math.min(1, size / Math.max(full.width, full.height));
      const width = Math.max(1, Math.round(full.width * scale));
      const height = Math.max(1, Math.round(full.height * scale));
      const bitmap =
        scale < 1
          ? await createImageBitmap(full, {
              ...options,
              resizeWidth: width,
              resizeHeight: height,
              resizeQuality: "medium",
            })
          : full;
      const rows = Math.max(1, Math.floor(${STRIP_PIXELS} / width));
      const strips = [];
      for (let y = 0; y < height; y += rows) {
        strips.push({
          y,
          bitmap: await createImageBitmap(
            bitmap, 0, y, width, Math.min(rows, height - y), options,
          ),
        });
      }
      if (bitmap !== full) {
        bitmap.close();
      }
      levels.push({ level, width, height, strips });
    }
    self.postMessage(
      { id, natural, levels },
      levels.flatMap(({ strips }) => strips.map(({ bitmap }) => bitmap)),
    );
  } catch (error) {
    self.postMessage({ id, error: String(error) });
  } finally {
    full?.close();
  }
};
`;

export class ImageDecoder {
  private url: string | null = null;
  private idle: Worker[] = [];
  private busy = new Map<Worker, Job>();

  constructor(
    private readonly window: Window & typeof globalThis,
    private readonly maxWorkers: number,
    private readonly onNoWorker: () => void,
  ) {}

  get running() {
    return this.busy.size;
  }

  isRunning(id: string) {
    for (const job of this.busy.values()) {
      if (job.id === id) {
        return true;
      }
    }
    return false;
  }

  hasRoom() {
    return this.busy.size < this.maxWorkers;
  }

  start(job: Job) {
    const worker = this.idle.pop() ?? this.create();
    if (!worker) {
      return;
    }
    this.busy.set(worker, job);
    const { id, blob, sizes } = job;
    worker.postMessage({ id, blob, sizes });
  }

  private create() {
    const { URL, Blob, Worker } = this.window;
    try {
      this.url ??= URL.createObjectURL(
        new Blob([WORKER_SOURCE], { type: "text/javascript" }),
      );
      const worker = new Worker(this.url);
      worker.onmessage = ({ data }) => {
        const job = this.busy.get(worker);
        this.busy.delete(worker);
        this.idle.push(worker);
        job?.onDone("error" in data ? null : data);
      };
      worker.onerror = () => this.onNoWorker();
      return worker;
    } catch {
      this.onNoWorker();
      return null;
    }
  }

  destroy() {
    for (const worker of [...this.idle, ...this.busy.keys()]) {
      worker.terminate();
    }
    this.idle = [];
    this.busy.clear();
    if (this.url) {
      this.window.URL.revokeObjectURL(this.url);
      this.url = null;
    }
  }
}
