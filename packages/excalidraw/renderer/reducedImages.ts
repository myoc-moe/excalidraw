import { isAndroid, isIOS, isWebKit } from "@excalidraw/common";

/**
 * MyOC: smaller copies of large images, decoded in workers.
 *
 * Chromium decodes a large image on the main thread when it draws it to a
 * canvas, 45 to 85 ms each. A copy at the size that Chromium would scale from
 * anyway looks the same and draws in a few ms. WebKit gets the same copies.
 */

type ResizeStep = Readonly<{
  /** the size of the source when not set */
  size?: Readonly<{ width: number; height: number }>;
  quality?: "low" | "medium";
}>;

export type ReducedImageRequest = Readonly<{
  /** same image and same level: same key */
  key: string;
  image: HTMLImageElement;
  /** the file of the image */
  blob: Blob;
  steps: readonly ResizeStep[];
}>;

/** Each worker holds an image at full size for a moment, and phones have the
 * least memory for that. */
const getWorkerCount = () => (isAndroid || isIOS ? 2 : 3);
const NO_WORKER =
  "no worker could start. A Content-Security-Policy needs `worker-src blob:`";
/** a worker that takes longer is taken for dead (the system can stop one
 * without an event) */
const WORKER_TIMEOUT = 10_000;
export const REDUCED_IMAGES_MAX_BYTES = 48 * 1024 * 1024;

/**
 * How many times the image can be halved with both sides still at least as
 * large as the target (in device pixels).
 */
export const getReductionLevel = (
  natural: { width: number; height: number },
  target: { width: number; height: number },
) => {
  let level = 0;
  while (
    Math.max(natural.width, natural.height) > 2 ** level &&
    Math.ceil(natural.width / 2 ** (level + 1)) >= target.width &&
    Math.ceil(natural.height / 2 ** (level + 1)) >= target.height
  ) {
    level++;
  }
  return level;
};

/**
 * The resizes that give the picture Chromium itself makes at that level. A
 * size that does not halve evenly needs two of them, else the copy is shifted
 * by a part of a pixel.
 */
export const getReductionSteps = (
  { width, height }: { width: number; height: number },
  level: number,
): readonly ResizeStep[] => {
  const scale = 2 ** level;
  if (level === 0) {
    return [{}];
  }
  if (width % scale === 0 && height % scale === 0) {
    return [
      {
        size: { width: width / scale, height: height / scale },
        quality: "medium",
      },
    ];
  }
  const previousScale = scale / 2;
  return [
    level === 1
      ? {}
      : {
          size: {
            width: Math.max(1, Math.floor(width / previousScale)),
            height: Math.max(1, Math.floor(height / previousScale)),
          },
          quality: "medium",
        },
    {
      size: {
        width: Math.ceil(width / scale),
        height: Math.ceil(height / scale),
      },
      quality: "low",
    },
  ];
};

/**
 * WebKit had several bugs in which `createImageBitmap` ignores the EXIF
 * rotation, which most portrait photos of a phone have. So the first jobs there
 * also decode this JPEG: 16 x 8, the left half black and the right half white,
 * and EXIF turns it to 8 x 16 with black at the top.
 */
const TURNED_JPEG =
  "/9j/4AAQSkZJRgABAQAAAQABAAD/4QAiRXhpZgAATU0AKgAAAAgAAQESAAMAAAABAAYAAAAAAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/wAALCAAIABABAREA/8QAFQABAQAAAAAAAAAAAAAAAAAABwj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAA/AD9QD//Z";
/** each way in which a job can decode */
const TURNED_JPEG_STEPS: readonly (readonly ResizeStep[])[] = [
  [{}],
  [{ size: { width: 4, height: 8 }, quality: "medium" }],
  [{}, { size: { width: 4, height: 8 }, quality: "low" }],
];

type DecodeJob = { blob: Blob; steps: readonly ResizeStep[] };
type WorkerRequest = DecodeJob & { checks?: readonly DecodeJob[] };
type WorkerResponse =
  | { bitmap: ImageBitmap; checks?: ImageBitmap[] }
  | { error: string };

