import { MAX_SHARED_LEVEL } from "./decodeWorkers";
import { getTextureBytes } from "./gpuCore";

import type { Decoded, DecodeWorkers, Level } from "./decodeWorkers";
import type { GpuCore, TextureSlot } from "./gpuCore";

/** The smallest one stays for every image, so that none is ever missing: 22 KB
 * each, 22 MB for 1,000 images. */
const SMALLEST = 64;
const LEVELS: readonly Level[] = [SMALLEST, 256, MAX_SHARED_LEVEL, 1024, 2048];
/** how many images share a texture */
const SHARED_LAYERS: Record<number, number> = {
  [SMALLEST]: 128,
  256: 16,
  [MAX_SHARED_LEVEL]: 8,
};
/** An image can be drawn this much larger than its texture. */
const MAX_STRETCH = 1.15;
/** For each frame, while the view moves and while it rests: an upload runs on the
 * main thread. A large image goes in strips over several frames. */
const UPLOAD_LIMITS = {
  moving: { bytes: 4 * 1024 * 1024, time: 1.5 },
  resting: { bytes: 16 * 1024 * 1024, time: 5 },
};
const STRIP_BYTES = 2 * 1024 * 1024;
/** While the zoom changes, an image is sharp enough with this part of the px that
 * it needs. */
const ZOOM_TOLERANCE = 0.6;
/** Below it, the better picture fades in: a jump would be seen. */
const FADE_BELOW = 0.7;
export const FADE_TIME = 140;
/** Images that the view may need soon are loaded up to this part of the limit, and
 * only while this many workers stay free for what it needs now. */
const EARLY_SHARE = 0.7;
const FREE_WORKERS = 1;
/** decoded images that wait for their upload */
const MAX_WAITING_BYTES = 96 * 1024 * 1024;

type LevelTexture = { slot: TextureSlot; bytes: number };

export type GpuImage = {
  blob: Blob;
  thumbnail: Blob | null;
  /** the largest size that was asked of the thumbnail */
  thumbnailLevel: Level;
  /** of the file, as soon as it is decoded */
  size: { width: number; height: number } | null;
  levels: Map<Level, LevelTexture>;
  /** of the largest one, -1 for none */
  topRank: number;
  /** the longest side on the screen, in device px */
  wantedSize: number;
  wanted: Level;
  /** the same for what the view is expected to show soon */
  laterSize: number;
  later: Level;
  /** the same for what is further away: only from the thumbnail */
  farSize: number;
  /** to the point that the user looks at: the closest loads first */
  distance: number;
  /** the picture that shows below the new one while that fades in. No level: the
   * color of the placeholder. */
  fade: { from: Level | null; start: number } | null;
  /** number of the last view that showed it */
  lastUsed: number;
  isInView: boolean;
  isLoading: boolean;
  failed: boolean;
  /** A size that found no space. It is not asked for again in the same view:
   * that would decode the file forever. */
  refused: Level | null;
};

type Upload = {
  image: GpuImage;
  level: Level;
  bitmap: ImageBitmap;
  bytes: number;
  texture: LevelTexture | null;
  /** how many rows are there */
  rows: number;
};

/** Full size counts as larger than each other one. */
const getRank = (level: Level) => level || Infinity;

/**
 * The images as textures, in the size that the view needs. The limit is a hard
 * one: when the images in the view would need more, they all get less sharp.
 */
export class ImageTextures {
  private readonly images = new Map<string, GpuImage>();
  private readonly current = new Set<GpuImage>();
  private fadeEnd = 0;
  /** a load has ended, so another one can start */
  private hasFreeWorker = false;
  private isZooming = false;
  private readonly free = new Map<Level, TextureSlot[]>();
  private uploads: Upload[] = [];
  /** of the bitmaps */
  waitingBytes = 0;
  private view = 0;
  /** of all textures here. The shared ones count when they are made. */
  bytes = 0;
  uploadCount = 0;
  failedCount = 0;
  private readonly failedBlobs = new WeakSet<Blob>();
  /** changes when an image can have another texture */
  version = 0;

  constructor(
    private readonly core: GpuCore,
    private readonly workers: DecodeWorkers,
    /** for thumbnails, which must not wait for large files */
    private readonly thumbnailWorkers: DecodeWorkers,
    private readonly maxBytes: number,
    private readonly onReady: () => void,
  ) {}

