import { isChrome } from "@excalidraw/common";

import { imageWorkerLimit, watchFrames } from "./imageWorkerLimit";
import { areTurned, createTurnedPhotoJobs } from "./turnedPhotoCheck";

/**
 * MyOC: smaller copies of large images, decoded in workers.
 *
 * Chromium decodes a large image on the main thread when it draws it to a
 * canvas, 45 to 85 ms each. A copy at the size that Chromium would scale from
 * anyway looks the same and draws in a few ms. WebKit and Firefox get
 * the same copies: they look a bit different there, but closer to the photo than
 * the scaling of the browser.
 */

export type ResizeStep = Readonly<{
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

const NO_WORKER =
  "no worker could start. A Content-Security-Policy needs `worker-src blob:`";
/** a worker that takes longer is taken for dead (the system can stop one
 * without an event) */
const WORKER_TIMEOUT = 10_000;
/** the check of the rotation can fail for a moment, e.g. without memory for a
 * canvas */
const CHECK_ATTEMPTS = 3;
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

export type DecodeJob = { blob: Blob; steps: readonly ResizeStep[] };
type WorkerRequest = DecodeJob & {
  checks?: readonly DecodeJob[];
  /** longest side of a preview, when it needs one */
  previewSize?: number;
};
/** WebKit gives back null instead of a bitmap when it has no memory left. */
type WorkerResponse =
  | {
      bitmap: ImageBitmap | null;
      checks?: (ImageBitmap | null)[];
      preview?: ImageData | null;
    }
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
const getPreview = (bitmap, size) => {
  try {
    const scale = Math.min(1, size / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const context = new OffscreenCanvas(width, height).getContext("2d", {
      willReadFrequently: true,
    });
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, width, height);
    return context.getImageData(0, 0, width, height);
  } catch {
    return null;
  }
};
self.onmessage = async ({ data }) => {
  try {
    const bitmap = await decode(data);
    const preview =
      data.previewSize && bitmap
        ? { preview: getPreview(bitmap, data.previewSize) }
        : {};
    if (data.checks) {
      // not the fault of the file
      const checks = await Promise.all(data.checks.map(decode)).catch(() => []);
      self.postMessage({ bitmap, checks, ...preview }, [bitmap, ...checks]);
    } else {
      self.postMessage({ bitmap, ...preview }, [bitmap]);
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
    {
      request: ReducedImageRequest;
      timeout: number;
      /** when it started */
      failedChecks: number;
    }
  >();
  private workerUrl: string | null = null;

  private failedImages = new WeakSet<HTMLImageElement>();
  private retriedImages = new WeakSet<HTMLImageElement>();
  private workersFailed = false;
  /** set while it is not known whether the workers turn photos upright */
  private checks: readonly DecodeJob[] | undefined;
  private failedChecks = 0;
  private stopWatching: (() => void) | null = null;

  constructor(
    private readonly options: {
      window: Window & typeof globalThis;
      /** whether the user wants the least work at the same time */
      isOneByOne: () => boolean;
      /** a copy is ready, or will never be */
      onSettled: (key: string) => void;
      /** the longest side of the preview that this image needs, if any */
      getPreviewSize?: (image: HTMLImageElement) => number | undefined;
      onPreview?: (image: HTMLImageElement, preview: ImageData) => void;
    },
  ) {
    // Chromium applies the EXIF rotation of a photo in a worker
    if (!isChrome) {
      this.checks = createTurnedPhotoJobs(options.window);
    }
  }

  has(key: string) {
    return this.copies.has(key);
  }

  get(key: string) {
    return this.copies.get(key);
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
    this.trim();
    this.startJobs();
  }

  /** Call it for each step of a zoom that only moves the last drawing: frames
   * that take long come from the workers then. */
  watchZoom() {
    if (
      this.stopWatching ||
      // fewer workers do not show whether one more is too many
      this.running.size !== imageWorkerLimit.get()
    ) {
      return;
    }
    this.stopWatching = watchFrames(this.options.window, (frame) => {
      const isLast = !this.running.size;
      // after a step down, the jobs above the new number still end
      if (this.running.size <= imageWorkerLimit.get()) {
        imageWorkerLimit.addFrame({ ...frame, isLast });
      }
      if (isLast) {
        this.stopWatching = null;
      }
      return !isLast;
    });
  }

  /** Call it before each draw of the scene, which takes long too and says
   * nothing about the workers. */
  ignoreFrames() {
    this.stopWatching?.();
    this.stopWatching = null;
  }

  /** drops the copies whose key starts with this */
  forget(prefix: string) {
    for (const [key, copy] of this.copies) {
      if (key.startsWith(prefix)) {
        this.copies.delete(key);
        this.bytes -= getByteLength(copy);
        copy.close();
      }
    }
  }

  destroy() {
    this.ignoreFrames();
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

  /** Forgets which images failed, but not that the workers turn photos. */
  reset() {
    this.destroy();
    this.failedImages = new WeakSet();
    this.retriedImages = new WeakSet();
    this.workersFailed = false;
    this.failedChecks = 0;
  }

  /** One image can always start, however large it is. The copies that are kept
   * count too. */
  private canStart({ image }: ReducedImageRequest) {
    if (!this.running.size) {
      return true;
    }
    const maxWorkers = this.options.isOneByOne() ? 1 : imageWorkerLimit.get();
    let bytes = this.bytes + getDecodedByteLength(image);
    for (const { request } of this.running.values()) {
      bytes += getDecodedByteLength(request.image);
    }
    return this.running.size < maxWorkers && bytes <= imageWorkerLimit.maxBytes;
  }

  private startJobs() {
    while (
      this.queue.length &&
      this.canStart(this.queue[0]) &&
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
        failedChecks: this.failedChecks,
        timeout: this.options.window.setTimeout(() => {
          if (this.running.size > 1) {
            imageWorkerLimit.onFailedJob();
          }
          this.addFailure(request.image);
          this.settle(worker);
        }, WORKER_TIMEOUT),
      });
      const previewSize = this.options.getPreviewSize?.(request.image);
      const message: WorkerRequest = {
        blob: request.blob,
        steps: request.steps,
        ...(this.checks && { checks: this.checks }),
        ...(previewSize && { previewSize }),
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
        const results =
          "bitmap" in data ? [data.bitmap, ...(data.checks ?? [])] : [];
        const bitmaps = results.filter((result) => result !== null);
        const [bitmap, ...checks] = bitmaps;
        const isComplete =
          bitmaps.length > 0 && bitmaps.length === results.length;
        const isTurned =
          isComplete &&
          (!("checks" in data) || areTurned(checks, this.options.window));
        if (isComplete && isTurned !== null) {
          if ("checks" in data) {
            // unless another worker has shown it
            if (!isTurned && this.checks) {
              bitmap.close();
              // workers that ran at the same time fail for the same reason
              if (job.failedChecks === this.failedChecks) {
                this.failedChecks++;
              }
              if (this.failedChecks < CHECK_ATTEMPTS) {
                this.restart(worker);
                return;
              }
              this.giveUpOnWorkers(
                "a worker did not show that it applies the EXIF rotation of a photo",
              );
              return;
            }
            this.checks = undefined;
          }
          if ("preview" in data && data.preview) {
            this.options.onPreview?.(job.request.image, data.preview);
          }
          this.store(job.request.key, bitmap);
        } else {
          // no memory is left
          (isComplete ? [bitmap] : bitmaps).forEach((left) => left.close());
          if (this.canRetry(job.request.image)) {
            this.restart(worker);
            return;
          }
          this.addFailure(job.request.image);
        }
        this.settle(worker);
      };
      worker.onerror = () => {
        // The worker catches the errors of its jobs, so it could not start. One
        // that was stopped says nothing about the others.
        if (this.running.has(worker)) {
          this.giveUpOnWorkers(NO_WORKER);
        }
      };
      return worker;
    } catch {
      this.giveUpOnWorkers(NO_WORKER);
      return null;
    }
  }

  /** Once, when other jobs ran at the same time: they can have taken the memory.
   * The original image needs as much of it, and on the main thread. */
  private canRetry(image: HTMLImageElement) {
    if (this.running.size < 2 || this.retriedImages.has(image)) {
      return false;
    }
    this.retriedImages.add(image);
    imageWorkerLimit.onFailedJob();
    return true;
  }

  private addFailure(image: HTMLImageElement) {
    this.failedImages.add(image);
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

  private stop(worker: Worker) {
    const { request, timeout } = this.running.get(worker)!;
    this.options.window.clearTimeout(timeout);
    this.running.delete(worker);
    worker.terminate();
    return request;
  }

  /** Decodes the image of this worker again, before the ones that wait. */
  private restart(worker: Worker) {
    this.queue.unshift(this.stop(worker));
    this.startJobs();
  }

  private settle(worker: Worker) {
    const request = this.stop(worker);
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

const getDecodedByteLength = (image: HTMLImageElement) =>
  image.naturalWidth * image.naturalHeight * 4;
