import { MAX_SHARED_LEVEL } from "./decodeWorkers";
import { getTextureBytes } from "./gpuCore";

import type { Decoded, DecodeWorkers, Level } from "./decodeWorkers";
import type { GpuCore, TextureSlot } from "./gpuCore";

/** The smallest one stays for every image, so that none is ever missing: 22 KB
 * each, 22 MB for 1,000 images. */
const SMALLEST = 64;
const LEVELS: readonly Level[] = [SMALLEST, MAX_SHARED_LEVEL, 1024, 2048];
/** how many images share a texture */
const SHARED_LAYERS: Record<number, number> = {
  [SMALLEST]: 128,
  [MAX_SHARED_LEVEL]: 16,
};
/** An image can be drawn this much larger than its texture. */
const MAX_STRETCH = 1.15;
/** for each frame: an upload runs on the main thread */
const MAX_UPLOAD_BYTES = 6 * 1024 * 1024;
const MAX_UPLOAD_TIME = 2;
/** During a zoom, a texture stays until it has less than this part of the px that
 * it needs: the size changes with each step. */
const ZOOM_TOLERANCE = 0.3;
/** decoded images that wait for their upload */
const MAX_WAITING_BYTES = 96 * 1024 * 1024;

type LevelTexture = { slot: TextureSlot; bytes: number };

export type GpuImage = {
  blob: Blob;
  thumbnail: HTMLImageElement | null;
  /** the thumbnail was too small, or could not be used */
  isThumbnailUsed: boolean;
  /** of the file, as soon as it is decoded */
  size: { width: number; height: number } | null;
  levels: Map<Level, LevelTexture>;
  /** the longest side on the screen, in device px */
  wantedSize: number;
  wanted: Level;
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
};

/** Full size counts as larger than each other one. */
const getRank = (level: Level) => level || Infinity;

/**
 * The images as textures, in the size that the view needs. The limit is a hard
 * one: when the images in the view would need more, they all get less sharp.
 */