  get(key: string, blob: Blob, thumbnail: Blob | null = null): GpuImage {
    let image = this.images.get(key);
    if (image && image.blob !== blob) {
      // another file: the old picture stays away, it can be a hidden one
      this.remove(key);
      image = undefined;
    }
    if (!image) {
      image = {
        blob,
        thumbnail,
        thumbnailLevel: 0,
        size: null,
        levels: new Map(),
        topRank: -1,
        wantedSize: 0,
        wanted: SMALLEST,
        laterSize: 0,
        later: SMALLEST,
        farSize: 0,
        distance: Infinity,
        fade: null,
        lastUsed: 0,
        isInView: false,
        isLoading: false,
        failed: false,
        refused: null,
      };
      this.images.set(key, image);
      this.current.add(image);
    }
    image.thumbnail ??= thumbnail;
    return image;
  }

  /** whether the browser could not decode it */
  hasFailed(blob: Blob) {
    return this.failedBlobs.has(blob);
  }

  /** Call it with each new view, before `want`. */
  startView(isZooming: boolean, isNewView: boolean) {
    this.view++;
    this.isZooming = isZooming;
    for (const image of this.images.values()) {
      image.wantedSize = 0;
      image.laterSize = 0;
      image.farSize = 0;
      image.distance = Infinity;
      image.isInView = false;
      if (isNewView) {
        image.refused = null;
      }
    }
  }

  /** `size` is 0 when the image is not in the view, and only comes soon. */
  want(
    image: GpuImage,
    {
      size,
      laterSize,
      farSize,
      distance,
    }: { size: number; laterSize: number; farSize: number; distance: number },
  ) {
    image.wantedSize = Math.max(image.wantedSize, size);
    image.laterSize = Math.max(image.laterSize, laterSize);
    image.farSize = Math.max(image.farSize, farSize);
    image.distance = Math.min(image.distance, distance);
    if (size) {
      image.isInView = true;
      image.lastUsed = this.view;
    }
  }

  /** Call it after the last `want`. */
  endView() {
    const wanted: GpuImage[] = [];
    for (const image of this.images.values()) {
      image.wanted = SMALLEST;
      image.later = image.laterSize
        ? this.getLevel(image, image.laterSize)
        : SMALLEST;
      if (image.wantedSize) {
        wanted.push(image);
      }
    }
    // the part of the limit that is not for the smallest sizes
    const limit = this.maxBytes - this.getSmallestBytes();
    for (let sharpness = 1; sharpness > 0.02; sharpness *= 0.8) {
      let bytes = 0;
      for (const image of wanted) {
        image.wanted = this.getLevel(image, image.wantedSize * sharpness);
        bytes +=
          image.wanted === SMALLEST ? 0 : this.getBytes(image, image.wanted);
      }
      if (bytes <= limit * 0.9) {
        break;
      }
    }
    this.startLoads();
  }

  private getSmallestBytes() {
    const layers = SHARED_LAYERS[SMALLEST];
    return (
      Math.ceil(this.images.size / layers) *
      getTextureBytes(SMALLEST, SMALLEST, layers, true)
    );
  }

  private getLevel(image: GpuImage, size: number): Level {
    const longest = image.size
      ? Math.max(image.size.width, image.size.height)
      : Infinity;
    return (
      LEVELS.find((level) => level * MAX_STRETCH >= size && level < longest) ??
      0
    );
  }

  private getBytes(image: GpuImage, level: Level) {
    if (level && level <= MAX_SHARED_LEVEL) {
      return getTextureBytes(level, level, 1, true);
    }
    const { width, height } = image.size ?? { width: 2000, height: 2000 };
    const scale = level ? Math.min(1, level / Math.max(width, height)) : 1;
    return getTextureBytes(width * scale, height * scale, 1, true);
  }

  /** A larger one is as good, while there is space for it. */
  private hasWanted({
    levels,
    wanted,
    wantedSize,
    refused,
    topRank,
  }: GpuImage) {
    return (
      levels.has(wanted) ||
      refused === wanted ||
      (this.isZooming &&
        topRank >= 0 &&
        topRank >= wantedSize * ZOOM_TOLERANCE) ||
      (topRank > getRank(wanted) && this.bytes < this.maxBytes * 0.8)
    );
  }

  /** the texture to draw the image with now */
  getSlot(image: GpuImage): TextureSlot | null {
    const best = this.getBest(image);
    return best === null ? null : image.levels.get(best)!.slot;
  }

  /** ms of `performance.now()` until which something fades in */
  getFadeEnd() {
    return this.fadeEnd;
  }

  /** The picture to draw below the other one, `isColor` for the placeholder. */
  getFade(image: GpuImage, now: number) {
    const { fade } = image;
    if (!fade || now >= fade.start + FADE_TIME) {
      image.fade = null;
      return null;
    }
    const slot =
      fade.from === null ? null : image.levels.get(fade.from)?.slot ?? null;
    return fade.from !== null && !slot ? null : { slot, start: fade.start };
  }

