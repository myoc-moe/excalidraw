import { MAX_SHARED_LEVEL } from "./decodeWorkers";
import { getTextureBytes } from "./gpuCore";

import type {
  Decoded,
  DecodedPart,
  DecodeWorkers,
  Level,
  Part,
  PartWorker,
} from "./decodeWorkers";
import type { GpuCore, TextureSlot } from "./gpuCore";

/** The smallest one stays for every image, so that none is ever missing: 22 KB
 * each, 22 MB for 1,000 images. */
const SMALLEST = 64;
const MAX_LEVEL = 2048;
/** the most photos that show a part with all px at the same time */
const MAX_DETAILS = 4;
/** A part is this much larger than what shows, on each side, for the next steps
 * of a pan. */
const DETAIL_MARGIN = 0.25;
const LEVELS: readonly Level[] = [
  SMALLEST,
  128,
  256,
  MAX_SHARED_LEVEL,
  1024,
  MAX_LEVEL,
];
/** how many images share a texture */
const SHARED_LAYERS: Record<number, number> = {
  [SMALLEST]: 128,
  128: 32,
  256: 16,
  [MAX_SHARED_LEVEL]: 8,
};
/** The longest side of the last mipmap: for less, an image has its own smallest
 * size. */
const SMALLEST_MIP = 16;
/** An image can be drawn this much larger than its texture. */
const MAX_STRETCH = 1.15;
/** For each frame, while the view moves and while it rests: an upload runs on the
 * main thread. A large image goes in strips over several frames. */
const UPLOAD_LIMITS = {
  moving: { bytes: 4 * 1024 * 1024, time: 1.5 },
  resting: { bytes: 16 * 1024 * 1024, time: 5 },
};
/** ms for a view that rests and has images with no picture yet */
const FIRST_PICTURES_TIME = 30;
/** Each upload is a step of its own for the graphics chip, also a small one. */
const MAX_UPLOADS_MOVING = 8;
const STRIP_BYTES = 2 * 1024 * 1024;
/** While the zoom changes, an image is sharp enough with this part of the px that
 * it needs. */
const ZOOM_TOLERANCE = 0.6;
/** The same for a pan: the rest comes when the view rests. An image is stretched
 * by `MAX_STRETCH` besides. */
export const PAN_TOLERANCE = 0.83;
/** Below it, the better picture fades in: a jump would be seen. */
const FADE_BELOW = 0.7;
export const FADE_TIME = 140;
/** Images that the view may need soon are loaded up to this part of the limit, and
 * only while this many workers stay free for what it needs now. */
const EARLY_SHARE = 0.7;
const FREE_WORKERS = 1;
/** The same for thumbnails of what is further away. */
const FAR_SHARE = 0.55;
/** decoded images that wait for their upload */
const MAX_WAITING_BYTES = 96 * 1024 * 1024;

type LevelTexture = { slot: TextureSlot; bytes: number };

