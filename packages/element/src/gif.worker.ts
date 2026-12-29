import { GifHost } from "./gifHost";

import type { GifRequest, GifResponse } from "./gifHost";

type GifWorkerScope = {
  onmessage: ((event: MessageEvent<GifRequest>) => void) | null;
  postMessage: (message: GifResponse, transfer: Transferable[]) => void;
};

const workerScope = globalThis as unknown as GifWorkerScope;

const host = new GifHost((response, transfer) =>
  workerScope.postMessage(response, transfer),
);
workerScope.onmessage = (event) => host.handle(event.data);