  private getBest(image: GpuImage): Level | null {
    let best: Level | null = null;
    const wanted = getRank(image.wanted);
    for (const level of image.levels.keys()) {
      const rank = getRank(level);
      if (
        best === null ||
        // the smallest one that is enough, else the largest
        (rank >= wanted
          ? getRank(best) < wanted || rank < getRank(best)
          : getRank(best) < wanted && rank > getRank(best))
      ) {
        best = level;
      }
    }
    return best;
  }

  /** the longest side of the largest texture, for the test page */
  getSize(key: string) {
    let size = 0;
    const image = this.images.get(key);
    for (const level of image?.levels.keys() ?? []) {
      const full = image!.size
        ? Math.max(image!.size.width, image!.size.height)
        : Infinity;
      size = Math.max(size, level || full);
    }
    return size;
  }

  /** Images in the view with nothing to show. */
  getMissing() {
    let count = 0;
    for (const image of this.images.values()) {
      count += image.isInView && !image.levels.size ? 1 : 0;
    }
    return count;
  }

  /** Images in the view that are not as sharp as they will get. */
  getPendingInView() {
    let count = 0;
    for (const image of this.images.values()) {
      count +=
        image.isInView && !image.failed && !this.hasWanted(image) ? 1 : 0;
    }
    return count;
  }

  /** What to load for the image, and how much it matters: the lowest first. */
  private getLoad(image: GpuImage): { level: Level; rank: number } | null {
    const { wanted, later, isInView, wantedSize } = image;
    if (
      image.isLoading ||
      image.failed ||
      // its thumbnail comes first
      (image.thumbnail && !image.thumbnailLevel)
    ) {
      return null;
    }
    const best = this.getBest(image);
    const isLaterLarger = getRank(later) > getRank(wanted);
    if (isInView && !this.hasWanted(image)) {
      return {
        // in a zoom in, not each size on the way
        level: this.isZooming && isLaterLarger ? later : wanted,
        rank: best === null ? 0 : getRank(best) < wantedSize * 0.5 ? 1 : 2,
      };
    }
    if (best === null) {
      return { level: SMALLEST, rank: isInView ? 0 : 4 };
    }
    if (
      image.laterSize &&
      image.refused !== later &&
      getRank(later) > getRank(SMALLEST) &&
      this.bytes < this.maxBytes * EARLY_SHARE &&
      image.topRank < getRank(later)
    ) {
      return { level: later, rank: 3 };
    }
    return null;
  }

  /** Once for each frame: it looks at every image. */
  private startLoads() {
    this.hasFreeWorker = false;
    if (this.waitingBytes > MAX_WAITING_BYTES) {
      return;
    }
    this.startThumbnails();
    if (!this.workers.idleCount) {
      return;
    }
    const loads: { image: GpuImage; level: Level; rank: number }[] = [];
    for (const image of this.images.values()) {
      const load = this.getLoad(image);
      if (load) {
        loads.push({ image, ...load });
      }
    }
    loads.sort(
      (a, b) => a.rank - b.rank || a.image.distance - b.image.distance,
    );
    for (const { image, level, rank } of loads) {
      if (
        this.workers.idleCount <= (rank >= 3 ? FREE_WORKERS : 0) ||
        this.waitingBytes > MAX_WAITING_BYTES
      ) {
        return;
      }
      image.isLoading = true;
      const levels = image.levels.has(SMALLEST) ? [] : [SMALLEST];
      if (!image.levels.has(level) && level !== SMALLEST) {
        levels.push(level);
      }
      this.workers.run({
        blob: image.blob,
        levels,
        onDone: (result) => this.receive(image, result),
      });
    }
  }