/**
 * Text and not a file: a worker file needs a URL that every bundler and shell
 * of a host resolves, and this runs from a `blob:` URL everywhere.
 */
export const REDUCED_IMAGE_WORKER_SOURCE = `
const decode = async ({ blob, steps }) => {
  let bitmap = blob;
  for (const { size, quality } of steps) {
    const previous = bitmap;
    bitmap = await createImageBitmap(
      previous,
      size
        ? {
            resizeWidth: size.width,
            resizeHeight: size.height,
            resizeQuality: quality,
          }
        : {},
    );
    if (previous.close) {
      previous.close();
    }
  }
  return bitmap;
};
self.onmessage = async ({ data }) => {
  try {
    const bitmap = await decode(data);
    if (data.checks) {
      const checks = await Promise.all(data.checks.map(decode));
      self.postMessage({ bitmap, checks }, [bitmap, ...checks]);
    } else {
      self.postMessage({ bitmap }, [bitmap]);
    }
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
`;

/**
 * Not on `WorkerPool`: that one takes only the URL of a module, sets no limit
 * to the number of workers, and stops a worker that is busy for a second.
 */
export class ReducedImages {
  private copies = new Map<string, ImageBitmap>();
  private bytes = 0;
  /** copies that the view still waits for, so never dropped */
  private needed: ReadonlySet<string> = new Set();

  private queue: ReducedImageRequest[] = [];
  private running = new Map<
    Worker,
    { request: ReducedImageRequest; timeout: number }
  >();
  private workerUrl: string | null = null;

  private failedImages = new WeakSet<HTMLImageElement>();
  private workersFailed = false;
  /** set while it is not known whether the workers turn photos upright */
  private checks: readonly DecodeJob[] | undefined;

  constructor(
    private readonly options: {
      window: Window & typeof globalThis;
      /** a copy is ready, or will never be */
      onSettled: (key: string) => void;
    },
  ) {
    if (isWebKit) {
      const { window } = options;
      const bytes = Uint8Array.from(window.atob(TURNED_JPEG), (char) =>
        char.charCodeAt(0),
      );
      const blob = new window.Blob([bytes], { type: "image/jpeg" });
      this.checks = TURNED_JPEG_STEPS.map((steps) => ({ blob, steps }));
    }
  }

  has(key: string) {
    return this.copies.has(key);
  }

  get(key: string) {
    return this.copies.get(key);
  }

  /** whether a worker decodes it now */
  isRunning(key: string) {
    return Array.from(this.running.values()).some(
      ({ request }) => request.key === key,
    );
  }

  /** whether only the original image can be drawn */
  hasFailed(image: HTMLImageElement) {
    return this.workersFailed || this.failedImages.has(image);
  }

  /** Decodes these in this order. Replaces what an earlier call left waiting. */
  request(requests: readonly ReducedImageRequest[]) {
    const known = new Set(
      Array.from(this.running.values(), ({ request }) => request.key),
    );
    this.queue = requests.filter(({ key, image }) => {
      if (known.has(key) || this.has(key) || this.hasFailed(image)) {
        return false;
      }
      known.add(key);
      return true;
    });
    this.setNeeded(new Set(requests.map(({ key }) => key)));
  }

  setNeeded(keys: ReadonlySet<string>) {
    this.needed = keys;
    // e.g. an image that was drawn without a worker
    this.queue = this.queue.filter(({ key }) => keys.has(key));
    this.trim();
    this.startJobs();
  }

  destroy() {
    this.queue = [];
    for (const [worker, { timeout }] of this.running) {
      this.options.window.clearTimeout(timeout);
      worker.terminate();
    }
    this.running.clear();
    if (this.workerUrl) {
      this.options.window.URL.revokeObjectURL(this.workerUrl);
      this.workerUrl = null;
    }
    this.copies.forEach((copy) => copy.close());
    this.copies.clear();
    this.bytes = 0;
    this.needed = new Set();
  }

