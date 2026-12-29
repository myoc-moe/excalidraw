import { isAndroid, isIOS } from "@excalidraw/common";

import { getGifDelays } from "./gifDecoder";
import { GifWorker } from "./gifWorkers";

import type { GifIndex, GifPictureLimit } from "./gifDecoder";
import type { GifFrameData } from "./gifHost";
import type { ExcalidrawGifCache, GifFrame } from "./types";

const MB = 1024 * 1024;

/**
 * The most memory for the frames of all GIFs of the page. On iPads and phones, 15
 * GIFs of 800 x 600 play at once with it. That is less than the canvases of the
 * elements get, and photos need most of what such a device gives a page.
 */
export const GIF_FRAMES_MAX_BYTES = (isIOS || isAndroid ? 96 : 512) * MB;

/** A GIF can keep all its frames when they need no more than this part of the
 * limit. */
const KEEP_ALL_SHARE = 1 / 4;

/** Memory of the decoder for each place in a GIF that plays, in pictures: one to
 * go on from, and the unpacked frame in WebAssembly. */
const DECODER_PICTURES = 1.25;

/** pictures that stay in the decoder of the selected GIF, for jumps */
const MAX_KEPT_PICTURES = 8;

/** ms until a GIF that could not be read is read again: twice as long each time */
const RETRY_DELAY = 1_000;
const MAX_RETRY_DELAY = 30_000;

/** Requests that a worker can have at once. The page answers late when it draws,
 * and a worker with only one would wait for it after each frame. */
const MAX_WORKER_LOAD = 3;

const getMaxWorkers = () =>
  isIOS || isAndroid
    ? 2
    : Math.min(Math.max((navigator.hardwareConcurrency || 4) - 1, 1), 4);

/** what an editor shows of a GIF now */
export type GifDemand = {
  gif: ExcalidrawGifCache;
  /** the frames on screen, or that should be */
  shown: number[];
  /** the places where it plays */
  playing: {
    frame: number;
    /** when the next frame should show, as `performance.now()` */
    dueAt: number;
  }[];
  /** the user works with this one */
  isSelected?: boolean;
  /** draws a file: wait for these frames, also above the limit */
  isExport?: boolean;
};

export type GifFramesOwner = {
  onGifFrame?: (gif: ExcalidrawGifCache, frame: number) => void;
};

type Reader = { frame: number; onFrame: (frame: GifFrame) => void };

/** what loads first */
const enum Rank {
  shown,
  next,
  reader,
  later,
}

type GifRecord = {
  id: number;
  gif: ExcalidrawGifCache;
  index: GifIndex;
  blob: Blob;
  rereadBlob?: () => Promise<Blob | null | undefined>;
  owner: GifFramesOwner | null;
  /** null when it is out of view */
  demand: GifDemand | null;
  /** number of the last plan with a demand */
  lastUse: number;

  worker: GifWorker | null;
  /** size of what it has in the worker */
  workerBytes: number;
  /** whether a frame is on its way, or a shorter list of pictures */
  isLoading: boolean;
  isClosing: boolean;
  failures: number;
  retryAt: number;
  readers: Set<Reader>;

  // the plan
  /** the frames to keep. Those to load come in this order. */
  wanted: Set<number>;
  /** the number of the first ones that are on screen */
  shownCount: number;
  isAllWanted: boolean;
  /** none when it has all frames, or gets no more */
  limit: GifPictureLimit;
};

const freeFrame = (frame: GifFrame) => {
  if ("close" in frame) {
    frame.close();
  } else {
    frame.width = 0;
    frame.height = 0;
  }
};