  /** The smallest sizes come from the thumbnail. That takes a few ms, and the file
   * of an image that is far away is not decoded for them. */
  private startThumbnails() {
    if (!this.thumbnailWorkers.idleCount) {
      return;
    }
    const waiting: { image: GpuImage; level: Level }[] = [];
    for (const image of this.images.values()) {
      if (
        !image.thumbnail ||
        image.thumbnailLevel === 256 ||
        image.isLoading ||
        image.failed
      ) {
        continue;
      }
      const size = Math.max(image.wantedSize, image.laterSize, image.farSize);
      const level = size > SMALLEST * MAX_STRETCH ? 256 : SMALLEST;
      if (level > image.thumbnailLevel && image.topRank < level) {
        waiting.push({ image, level });
      }
    }
    waiting.sort(
      (a, b) =>
        Math.sign(a.image.topRank) - Math.sign(b.image.topRank) ||
        a.image.distance - b.image.distance,
    );
    for (const { image, level } of waiting) {
      if (!this.thumbnailWorkers.idleCount) {
        return;
      }
      image.isLoading = true;
      image.thumbnailLevel = level;
      this.thumbnailWorkers.run({
        blob: image.thumbnail!,
        levels: [SMALLEST, 256].filter(
          (other) => other <= level && !image.levels.has(other),
        ),
        onDone: (result) => {
          if (result) {
            this.addUploads(
              image,
              result.levels.filter(({ level: made, bitmap }) => {
                // a thumbnail that is too small is not sharp at this size
                const isGood =
                  made === SMALLEST ||
                  Math.max(result.width, result.height) >= made * 0.7;
                if (!isGood) {
                  bitmap.close();
                }
                return isGood;
              }),
            );
          }
          if (!this.uploads.some((upload) => upload.image === image)) {
            image.isLoading = false;
          }
          this.hasFreeWorker = true;
          this.onReady();
        },
      });
    }
  }

  private addUploads(image: GpuImage, levels: Decoded["levels"]) {
    for (const { level, bitmap } of levels) {
      const bytes = getTextureBytes(bitmap.width, bitmap.height, 1, true);
      this.waitingBytes += bytes;
      this.uploads.push({
        image,
        level,
        bitmap,
        bytes,
        texture: null,
        rows: 0,
      });
    }
    // what the view waits for first
    this.uploads.sort(
      (a, b) =>
        // one that has begun holds its texture already
        b.rows - a.rows ||
        Number(b.image.isInView) - Number(a.image.isInView) ||
        a.image.distance - b.image.distance,
    );
    this.onReady();
  }

  private receive(image: GpuImage, result: Decoded | null) {
    if (!result) {
      image.failed = true;
      this.failedBlobs.add(image.blob);
      this.failedCount++;
      image.isLoading = false;
      this.version++;
    } else {
      image.size = { width: result.width, height: result.height };
      if (image.wantedSize) {
        // the size of the file was not known
        image.wanted = this.getLevel(
          image,
          image.wanted ? Math.min(image.wantedSize, image.wanted) : Infinity,
        );
      }
      this.addUploads(image, result.levels);
    }
    this.hasFreeWorker = true;
    this.onReady();
  }

  get hasUploads() {
    return this.uploads.length > 0 || this.hasFreeWorker;
  }

  /** Uploads what fits into a frame. Returns whether the view shows some of
   * it. */
  uploadSome(isMoving: boolean) {
    let isShown = false;
    const limit = UPLOAD_LIMITS[isMoving ? "moving" : "resting"];
    const start = performance.now();
    let bytes = 0;
    let isDone = false;
    while (
      this.uploads.length &&
      (bytes === 0 ||
        (bytes + Math.min(this.uploads[0].bytes, STRIP_BYTES) <= limit.bytes &&
          performance.now() - start < limit.time))
    ) {
      const upload = this.uploads[0];
      bytes += this.uploadStrip(upload);
      if (upload.rows >= upload.bitmap.height) {
        this.uploads.shift();
        this.finishUpload(upload);
        isShown ||= upload.image.isInView;
        isDone = true;
      }
    }
    if (isDone) {
      this.hasFreeWorker = true;
    }
    if (this.hasFreeWorker) {
      this.startLoads();
    }
    return isShown;
  }

  /** Returns how many bytes it sent. */
  private uploadStrip(upload: Upload) {
    const { image, level, bitmap } = upload;
    const { width, height } = bitmap;
    if (!upload.texture) {
      const isCurrent = this.current.has(image) && !image.levels.has(level);
      upload.texture = isCurrent ? this.allocate(level, width, height) : null;
      if (!upload.texture) {
        if (isCurrent) {
          // no space is left: what it has must do
          image.refused = level;
        }
        upload.rows = height;
        return 0;
      }
    }
    const rows = Math.min(
      height - upload.rows,
      level && level <= MAX_SHARED_LEVEL
        ? height
        : Math.max(1, Math.floor(STRIP_BYTES / (width * 4))),
    );
    this.core.uploadRows(upload.texture.slot, bitmap, upload.rows, rows);
    upload.rows += rows;
    return rows * width * 4;
  }