  private startJobs() {
    while (
      this.queue.length &&
      this.running.size < getWorkerCount() &&
      // else wait until the view has drawn some of the copies: it draws none
      // while the page is hidden. The jobs that run can still end above it.
      this.bytes <= REDUCED_IMAGES_MAX_BYTES
    ) {
      const worker = this.createWorker();
      if (!worker) {
        return;
      }
      const request = this.queue.shift()!;
      this.running.set(worker, {
        request,
        timeout: this.options.window.setTimeout(() => {
          this.failedImages.add(request.image);
          this.settle(worker);
        }, WORKER_TIMEOUT),
      });
      const message: WorkerRequest = {
        blob: request.blob,
        steps: request.steps,
        ...(this.checks && { checks: this.checks }),
      };
      worker.postMessage(message);
    }
  }

  /** One worker for each job, so that its memory is free when the job ends. */
  private createWorker() {
    const { URL, Blob, Worker } = this.options.window;
    try {
      this.workerUrl ??= URL.createObjectURL(
        new Blob([REDUCED_IMAGE_WORKER_SOURCE], { type: "text/javascript" }),
      );
      const worker = new Worker(this.workerUrl);
      worker.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
        const job = this.running.get(worker);
        if (!job) {
          return;
        }
        if ("bitmap" in data) {
          if (data.checks) {
            const areUpright = data.checks.every((check) =>
              this.isUpright(check),
            );
            data.checks.forEach((check) => check.close());
            if (!areUpright) {
              data.bitmap.close();
              this.giveUpOnWorkers(
                "this browser ignores the EXIF rotation of a photo in a worker",
              );
              return;
            }
            this.checks = undefined;
          }
          this.store(job.request.key, data.bitmap);
        } else {
          this.failedImages.add(job.request.image);
        }
        this.settle(worker);
      };
      // the worker catches the errors of its jobs, so it could not start
      worker.onerror = () => this.giveUpOnWorkers(NO_WORKER);
      return worker;
    } catch {
      this.giveUpOnWorkers(NO_WORKER);
      return null;
    }
  }

  /** whether a copy of `TURNED_JPEG` has its black half at the top */
  private isUpright(check: ImageBitmap) {
    const canvas = this.options.window.document.createElement("canvas");
    canvas.width = 4;
    canvas.height = 8;
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    context.drawImage(check, 0, 0, 4, 8);
    const { data } = context.getImageData(0, 0, 4, 8);
    const getRed = (x: number, y: number) => data[(y * 4 + x) * 4];
    return [0, 3].every((x) => getRed(x, 1) < 64 && getRed(x, 6) > 192);
  }

  private giveUpOnWorkers(reason: string) {
    this.workersFailed = true;
    console.warn(
      `Excalidraw: images are decoded on the main thread, because ${reason}.`,
    );
    const waiting = [
      ...Array.from(this.running.values(), ({ request }) => request),
      ...this.queue,
    ];
    this.destroy();
    waiting.forEach(({ key }) => this.options.onSettled(key));
  }

  private settle(worker: Worker) {
    const { request, timeout } = this.running.get(worker)!;
    this.options.window.clearTimeout(timeout);
    this.running.delete(worker);
    worker.terminate();
    this.startJobs();
    this.options.onSettled(request.key);
  }

  private store(key: string, bitmap: ImageBitmap) {
    this.copies.set(key, bitmap);
    this.bytes += getByteLength(bitmap);
    this.trim();
  }

  /**
   * Drops the largest copies first: a small copy takes as long to make again.
   * A few copies of a view that is zoomed in would else push out all the small
   * ones that the next zoom out needs.
   */
  private trim() {
    if (this.bytes <= REDUCED_IMAGES_MAX_BYTES) {
      return;
    }
    const unneeded = Array.from(this.copies)
      .filter(([key]) => !this.needed.has(key))
      .sort(([, a], [, b]) => getByteLength(b) - getByteLength(a));
    for (const [key, copy] of unneeded) {
      this.copies.delete(key);
      this.bytes -= getByteLength(copy);
      copy.close();
      if (this.bytes <= REDUCED_IMAGES_MAX_BYTES) {
        return;
      }
    }
  }
}

const getByteLength = ({ width, height }: ImageBitmap) => width * height * 4;