export type GpuImage = {
  /** Null while only the thumbnail is there: the host can load files later. */
  blob: Blob | null;
  thumbnail: Blob | null;
  hasThumbnailFailed: boolean;
  /** px of its longest side, as soon as it is decoded */
  thumbnailSize: number;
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
  /** What the view shows of it, when that needs more px than the largest size of
   * the whole image has. */
  neededPart: Part | null;
  detail: Detail | null;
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

/** A part of a photo with all of its px. */
type Detail = {
  slot: TextureSlot;
  part: Part;
  /** px that the longest side of the whole image has at this size */
  density: number;
  bytes: number;
  start: number;
};

type Upload = {
  image: GpuImage;
  level: Level;
  bitmap: ImageBitmap;
  bytes: number;
  texture: LevelTexture | null;
  /** how many rows are there */
  rows: number;
  detail: Pick<Detail, "part" | "density"> | null;
};

/** the part of the px of a size that a thumbnail needs for it */
const MIN_THUMBNAIL_SHARE = 0.7;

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
  /** for all that the view shows, and may show soon */
  private activeBytes = 0;
  /** a load has ended, so another one can start */
  private hasFreeWorker = false;
  private isZooming = false;
  private isMoving = false;
  /** how much of the px that the view needs fit into the memory */
  private sharpness = 1;
  /** what to make of thumbnails, the next one last */
  private thumbnailQueue: { image: GpuImage; level: Level }[] = [];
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
    private readonly partWorker: PartWorker,
    private readonly maxBytes: number,
    private readonly onReady: () => void,
    /** On a computer, the workers are fast enough to load the right size also
     * during a pan. */
    private readonly panTolerance = 1,
  ) {}

  get(key: string, blob: Blob | null, thumbnail: Blob | null): GpuImage {
    let image = this.images.get(key);
    if (image && !image.blob && blob && image.thumbnail === thumbnail) {
      image.blob = blob;
    }
    if (image && image.blob !== blob) {
      // another file: the old picture stays away, it can be a hidden one
      this.remove(key);
      image = undefined;
    }
    if (!image) {
      image = {
        blob,
        thumbnail,
        hasThumbnailFailed: false,
        thumbnailSize: 0,
        size: null,
        levels: new Map(),
        topRank: -1,
        wantedSize: 0,
        wanted: SMALLEST,
        laterSize: 0,
        later: SMALLEST,
        farSize: 0,
        neededPart: null,
        detail: null,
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
  hasFailed(blob: Blob | null) {
    return !!blob && this.failedBlobs.has(blob);
  }

  /** Call it with each new view, before `want`. */
  startView(isZooming: boolean, isMoving: boolean, isNewView: boolean) {
    this.view++;
    this.isZooming = isZooming;
    this.isMoving = isMoving;
    for (const image of this.images.values()) {
      image.wantedSize = 0;
      image.laterSize = 0;
      image.farSize = 0;
      image.neededPart = null;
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
      part,
    }: {
      size: number;
      laterSize: number;
      farSize: number;
      distance: number;
      /** what the view shows of the image */
      part: Part | null;
    },
  ) {
    image.wantedSize = Math.max(image.wantedSize, size);
    image.laterSize = Math.max(image.laterSize, laterSize);
    image.farSize = Math.max(image.farSize, farSize);
    image.distance = Math.min(image.distance, distance);
    if (part) {
      // the same photo can be in the view twice
      const old = image.neededPart;
      image.neededPart = old
        ? [
            Math.min(old[0], part[0]),
            Math.min(old[1], part[1]),
            Math.max(old[2], part[2]),
            Math.max(old[3], part[3]),
          ]
        : part;
    }
    if (size) {
      image.isInView = true;
    }
    // what may come soon goes after what is old
    image.lastUsed = Math.max(
      image.lastUsed,
      this.view - (size ? 0 : laterSize ? 1 : 2),
    );
  }

  /** Call it after the last `want`. */
  endView() {
    const wanted: GpuImage[] = [];
    for (const image of this.images.values()) {
      image.wanted = SMALLEST;
      image.later = image.laterSize
        ? this.getLoadLevel(image, image.laterSize)
        : SMALLEST;
      if (image.wantedSize) {
        wanted.push(image);
      }
    }
    // the part of the limit that is not for the smallest sizes
    const limit = this.maxBytes - this.getSmallestBytes();
    const setWanted = (sharpness: number) => {
      let bytes = 0;
      for (const image of wanted) {
        image.wanted = this.getLoadLevel(image, image.wantedSize * sharpness);
        bytes +=
          image.wanted === SMALLEST ? 0 : this.getBytes(image, image.wanted);
      }
      this.activeBytes = bytes;
      return bytes <= limit * 0.9;
    };
    // from the last one: the next view needs about the same
    let { sharpness } = this;
    while (setWanted(sharpness) && sharpness < 1) {
      sharpness = Math.min(1, sharpness / 0.8);
    }
    while (sharpness > 0.02 && !setWanted(sharpness)) {
      sharpness *= 0.8;
    }
    this.sharpness = sharpness;
    // the rest of the limit is for what may come, the closest first
    const others = [...this.images.values()]
      .filter(
        (image) => !image.wantedSize && (image.laterSize || image.farSize),
      )
      .sort((a, b) => a.distance - b.distance);
    for (const image of others) {
      const size = image.laterSize || Math.min(image.farSize, 256);
      const bytes = this.getBytes(image, this.getLevel(image, size));
      const share = image.laterSize ? EARLY_SHARE : FAR_SHARE;
      if (
        // What is far away can wait. During a pan it is another part of the board
        // with each step, and most of it would leave the memory unseen.
        (this.isMoving && !image.laterSize) ||
        this.activeBytes + bytes > limit * share
      ) {
        image.laterSize = 0;
        image.later = SMALLEST;
        image.farSize = 0;
      } else {
        this.activeBytes += bytes;
      }
    }
    this.startLoads();
    this.updateDetails();
  }

  /** Whether a size on the screen needs a part with all px. */
  needsDetail({ size: file }: GpuImage, size: number) {
    return (
      size > MAX_LEVEL * MAX_STRETCH &&
      !!file &&
      Math.max(file.width, file.height) > MAX_LEVEL
    );
  }

  private getDensity(image: GpuImage) {
    return Math.min(
      image.wantedSize,
      Math.max(image.size!.width, image.size!.height),
    );
  }

  private hasDetail(image: GpuImage) {
    const { detail, neededPart: part } = image;
    return (
      !!detail &&
      !!part &&
      detail.density >=
        this.getDensity(image) * (this.isZooming ? ZOOM_TOLERANCE : 0.95) &&
      detail.part[0] <= part[0] + 1e-4 &&
      detail.part[1] <= part[1] + 1e-4 &&
      detail.part[2] >= part[2] - 1e-4 &&
      detail.part[3] >= part[3] - 1e-4
    );
  }

  private getDetailed() {
    return [...this.current]
      .filter(({ neededPart, failed }) => neededPart && !failed)
      .sort((a, b) => a.distance - b.distance)
      .slice(0, MAX_DETAILS);
  }

  private updateDetails() {
    const needed = this.getDetailed();
    for (const image of this.current) {
      if (image.detail && !needed.includes(image)) {
        this.dropDetail(image);
      }
    }
    if (this.partWorker.isBusy || this.uploads.some(({ detail }) => detail)) {
      return;
    }
    const image = needed.find((candidate) => !this.hasDetail(candidate));
    if (!image) {
      return;
    }
    const [x1, y1, x2, y2] = image.neededPart!;
    const marginX = (x2 - x1) * DETAIL_MARGIN;
    const marginY = (y2 - y1) * DETAIL_MARGIN;
    const density = this.getDensity(image);
    this.partWorker.run(
      image.blob!,
      [
        Math.max(0, x1 - marginX),
        Math.max(0, y1 - marginY),
        Math.min(1, x2 + marginX),
        Math.min(1, y2 + marginY),
      ],
      density,
      (result) => {
        if (result) {
          this.addDetail(image, result, density);
        }
        this.onReady();
      },
    );
  }

  private addDetail(
    image: GpuImage,
    { bitmap, part }: DecodedPart,
    density: number,
  ) {
    const bytes = getTextureBytes(bitmap.width, bitmap.height, 1, false);
    this.waitingBytes += bytes;
    this.uploads.unshift({
      image,
      level: 0,
      bitmap,
      bytes,
      texture: null,
      rows: 0,
      detail: { part, density },
    });
  }

  private dropDetail(image: GpuImage) {
    if (image.detail) {
      this.core.destroyTexture(image.detail.slot);
      this.bytes -= image.detail.bytes;
      image.detail = null;
      this.version++;
    }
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
    for (const level of LEVELS) {
      if (
        level * MAX_STRETCH >= size &&
        level < longest &&
        // this one comes from the thumbnail, which has fewer px
        !(
          level === MAX_SHARED_LEVEL &&
          image.thumbnailSize &&
          size > image.thumbnailSize * MAX_STRETCH &&
          this.isFromThumbnail(image, level)
        )
      ) {
        return level;
      }
    }
    // see `Detail`
    return longest > MAX_LEVEL ? MAX_LEVEL : 0;
  }

  /** While the view moves, a smaller one that is there sooner is better, but not
   * than the right one that is there already. */
  private getLoadLevel(image: GpuImage, size: number): Level {
    const level = this.getLevel(image, size);
    return this.isMoving && !image.levels.has(level)
      ? this.getLevel(image, size * this.panTolerance)
      : level;
  }

  /** Whether the thumbnail has enough px for this size, or may have them. */
  private isFromThumbnail(image: GpuImage, level: Level) {
    const { thumbnail, thumbnailSize, hasThumbnailFailed } = image;
    return (
      !!thumbnail &&
      !hasThumbnailFailed &&
      !!level &&
      level <= MAX_SHARED_LEVEL &&
      (level === SMALLEST ||
        !thumbnailSize ||
        thumbnailSize >= level * MIN_THUMBNAIL_SHARE)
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
  private hasWanted(image: GpuImage) {
    const { blob, levels, wanted, wantedSize, refused, topRank } = image;
    return (
      levels.has(wanted) ||
      // the best that there is until the file comes
      (!blob && topRank >= 0 && !this.isFromThumbnail(image, wanted)) ||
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
    if (size === MAX_SHARED_LEVEL && this.isFromThumbnail(image!, size)) {
      size = image!.thumbnailSize;
    }
    return image?.detail && this.hasDetail(image)
      ? Math.max(size, image.detail.density)
      : size;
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
    return (
      count +
      this.getDetailed().filter((image) => !this.hasDetail(image)).length
    );
  }

  /** What to load for the image, and how much it matters: the lowest first. */
  private getLoad(image: GpuImage): { level: Level; rank: number } | null {
    const { wanted, later, isInView, wantedSize } = image;
    if (
      image.isLoading ||
      image.failed ||
      !image.blob ||
      // its thumbnail comes first
      (this.isFromThumbnail(image, SMALLEST) && !image.thumbnailSize)
    ) {
      return null;
    }
    const best = this.getBest(image);
    const isLaterLarger = getRank(later) > getRank(wanted);
    if (isInView && !this.hasWanted(image)) {
      // in a zoom in, not each size on the way
      const level = this.isZooming && isLaterLarger ? later : wanted;
      if (this.isFromThumbnail(image, level)) {
        return null;
      }
      return {
        level,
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
      // for one in the view, whose larger size was not counted
      this.activeBytes < this.maxBytes * EARLY_SHARE &&
      image.topRank < getRank(later) &&
      !this.isFromThumbnail(image, later)
    ) {
      return { level: later, rank: 3 };
    }
    return null;
  }

  /** Once for each frame at most: it looks at every image. */
  startFreeWorkers() {
    if (this.hasFreeWorker) {
      this.startLoads();
    }
  }

  private startLoads() {
    this.hasFreeWorker = false;
    if (this.waitingBytes > MAX_WAITING_BYTES) {
      return;
    }
    this.startThumbnails();
    if (!this.workers.freeCount) {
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
        this.workers.freeCount <= (rank >= 3 ? FREE_WORKERS : 0) ||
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
        blob: image.blob!,
        levels,
        onDone: (result) => this.receive(image, result),
      });
    }
  }

  /** The smallest sizes come from the thumbnail. That takes a few ms, and the file
   * of an image that is far away is not decoded for them. */
  private startThumbnails() {
    const waiting: { image: GpuImage; level: Level }[] = [];
    for (const image of this.images.values()) {
      const level = this.getThumbnailLevel(image);
      if (level !== null) {
        waiting.push({ image, level });
      }
    }
    // What the view shows gets sharp before the rest of the board gets anything.
    const getOrder = ({ isInView, laterSize, topRank }: GpuImage) =>
      (isInView ? 0 : laterSize ? 2 : 4) + (topRank < 0 ? 0 : 1);
    this.thumbnailQueue = waiting.sort(
      (a, b) =>
        getOrder(b.image) - getOrder(a.image) ||
        b.image.distance - a.image.distance,
    );
    this.continueThumbnails();
  }

  /** The size to make of the thumbnail now. */
  private getThumbnailLevel(image: GpuImage): Level | null {
    if (
      image.isLoading ||
      image.failed ||
      !this.isFromThumbnail(image, SMALLEST)
    ) {
      return null;
    }
    if (image.isInView && this.hasWanted(image)) {
      return image.laterSize && this.isMoving
        ? this.getThumbnailLevelFor(image, image.later)
        : null;
    }
    return this.getThumbnailLevelFor(
      image,
      image.isInView
        ? this.isZooming && getRank(image.later) > getRank(image.wanted)
          ? image.later
          : image.wanted
        : image.laterSize
        ? image.later
        : image.farSize
        ? this.getLevel(image, Math.min(image.farSize, 256))
        : SMALLEST,
    );
  }

  private getThumbnailLevelFor(image: GpuImage, wanted: Level): Level | null {
    let level = SMALLEST;
    for (const other of LEVELS) {
      if (
        getRank(other) <= getRank(wanted) &&
        this.isFromThumbnail(image, other)
      ) {
        level = other;
      }
    }
    return image.levels.has(level) ||
      image.refused === level ||
      // not worth a step on the way to one from the file
      (level < wanted && image.topRank * 2 >= level) ||
      // Smaller than what is there, only when the view has to do with less.
      (image.topRank > level && (!image.isInView || level !== wanted))
      ? null
      : level;
  }

  private continueThumbnails() {
    while (this.thumbnailWorkers.freeCount) {
      const next = this.thumbnailQueue.pop();
      if (!next) {
        return;
      }
      const { image, level } = next;
      if (image.isLoading || !this.current.has(image)) {
        continue;
      }
      image.isLoading = true;
      this.thumbnailWorkers.run({
        blob: image.thumbnail!,
        levels:
          level === SMALLEST || image.levels.has(SMALLEST)
            ? [level]
            : [SMALLEST, level],
        onDone: (result) => {
          image.hasThumbnailFailed = !result;
          if (result) {
            image.thumbnailSize = Math.max(result.width, result.height);
            this.addUploads(
              image,
              // a thumbnail that is too small is not sharp at this size
              result.levels.filter(({ level: made, bitmap }) => {
                const isGood = this.isFromThumbnail(image, made);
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
          // not only in the next frame: there can be a thousand of them
          this.continueThumbnails();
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
        detail: null,
      });
    }
    // what the view waits for first
    this.uploads.sort(
      (a, b) =>
        // one that has begun holds its texture already
        b.rows - a.rows ||
        Number(!!b.detail) - Number(!!a.detail) ||
        Number(b.image.isInView) - Number(a.image.isInView) ||
        a.image.distance - b.image.distance,
    );
    this.onReady();
  }

  private receive(image: GpuImage, result: Decoded | null) {
    if (!result) {
      image.failed = true;
      this.failedBlobs.add(image.blob!);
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
  uploadSome(
    isMoving: boolean,
    /** how many times longer than on a fast screen a frame takes */
    slowness: number,
    /** ms, a second limit */
    maxTime: number,
  ) {
    let isShown = false;
    const base = UPLOAD_LIMITS[isMoving ? "moving" : "resting"];
    // on a board that opens, one long frame is better than some with no pictures
    const isFirst = !isMoving && this.getMissing() > 0;
    const limit = {
      bytes: base.bytes * slowness * (isFirst ? 4 : 1),
      time: isFirst
        ? FIRST_PICTURES_TIME
        : Math.min(base.time * slowness, maxTime),
    };
    const start = performance.now();
    let bytes = 0;
    let isDone = false;
    let count = 0;
    while (
      this.uploads.length &&
      (!isMoving || count++ < MAX_UPLOADS_MOVING * slowness) &&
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
    return isShown;
  }

  /** Returns how many bytes it sent. */
  private uploadStrip(upload: Upload) {
    const { image, level, bitmap } = upload;
    const { width, height } = bitmap;
    if (!upload.texture) {
      const isCurrent = upload.detail
        ? this.current.has(image) && !!image.neededPart
        : this.current.has(image) && !image.levels.has(level);
      upload.texture = !isCurrent
        ? null
        : upload.detail
        ? this.allocateDetail(width, height)
        : this.allocate(level, width, height, image.isInView);
      if (!upload.texture) {
        if (isCurrent && !upload.detail) {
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

  private finishUpload({
    image,
    level,
    bitmap,
    bytes,
    texture,
    detail,
  }: Upload) {
    this.waitingBytes -= bytes;
    bitmap.close();
    if (
      !detail &&
      !this.uploads.some((other) => other.image === image && !other.detail)
    ) {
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
    if (detail) {
      const hadDetail = !!image.detail;
      this.dropDetail(image);
      const start = performance.now();
      image.detail = {
        ...texture,
        ...detail,
        // the next part of the same photo looks the same where they overlap
        start: hadDetail ? 0 : start,
      };
      if (!hadDetail) {
        this.fadeEnd = Math.max(this.fadeEnd, start + FADE_TIME);
      }
      this.version++;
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

  private allocateDetail(width: number, height: number): LevelTexture {
    const bytes = getTextureBytes(width, height, 1, false);
    // It is what the user looks at, and there are only a few: it comes in any
    // case.
    this.makeSpace(bytes);
    const [slot] = this.core.createTexture(width, height, 1, false);
    this.bytes += bytes;
    return { slot, bytes };
  }

  private allocate(
    level: Level,
    width: number,
    height: number,
    isNeeded: boolean,
  ): LevelTexture | null {
    const layers = level ? SHARED_LAYERS[level] ?? 0 : 0;
    const bytes = getTextureBytes(width, height, 1, true);
    if (!layers) {
      if (!this.makeSpace(bytes, isNeeded)) {
        return null;
      }
      const [slot] = this.core.createTexture(
        width,
        height,
        1,
        true,
        SMALLEST_MIP,
      );
      this.bytes += bytes;
      return { slot, bytes };
    }
    let slots = this.free.get(level);
    if (!slots) {
      slots = [];
      this.free.set(level, slots);
    }
    if (!slots.length) {
      if (!this.makeSpace(bytes * layers, isNeeded) && level !== SMALLEST) {
        // one that no view needs now, or none
        this.dropUnused(level);
        const slot = slots.pop();
        return slot ? { slot, bytes: 0 } : null;
      }
      slots.push(
        ...this.core.createTexture(
          width,
          height,
          layers,
          true,
          level === SMALLEST ? 1 : SMALLEST_MIP,
        ),
      );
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
      // of those that are as old, the one that is further away
      (a, b) => a.lastUsed - b.lastUsed || b.distance - a.distance,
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

  /** What is not `isNeeded` does not push out what may come soon. */
  private makeSpace(bytes: number, isNeeded = true) {
    if (this.bytes + bytes <= this.maxBytes) {
      return true;
    }
    for (const { image, level } of this.getUnused()) {
      if (
        this.bytes + bytes <= this.maxBytes ||
        (!isNeeded && image.lastUsed >= this.view - 2)
      ) {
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
    this.dropDetail(image);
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