  private finishUpload({ image, level, bitmap, bytes, texture }: Upload) {
    this.waitingBytes -= bytes;
    bitmap.close();
    if (!this.uploads.some((other) => other.image === image)) {
      image.isLoading = false;
    }
    if (!texture) {
      return;
    }
    if (!this.current.has(image)) {
      // the image has gone meanwhile
      this.freeTexture(level, texture);
      return;
    }
    this.core.makeMips(texture.slot);
    const from = this.getBest(image);
    image.levels.set(level, texture);
    image.topRank = Math.max(image.topRank, getRank(level));
    this.uploadCount++;
    this.version++;
    if (
      image.isInView &&
      this.getBest(image) === level &&
      (from === null || getRank(from) < image.wantedSize * FADE_BELOW)
    ) {
      // a second one does not start again from the first picture
      const start = performance.now();
      image.fade = { from: image.fade ? image.fade.from : from, start };
      this.fadeEnd = Math.max(this.fadeEnd, start + FADE_TIME);
    }
  }

  private allocate(
    level: Level,
    width: number,
    height: number,
  ): LevelTexture | null {
    const layers = level ? SHARED_LAYERS[level] ?? 0 : 0;
    const bytes = getTextureBytes(width, height, 1, true);
    if (!layers) {
      if (!this.makeSpace(bytes)) {
        return null;
      }
      const [slot] = this.core.createTexture(width, height, 1, true);
      this.bytes += bytes;
      return { slot, bytes };
    }
    let slots = this.free.get(level);
    if (!slots) {
      slots = [];
      this.free.set(level, slots);
    }
    if (!slots.length) {
      if (!this.makeSpace(bytes * layers) && level !== SMALLEST) {
        // one that no view needs now, or none
        this.dropUnused(level);
        const slot = slots.pop();
        return slot ? { slot, bytes: 0 } : null;
      }
      slots.push(...this.core.createTexture(width, height, layers, true));
      this.bytes += getTextureBytes(width, height, layers, true);
    }
    return { slot: slots.pop()!, bytes: 0 };
  }

  /** Whether the image can lose this size without a change on the screen. */
  private isUnused(image: GpuImage, level: Level) {
    return (
      level !== SMALLEST &&
      image.levels.get(level)!.slot !== this.getSlot(image)
    );
  }

  private *getUnused() {
    const all = [...this.images.values()].sort(
      (a, b) => a.lastUsed - b.lastUsed,
    );
    for (const image of all) {
      for (const level of [...image.levels.keys()]) {
        if (
          level !== SMALLEST &&
          (!image.wantedSize || this.isUnused(image, level))
        ) {
          yield { image, level };
        }
      }
    }
  }

  private makeSpace(bytes: number) {
    if (this.bytes + bytes <= this.maxBytes) {
      return true;
    }
    for (const { image, level } of this.getUnused()) {
      if (this.bytes + bytes <= this.maxBytes) {
        break;
      }
      this.dropLevel(image, level);
    }
    return this.bytes + bytes <= this.maxBytes;
  }

  private dropUnused(level: Level) {
    for (const unused of this.getUnused()) {
      if (unused.level === level) {
        this.dropLevel(unused.image, level);
      }
    }
  }

  private dropLevel(image: GpuImage, level: Level) {
    const texture = image.levels.get(level)!;
    image.levels.delete(level);
    image.topRank = Math.max(-1, ...[...image.levels.keys()].map(getRank));
    if (image.fade?.from === level) {
      image.fade = null;
    }
    this.freeTexture(level, texture);
    this.version++;
  }

  private freeTexture(level: Level, { slot, bytes }: LevelTexture) {
    if (bytes) {
      this.core.destroyTexture(slot);
      this.bytes -= bytes;
    } else {
      const free = this.free.get(level)!;
      free.push(slot);
      this.freeShared(level, free, slot.texture);
    }
  }

  /** a shared texture with no image left */
  private freeShared(level: Level, free: TextureSlot[], texture: GPUTexture) {
    const layers = SHARED_LAYERS[level];
    if (
      free.filter((slot) => slot.texture === texture).length === layers &&
      (free.length > layers || this.bytes > this.maxBytes * 0.7)
    ) {
      // in place: a caller can hold the list
      const kept = free.filter((slot) => slot.texture !== texture);
      free.splice(0, free.length, ...kept);
      this.core.destroyTexture({ texture } as TextureSlot);
      this.bytes -= getTextureBytes(level, level, layers, true);
    }
  }

  private remove(key: string) {
    const image = this.images.get(key)!;
    this.images.delete(key);
    this.current.delete(image);
    for (const level of [...image.levels.keys()]) {
      this.dropLevel(image, level);
    }
  }

  /** Frees the images that the scene no longer has. */
  keepOnly(keys: ReadonlySet<string>) {
    for (const key of [...this.images.keys()]) {
      if (!keys.has(key)) {
        this.remove(key);
      }
    }
  }
}