const toFrame = (data: GifFrameData, { width, height }: GifIndex): GifFrame => {
  if (!("pixels" in data)) {
    return data;
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas
    .getContext("2d")
    ?.putImageData(
      new ImageData(new Uint8ClampedArray(data.pixels), width, height),
      0,
      0,
    );
  return canvas;
};

/**
 * MyOC: the frames of all GIFs, with a limit on their total size.
 *
 * Editors say what they show (`show`). Each GIF on screen gets the frame that
 * shows and the next one or two. One whose frames all fit keeps them. The GIFs
 * out of view lose their frames when others need the room. The limit counts the
 * frames here, those on their way, and the pictures in the workers.
 */
class GifFrames {
  private records = new WeakMap<ExcalidrawGifCache, GifRecord>();
  /** those that have something in memory, or could soon */
  private active = new Set<GifRecord>();
  private demands = new Map<GifFramesOwner, GifDemand[]>();
  private workers = new Set<GifWorker>();
  private bytes = 0;
  private limit = GIF_FRAMES_MAX_BYTES;
  private nextId = 1;
  private plans = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** `load` waits for these */
  private waiting = new Set<() => void>();
  private openingCount = 0;
  private opening: { start: (worker: GifWorker) => void }[] = [];

  /** size of all frames, in bytes */
  get byteLength() {
    return this.bytes;
  }

  /** Reads where the frames are. None is in memory after that. Fails for a file
   * that is not a GIF. */
  async open(
    blob: Blob,
    /** gives the file again when it cannot be read any more */
    rereadBlob?: GifRecord["rereadBlob"],
  ): Promise<ExcalidrawGifCache> {
    this.openingCount++;
    const index = await new Promise<GifIndex>((resolve, reject) => {
      this.opening.push({
        start: (worker) => {
          worker
            .request({ type: "index", blob })
            .finally(() => {
              this.openingCount--;
              this.releaseWorker(worker);
              this.pump();
            })
            .then((response) => {
              if (response.type === "index") {
                resolve(response.index);
              }
            })
            .catch(reject);
        },
      });
      this.pump();
    });
    const { width, height, frameCount } = index;
    const gif: ExcalidrawGifCache = {
      frames: Array.from({ length: frameCount }, () => undefined),
      delays: getGifDelays(index),
      width,
      height,
    };
    this.records.set(gif, {
      id: this.nextId++,
      gif,
      index,
      blob,
      rereadBlob,
      owner: null,
      demand: null,
      lastUse: 0,
      worker: null,
      workerBytes: 0,
      isLoading: false,
      isClosing: false,
      failures: 0,
      retryAt: 0,
      readers: new Set(),
      wanted: new Set(),
      shownCount: 0,
      isAllWanted: false,
      limit: { moving: 0, kept: 0 },
    });
    return gif;
  }

  /**
   * Call it when an editor shows something else: another frame, or another part of
   * the board. `gifs` are all that it has: the rest is freed.
   */
  show(
    owner: GifFramesOwner,
    demands: GifDemand[],
    gifs?: ReadonlySet<ExcalidrawGifCache>,
  ) {
    this.demands.set(owner, demands);
    for (const { gif } of demands) {
      const record = this.records.get(gif);
      if (record) {
        record.owner = owner;
        this.active.add(record);
      }
    }
    for (const record of this.active) {
      if (record.owner === owner && gifs && !gifs.has(record.gif)) {
        this.free(record);
      }
    }
    this.plan();
    this.pump();
  }

  /** Call it when an editor closes: frees all of it. */
  leave(owner: GifFramesOwner) {
    this.demands.delete(owner);
    for (const record of this.active) {
      if (record.owner === owner) {
        this.free(record);
      }
    }
    this.plan();
    this.pump();
    if (!this.demands.size && !this.openingCount) {
      this.workers.forEach((worker) => worker.end());
    }
  }

  /** Call it when the page goes to the background: only what shows stays. */
  freeUnseen() {
    for (const record of this.active) {
      if (record.demand) {
        this.close(record);
      } else {
        this.free(record);
      }
    }
  }

  /** Call it when the browser has emptied the frames. They load again after
   * `delay` ms. */
  forget(owner: GifFramesOwner, delay: number) {
    for (const record of this.active) {
      if (record.owner === owner) {
        this.dropFrames(record, () => true);
        record.retryAt = performance.now() + delay;
      }
    }
    this.plan();
    this.pump();
  }

  /**
   * Gives a frame once, e.g. for a small copy of it: it can be gone after
   * `onFrame`. Returns a function that stops it.
   */
  read(
    gif: ExcalidrawGifCache,
    frame: number,
    onFrame: (frame: GifFrame) => void,
  ): () => void {
    const loaded = gif.frames[frame];
    const record = this.records.get(gif);
    if (loaded || !record || !(frame in gif.frames)) {
      if (loaded) {
        onFrame(loaded);
      }
      return () => {};
    }
    const reader = { frame, onFrame };
    record.readers.add(reader);
    this.active.add(record);
    // after the other readers of this moment
    queueMicrotask(() => {
      this.plan();
      this.pump();
    });
    return () => {
      record.readers.delete(reader);
    };
  }

  /** Waits for the shown frames of an owner. A file that cannot be read stays
   * without them. */
  async load(owner: GifFramesOwner, demands: GifDemand[]) {
    this.show(owner, demands);
    const isLoaded = () =>
      demands.every(({ gif, shown }) => {
        const record = this.records.get(gif);
        return (
          !record ||
          record.failures > 0 ||
          shown.every((frame) => gif.frames[frame] || !(frame in gif.frames))
        );
      });
    while (!isLoaded()) {
      await new Promise<void>((resolve) => this.waiting.add(resolve));
    }
  }

  // ---------------------------------------------------------------------------
  // what each GIF gets
  // ---------------------------------------------------------------------------

  private getPictureBytes({ index }: GifRecord) {
    return index.width * index.height * 4;
  }

  private getDecoderBytes(
    record: GifRecord,
    { moving, kept }: GifPictureLimit,
  ) {
    return (
      this.getPictureBytes(record) *
      (moving * DECODER_PICTURES + kept) *
      (record.index.hasPrevious ? 2 : 1)
    );
  }

  private plan() {
    this.plans++;
    for (const record of this.active) {
      record.demand = null;
    }
    for (const demands of this.demands.values()) {
      for (const demand of demands) {
        const record = this.records.get(demand.gif);
        if (record) {
          record.demand = demand;
          record.lastUse = this.plans;
        }
      }
    }

    const visible = [...this.active]
      .filter(({ demand }) => demand)
      .sort(
        (a, b) =>
          Number(!!b.demand!.isExport) - Number(!!a.demand!.isExport) ||
          Number(!!b.demand!.isSelected) - Number(!!a.demand!.isSelected) ||
          this.getPictureBytes(a) - this.getPictureBytes(b) ||
          a.id - b.id,
      );
    let rest = this.limit;
    const take = (bytes: number, isForced = false) => {
      if (bytes > rest && !isForced) {
        return false;
      }
      rest -= bytes;
      return true;
    };

    // the frames on screen
    for (const record of visible) {
      record.wanted = new Set();
      record.isAllWanted = false;
      record.limit = { moving: 0, kept: 0 };
      const { shown, isExport } = record.demand!;
      for (const frame of shown) {
        if (
          frame in record.gif.frames &&
          !record.wanted.has(frame) &&
          take(this.getPictureBytes(record), isExport)
        ) {
          record.wanted.add(frame);
        }
      }
      record.shownCount = record.wanted.size;
    }

    // Decoders. Room for one more stays, and all share it: with little memory,
    // each GIF gets its next frame when it is due. One without a decoder loads its
    // frame there, and then stands still.
    const largest =
      DECODER_PICTURES *
      Math.max(0, ...visible.map((it) => this.getPictureBytes(it)));
    rest -= largest;
    const isComplete = ({ gif, readers }: GifRecord) =>
      !readers.size && !gif.frames.includes(undefined);
    for (const record of visible) {
      const { playing, isExport, isSelected } = record.demand!;
      if (isComplete(record)) {
        continue;
      }
      const isMissing = [...record.wanted].some(
        (frame) => !record.gif.frames[frame],
      );
      const needs =
        record.index.frameCount > 1 && record.shownCount ? playing.length : 0;
      const moving = Math.max(
        // the reader goes its own way
        needs + (record.readers.size ? 1 : 0),
        // the user can go to the next frame at any time
        isMissing || (isSelected && record.index.frameCount > 1) ? 1 : 0,
      );
      for (let count = moving; count > 0; count--) {
        const limit = { moving: count, kept: 0 };
        if (
          take(this.getDecoderBytes(record, limit), isExport && count === 1)
        ) {
          record.limit = limit;
          break;
        }
      }
    }
    rest += largest;

    // the next frame of each, and then one more
    const ahead: { record: GifRecord; frame: number }[] = [];
    for (const step of [1, 2]) {
      for (const record of visible) {
        const { frameCount } = record.index;
        if (!record.limit.moving && !isComplete(record)) {
          continue;
        }
        for (const { frame } of record.demand!.playing) {
          ahead.push({ record, frame: (frame + step) % frameCount });
        }
      }
      if (step === 1) {
        // Always wanted: see above. A frame loads only when there is room.
        for (const { record, frame } of ahead.splice(0)) {
          if (!record.wanted.has(frame)) {
            record.wanted.add(frame);
            rest -= this.getPictureBytes(record);
          }
        }
      }
    }

    // all frames of the small ones: those that have them already first
    const small = visible
      .filter((record) => record.demand!.playing.length)
      .map((record) => ({
        record,
        bytes: this.getPictureBytes(record) * record.index.frameCount,
      }))
      .filter(({ bytes }) => bytes <= this.limit * KEEP_ALL_SHARE)
      .sort(
        (a, b) =>
          Number(isComplete(b.record)) - Number(isComplete(a.record)) ||
          a.bytes - b.bytes,
      );
    for (const { record, bytes } of small) {
      const { frameCount } = record.index;
      if (
        (record.limit.moving || isComplete(record)) &&
        take(bytes - record.wanted.size * this.getPictureBytes(record))
      ) {
        record.isAllWanted = true;
        const [{ frame }] = record.demand!.playing;
        for (let step = 1; step < frameCount; step++) {
          record.wanted.add((frame + step) % frameCount);
        }
      }
    }
    for (const { record, frame } of ahead) {
      if (!record.wanted.has(frame) && take(this.getPictureBytes(record))) {
        record.wanted.add(frame);
      }
    }

    // pictures to jump from
    for (const record of visible) {
      if (
        record.demand!.isSelected &&
        record.limit.moving &&
        !record.isAllWanted
      ) {
        const one = this.getDecoderBytes(record, { moving: 0, kept: 1 });
        const kept = Math.min(
          MAX_KEPT_PICTURES,
          Math.floor(record.index.frameCount / 8),
          Math.max(Math.floor(rest / one), 0),
        );
        rest -= kept * one;
        record.limit = { ...record.limit, kept };
      }
    }

    for (const record of visible) {
      this.dropFrames(record, (frame) => !record.wanted.has(frame));
      if (!record.worker || record.isClosing) {
        continue;
      }
      if (!record.limit.moving) {
        this.close(record);
      } else if (
        !record.isLoading &&
        this.getDecoderBytes(record, record.limit) < record.workerBytes
      ) {
        this.shrink(record, record.worker);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // memory
  // ---------------------------------------------------------------------------

  private dropFrames(
    { gif, index }: GifRecord,
    isDropped: (frame: number) => boolean,
  ) {
    gif.frames.forEach((frame, number) => {
      if (frame && isDropped(number)) {
        gif.frames[number] = undefined;
        this.bytes -= index.width * index.height * 4;
        freeFrame(frame);
      }
    });
  }

  /** ends its decoder */
  private close(record: GifRecord) {
    const { worker, id } = record;
    if (!worker || record.isClosing) {
      return;
    }
    record.isClosing = true;
    worker
      .request({ type: "close", gifId: id })
      .then(
        () => this.onClosed(record, worker),
        () => {},
      )
      .then(() => this.pump());
  }

  private onClosed(record: GifRecord, worker: GifWorker) {
    if (record.worker !== worker) {
      return;
    }
    this.bytes -= record.workerBytes;
    record.workerBytes = 0;
    record.worker = null;
    record.isClosing = false;
    this.settle(record);
    this.releaseWorker(worker);
  }

  /** takes pictures away from its decoder */
  private shrink(record: GifRecord, worker: GifWorker) {
    const { limit } = record;
    record.isLoading = true;
    worker
      .request({ type: "trim", gifId: record.id, limit })
      .then(
        () => {
          if (record.worker === worker) {
            const workerBytes = this.getDecoderBytes(record, limit);
            this.bytes -= record.workerBytes - workerBytes;
            record.workerBytes = workerBytes;
          }
        },
        () => {},
      )
      .then(() => {
        record.isLoading = false;
        this.settle(record);
        this.pump();
      });
  }

  private free(record: GifRecord) {
    record.demand = null;
    record.wanted.clear();
    record.limit = { moving: 0, kept: 0 };
    this.dropFrames(record, () => true);
    this.close(record);
    this.settle(record);
  }

  /** forgets a GIF that has nothing in memory and is not needed now */
  private settle(record: GifRecord) {
    if (
      !record.demand &&
      !record.readers.size &&
      !record.worker &&
      !record.isLoading &&
      !record.gif.frames.some(Boolean)
    ) {
      this.active.delete(record);
    }
  }

  /** Frees GIFs that are out of view, the one that was there longest ago first,
   * until this many more bytes fit. */
  private makeRoom(needed: number) {
    if (this.bytes + needed <= this.limit) {
      return true;
    }
    const unseen = [...this.active]
      .filter(({ demand, readers }) => !demand && !readers.size)
      .sort((a, b) => a.lastUse - b.lastUse);
    for (const record of unseen) {
      this.free(record);
      if (this.bytes + needed <= this.limit) {
        return true;
      }
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // workers
  // ---------------------------------------------------------------------------

  private releaseWorker(worker: GifWorker) {
    if (
      !worker.load &&
      ![...this.active].some((record) => record.worker === worker)
    ) {
      worker.release();
    }
  }

  private addWorker() {
    const worker = new GifWorker(() => {
      this.workers.delete(worker);
      for (const record of this.active) {
        this.onClosed(record, worker);
      }
    });
    this.workers.add(worker);
    return worker;
  }

  /** Gives the workers their next frames. */
  private pump() {
    /** the one of the GIF, or the one with the least to do */
    const findWorker = (own: GifWorker | null) => {
      const worker =
        own ??
        [...this.workers].reduce<GifWorker | null>(
          (best, it) => (best && best.load <= it.load ? best : it),
          null,
        );
      if (!own && (worker?.load ?? 1) && this.workers.size < getMaxWorkers()) {
        return this.addWorker();
      }
      return worker && worker.load < MAX_WORKER_LOAD ? worker : null;
    };

    while (this.opening.length) {
      const worker = findWorker(null);
      if (!worker) {
        return;
      }
      this.opening.shift()!.start(worker);
    }

    const now = performance.now();
    const jobs = [...this.active]
      .flatMap((record) => {
        const job =
          !record.isLoading && !record.isClosing && this.getNextFrame(record);
        return job ? [{ record, ...job }] : [];
      })
      .sort((a, b) => a.rank - b.rank || a.dueAt - b.dueAt);
    let retryAt = Infinity;
    let isShownWaiting = false;
    for (const { record, frame, rank } of jobs) {
      if (isShownWaiting && rank !== Rank.shown) {
        // else others would take the room again and again
        break;
      }
      if (record.retryAt > now) {
        retryAt = Math.min(retryAt, record.retryAt);
        continue;
      }
      const worker = findWorker(record.worker);
      if (!worker) {
        continue;
      }
      const limit = {
        ...record.limit,
        moving: Math.max(record.limit.moving, 1),
      };
      const workerBytes = Math.max(
        this.getDecoderBytes(record, limit),
        record.workerBytes,
      );
      const needed =
        workerBytes - record.workerBytes + this.getPictureBytes(record);
      if (
        !this.makeRoom(needed) &&
        !(record.demand?.isExport && rank === Rank.shown)
      ) {
        isShownWaiting ||= rank === Rank.shown;
        // it can be a new one
        this.releaseWorker(worker);
        continue;
      }
      this.decode(record, worker, frame, limit, needed);
    }
    if (retryAt < Infinity && this.retryTimer === null) {
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        this.pump();
      }, retryAt - now);
    }
  }

  private getNextFrame(record: GifRecord) {
    const { gif, wanted, shownCount, demand, readers, limit } = record;
    let position = 0;
    if (demand) {
      const { playing } = demand;
      for (const frame of wanted) {
        if (!gif.frames[frame]) {
          const place = playing.find(
            (it) => (it.frame + 1) % gif.frames.length === frame,
          );
          if (position < shownCount) {
            return { frame, rank: Rank.shown, dueAt: 0 };
          }
          if (!limit.moving) {
            break;
          }
          if (place) {
            return { frame, rank: Rank.next, dueAt: place.dueAt };
          }
          if (!readers.size) {
            return {
              frame,
              rank: Rank.later,
              dueAt: playing[0]?.dueAt ?? Infinity,
            };
          }
          break;
        }
        position++;
      }
    }
    const [reader] = [...readers].sort((a, b) => a.frame - b.frame);
    return reader ? { frame: reader.frame, rank: Rank.reader, dueAt: 0 } : null;
  }

  private decode(
    record: GifRecord,
    worker: GifWorker,
    frame: number,
    limit: GifPictureLimit,
    needed: number,
  ) {
    const { id, blob, index } = record;
    const pictureBytes = this.getPictureBytes(record);
    const isNew = !record.worker;
    record.worker = worker;
    record.isLoading = true;
    this.bytes += needed;
    record.workerBytes += needed - pictureBytes;
    worker
      .request({
        type: "decode",
        gifId: id,
        file: isNew ? { blob, index } : undefined,
        frame,
        limit,
      })
      .then(
        (response) => {
          record.isLoading = false;
          record.failures = 0;
          if (record.worker === worker && !record.isClosing) {
            // it can have less now than before
            const workerBytes = this.getDecoderBytes(record, limit);
            this.bytes -= record.workerBytes - workerBytes;
            record.workerBytes = workerBytes;
          }
          if (response.type === "frame") {
            this.onFrame(record, frame, toFrame(response.data, index));
          }
        },
        async (error) => {
          this.bytes -= pictureBytes;
          console.warn("Could not read a GIF", error);
          await this.onError(record);
        },
      )
      .catch(console.error)
      .finally(() => {
        if (record.owner && !this.demands.has(record.owner)) {
          // its editor has closed in the meantime
          this.free(record);
        }
        this.settle(record);
        this.waiting.forEach((resolve) => resolve());
        this.waiting.clear();
        this.plan();
        this.pump();
      });
  }

  private onFrame(record: GifRecord, number: number, frame: GifFrame) {
    const { gif, readers, owner } = record;
    this.bytes -= this.getPictureBytes(record);
    for (const reader of readers) {
      if (reader.frame === number) {
        readers.delete(reader);
        reader.onFrame(frame);
      }
    }
    if (!record.wanted.has(number) || gif.frames[number]) {
      freeFrame(frame);
      return;
    }
    this.bytes += this.getPictureBytes(record);
    gif.frames[number] = frame;
    owner?.onGifFrame?.(gif, number);
  }

  private async onError(record: GifRecord) {
    this.close(record);
    record.retryAt =
      performance.now() +
      Math.min(RETRY_DELAY * 2 ** record.failures, MAX_RETRY_DELAY);
    record.failures++;
    try {
      // it is still loading, so nothing else reads it now
      const blob = record.demand && (await record.rereadBlob?.());
      if (blob) {
        record.blob = blob;
      }
    } finally {
      record.isLoading = false;
    }
  }
}

export const gifFrames = new GifFrames();