export class ImageTextures {
  private readonly images = new Map<string, GpuImage>();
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
    private readonly maxBytes: number,
    private readonly onReady: () => void,
  ) {}

  get(
    key: string,
    blob: Blob,
    thumbnail: HTMLImageElement | null = null,
  ): GpuImage {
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
        isThumbnailUsed: false,
        size: null,
        levels: new Map(),
        wantedSize: 0,
        wanted: SMALLEST,
        lastUsed: 0,
        isInView: false,
        isLoading: false,
        failed: false,
        refused: null,
      };
      this.images.set(key, image);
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
      image.isInView = false;
      if (isNewView) {
        image.refused = null;
      }
    }
  }

  want(image: GpuImage, size: number, isInView: boolean) {
    image.wantedSize = Math.max(image.wantedSize, size);
    image.isInView ||= isInView;
    image.lastUsed = this.view;
  }

  /** Call it after the last `want`. */
  endView() {
    const wanted = [...this.images.values()].filter(
      (image) => image.wantedSize,
    );
    // the part of the limit that is not for the smallest sizes
    const limit = this.maxBytes - this.getSmallestBytes();
    let sharpness = 1;
    for (; sharpness > 0.02; sharpness *= 0.8) {
      let bytes = 0;
      for (const image of wanted) {
        // what is near, but not in the view, comes last
        const factor =
          image.isInView || sharpness === 1 ? sharpness : sharpness / 2;
        image.wanted = this.getLevel(image, image.wantedSize * factor);
        bytes +=
          image.wanted === SMALLEST ? 0 : this.getBytes(image, image.wanted);
      }
      if (bytes <= limit * 0.9) {
        break;
      }
    }
    for (const image of this.images.values()) {
      if (!image.wantedSize) {
        image.wanted = SMALLEST;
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
  private hasWanted({ levels, wanted, wantedSize, refused }: GpuImage) {
    return (
      levels.has(wanted) ||
      refused === wanted ||
      (this.isZooming &&
        [...levels.keys()].some(
          (level) => getRank(level) >= wantedSize * ZOOM_TOLERANCE,
        )) ||
      (this.bytes < this.maxBytes * 0.8 &&
        [...levels.keys()].some((level) => getRank(level) > getRank(wanted)))
    );
  }

  /** the texture to draw the image with now */
  getSlot(image: GpuImage): TextureSlot | null {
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
    return best === null ? null : image.levels.get(best)!.slot;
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

  private startLoads() {
    if (!this.workers.hasIdle || this.waitingBytes > MAX_WAITING_BYTES) {
      return;
    }
    const missing = [...this.images.values()].filter(
      (image) =>
        !image.isLoading &&
        !image.failed &&
        (!image.levels.has(SMALLEST) || !this.hasWanted(image)),
    );
    // what is in the view and has nothing to show first
    missing.sort(
      (a, b) =>
        Number(b.isInView) - Number(a.isInView) ||
        a.levels.size - b.levels.size ||
        b.lastUsed - a.lastUsed,
    );
    for (const image of missing) {
      if (!this.workers.hasIdle || this.waitingBytes > MAX_WAITING_BYTES) {
        return;
      }
      const levels: Level[] = [];
      if (!image.levels.has(SMALLEST)) {
        levels.push(SMALLEST);
      }
      if (!levels.includes(image.wanted) && !this.hasWanted(image)) {
        levels.push(image.wanted);
      }
      image.isLoading = true;
      if (this.loadThumbnail(image)) {
        continue;
      }
      this.workers.run({
        blob: image.blob,
        levels,
        onDone: (result) => this.receive(image, result),
      });
    }
  }

  /** The smallest sizes come from the thumbnail that the browser has loaded:
   * the file of an image that is far away is not decoded for them. */
  private loadThumbnail(image: GpuImage) {
    const { thumbnail, wanted, levels } = image;
    if (!thumbnail || image.isThumbnailUsed) {
      return false;
    }
    image.isThumbnailUsed = true;
    const { naturalWidth, naturalHeight } = thumbnail;
    const longest = Math.max(naturalWidth, naturalHeight);
    const sizes = [SMALLEST, MAX_SHARED_LEVEL].filter(
      (level) =>
        !levels.has(level) &&
        (level === SMALLEST || (level === wanted && longest >= level * 0.8)),
    );
    if (!sizes.length) {
      return false;
    }
    Promise.all(
      sizes.map(async (level) => ({
        level,
        bitmap: await createImageBitmap(thumbnail, {
          resizeWidth: level,
          resizeHeight: level,
          resizeQuality: "medium",
        }),
      })),
    ).then(
      (made) => this.addUploads(image, made),
      () => {
        image.isLoading = false;
        this.onReady();
      },
    );
    return true;
  }

  private addUploads(image: GpuImage, levels: Decoded["levels"]) {
    for (const { level, bitmap } of levels) {
      const bytes = getTextureBytes(bitmap.width, bitmap.height, 1, true);
      this.waitingBytes += bytes;
      this.uploads.push({ image, level, bitmap, bytes });
    }
    // what the view waits for first
    this.uploads.sort(
      (a, b) => Number(b.image.isInView) - Number(a.image.isInView),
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
    this.startLoads();
    this.onReady();
  }

  get hasUploads() {
    return this.uploads.length > 0;
  }

  /** Uploads what fits into a frame. Returns whether the view shows some of
   * it. */
  uploadSome() {
    let isShown = false;
    const start = performance.now();
    let bytes = 0;
    while (
      this.uploads.length &&
      (bytes === 0 ||
        (bytes + this.uploads[0].bytes <= MAX_UPLOAD_BYTES &&
          performance.now() - start < MAX_UPLOAD_TIME))
    ) {
      const upload = this.uploads.shift()!;
      this.waitingBytes -= upload.bytes;
      bytes += upload.bytes;
      isShown ||= upload.image.isInView;
      this.upload(upload);
    }
    if (bytes) {
      this.version++;
      this.startLoads();
    }
    return isShown;
  }

  private upload({ image, level, bitmap }: Upload) {
    const { width, height } = bitmap;
    if (!this.uploads.some((other) => other.image === image)) {
      image.isLoading = false;
    }
    const isCurrent = [...this.images.values()].includes(image);
    if (isCurrent && !image.levels.has(level)) {
      const texture = this.allocate(level, width, height);
      if (texture) {
        this.core.upload(texture.slot, bitmap, { width, height });
        image.levels.set(level, texture);
        this.uploadCount++;
      } else {
        // no space is left: what it has must do
        image.refused = level;
      }
    }
    bitmap.close();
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
    const { slot, bytes } = image.levels.get(level)!;
    image.levels.delete(level);
    if (bytes) {
      this.core.destroyTexture(slot);
      this.bytes -= bytes;
    } else {
      const free = this.free.get(level)!;
      free.push(slot);
      this.freeShared(level, free, slot.texture);
    }
    this.version++;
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
