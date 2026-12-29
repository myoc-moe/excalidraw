import { GifHost } from "./gifHost";

import type { GifRequest, GifResponse } from "./gifHost";

const GIF_WORKER_FILENAME = "gif.worker.js";
/** ms until a worker that has nothing to do ends. The memory of its
 * WebAssembly never gets smaller. */
const IDLE_TIME = 2_000;
/** a worker that says nothing for so long is taken for dead: the system can stop
 * one without an event */
const TIMEOUT = 20_000;

// The element package build emits gif.worker.js alongside index.js. Apps can
// still provide a bundler-resolved worker URL when their setup needs one.
let gifWorkerUrl: string | undefined = new URL(
  GIF_WORKER_FILENAME,
  import.meta.url,
).toString();

export const configureGifWorkerUrl = (workerUrl: string | undefined) => {
  gifWorkerUrl = workerUrl;
};

/** a worker has died: that says nothing about the GIF */
export class GifWorkerError extends Error {}

const GRACE_TIME = 3_000;

type Port = {
  postMessage: (request: GifRequest) => void;
  terminate: () => void;
};

type GifRequestBody = GifRequest extends infer R
  ? R extends GifRequest
    ? Omit<R, "requestId">
    : never
  : never;

/** One worker, or the page itself where there are none. */
export class GifWorker {
  private port: Port | null = null;
  private pending = new Map<
    number,
    {
      resolve: (response: GifResponse) => void;
      reject: (error: Error) => void;
    }
  >();
  private nextRequestId = 1;
  private watchTimer: ReturnType<typeof setTimeout> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    /** its GIFs are gone then */
    private onEnd: (worker: GifWorker) => void,
  ) {}

  /** how many requests wait for an answer */
  get load() {
    return this.pending.size;
  }

  request(request: GifRequestBody): Promise<GifResponse> {
    this.keep();
    const requestId = this.nextRequestId++;
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, { resolve, reject });
      if (!this.watchTimer) {
        this.watch();
      }
      try {
        this.port ??= this.start();
        this.port.postMessage({ ...request, requestId } as GifRequest);
      } catch (error) {
        this.end(new GifWorkerError(String(error)));
      }
    });
  }

  /** Call it when it has no GIF any more. It ends after a moment. */
  release() {
    this.idleTimer ??= setTimeout(() => this.end(), IDLE_TIME);
  }

  private keep() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  /** Ends it when nothing comes for too long. */
  private watch() {
    if (this.watchTimer) {
      clearTimeout(this.watchTimer);
      this.watchTimer = null;
    }
    if (this.pending.size) {
      this.watchTimer = setTimeout(() => {
        // when the system or a long task had stopped the page, the answer is
        // there already and comes in a moment
        this.watchTimer = setTimeout(() => {
          this.end(new GifWorkerError("The GIF worker does not answer"));
        }, GRACE_TIME);
      }, TIMEOUT);
    }
  }

  end(error = new GifWorkerError("The GIF worker has ended")) {
    this.keep();
    this.port?.terminate();
    this.port = null;
    const pending = [...this.pending.values()];
    this.pending.clear();
    this.watch();
    this.onEnd(this);
    for (const { reject } of pending) {
      reject(error);
    }
  }

  private onResponse(response: GifResponse) {
    const request = this.pending.get(response.requestId);
    if (!request) {
      if (response.type === "frame" && "close" in response.data) {
        response.data.close();
      }
      return;
    }
    if (response.type === "progress") {
      this.watch();
      return;
    }
    this.pending.delete(response.requestId);
    this.watch();
    if (response.type === "error") {
      request.reject(new Error(response.message));
    } else {
      request.resolve(response);
    }
  }

  private start(): Port {
    if (!gifWorkerUrl || typeof Worker === "undefined") {
      const host = new GifHost((response) => this.onResponse(response));
      return {
        postMessage: (request) => host.handle(request),
        terminate: () => host.close(),
      };
    }
    const worker = new Worker(gifWorkerUrl, { type: "module" });
    worker.onmessage = (event: MessageEvent<GifResponse>) =>
      this.onResponse(event.data);
    worker.onerror = (event) =>
      this.end(new GifWorkerError(event.message || "The GIF worker failed"));
    worker.onmessageerror = () =>
      this.end(
        new GifWorkerError("The GIF worker gave an unreadable response"),
      );
    return worker;
  }
}
