import { isAndroid, isChrome, isIOS, MIME_TYPES } from "@excalidraw/common";
import { getBinaryFileBlob } from "@excalidraw/element";

import type { FileId } from "@excalidraw/element/types";

import { lossGuard } from "./lossGuard";
import { DecodeWorkers, MIDDLE_SIZE, PHOTO_PIXELS } from "./decodeWorker";

import type { AppClassProperties, BinaryFileData } from "../../types";
import type { DecodedImage, DecodedThumbnail, ImageInfo } from "./decodeWorker";
import type { FrameBudget } from "./frameBudget";

const isSmallDevice = isIOS || isAndroid;
const MB = 1024 * 1024;

/** The hard limit for the textures of all images. */
export const IMAGE_TEXTURES_MAX_BYTES =
  (isIOS ? 64 : isAndroid ? 112 : 256) * MB;
/** decoded pictures that wait for their upload */
const MAX_WAITING_BYTES = (isIOS ? 8 : isAndroid ? 24 : 64) * MB;
/** ms between two photos. Safari ends a page that takes too much memory, and gives
 * that of a decoded photo back a moment later: so an iPad gets them one by one.
 * Until then, their thumbnails or middle copies show. */
const PHOTO_PAUSE = isIOS ? 60 : 0;
/** the same while the view moves */
const PHOTO_PAUSE_MOVING = isIOS ? 250 : 0;
/** The middle copies are files, which a browser can keep on the disk. */
const MAX_MIDDLE_BYTES = (isSmallDevice ? 64 : 192) * MB;
/** An original with fewer px (longest side) decodes fast enough without one. */
const MIN_FOR_MIDDLE = MIDDLE_SIZE * 1.5;
/** The smallest upload in MB, unless less is left. */
const MIN_UPLOAD = 0.25;
/** Longest side of a texture. On the way to it, a photo is in memory as the
 * decoded file, a canvas, bytes and the texture. At 4000 px that is 200 MB, and
 * Safari ends the page of an iPad for less than that. */
const MAX_SIZE = isIOS ? 3072 : 4096;
/** the size of the texture of an image that was out of view for long. It shows
 * until a better one is there, so that no place is empty. */
const SMALL_SIZE = 64;
/** A texture up to this longest side has mipmaps only when some element shows it
 * smaller than it is. A graphics driver can take 0.2 to 0.5 MB for each texture
 * with mipmaps, also for a tiny one, and a board has hundreds of them. */
const MAX_SIZE_WITHOUT_MIPMAPS = 256;
/** this much smaller than its texture, an image looks the same without them */
const MIPMAPS_BELOW = 0.9;
/** ms to add the mipmaps of one */
const ADD_MIPMAPS_MS = 0.1;
/** What a still view keeps besides its own images: this many times their size, so
 * that a short way back needs no decode. */
const KEEP = 1;
/** Up to this many times larger than its texture, an image looks sharp. On iOS a
 * bit less so: it saves a photo in memory for each, and at rest they still come. */
const STRETCH = isIOS ? 1.25 : 1.09;
/** the same during a zoom, when nobody can see so much detail */
const ZOOM_STRETCH = 1.25;
/** Thumbnails that one worker decodes at once. One for each message would be a
 * few in a frame, and a board has hundreds. */
const THUMBNAIL_BATCH = 12;
const SMALL_BATCH = 4;
/** ms that a frame of a still view may take for images that have no picture yet:
 * on an open board, one long frame is better than some frames with icons */
const FIRST_PICTURES = 26;
/** ms for the upload of one `<img>`: where it takes longer, the workers do it */
const SLOW_THUMBNAIL = 1;
/** of the limit, for the texture of one image */
const MAX_SHARE_OF_ONE = 0.45;
/** GIFs take their part of the limit in steps of this size, so that a change of
 * them seldom changes the size of an image */
const GIF_STEP = 8 * MB;
/** ms until an image that found no room tries it again: the fade of another one
 * can have ended then */
const RETRY_DELAY = 250;
/** The same for a file that cannot be read, twice as long after each failure, as
 * in `AppLateImages`. */
const RETRY_FILE_DELAY = 10_000;
const MAX_RETRY_FILE_DELAY = 5 * 60_000;
/** files that the host reads at one time: again, or medium copies */
const MAX_REREADS = 6;
/** ms after which one no longer counts for that */
const SLOW_REREAD = 3000;
/** ms until the host is asked again for a medium copy that it did not have, as in
 * `AppLateImages` */
const NO_COPY_DELAY = 10_000;
/** ms of the change from a soft picture to a sharp one */
export const FADE = 140;
/** a smaller step in size cannot be seen, so it needs no fade */
const FADE_RATIO = 1.5;

export type ImageTexture = {
  texture: WebGLTexture;
  width: number;
  height: number;
  /** longest side */
  size: number;
  hasMipmaps: boolean;
  bytes: number;
};

export type ImageRecord = {
  fileId: FileId;
  /** the file, or the thumbnail while there is no file */
  source: unknown;
  info: ImageInfo | null;
  /** longest side of the original, when it is known */
  natural: number;
  /** a smaller file of the same picture */
  middle: Blob | null;
  /** its longest side */
  middleSize: number;
  /** The medium copy of the host (`mediumImages`): `none` when it has none. */
  hostCopy: "unknown" | "asked" | "none" | "used";
  askAgainAt: number;
  /** a middle copy was made before it was needed, or could not be made */
  isPrepared: boolean;
  /** longest side of the thumbnail in px. 0: not known yet, -1: not readable */
  thumbnail: number;
  hasFailed: boolean;
  /** The file cannot be read now. It is tried again after a pause. */
  isDead: boolean;
  /** the pause after the last failure, in ms */
  deadDelay: number;
  /** the bytes that the host gave again, when the file could not be read */
  reread: Blob | null;
  /** The host was asked for them. It is asked once. */
  wasReread: boolean;
  isRereading: boolean;
  /** the last decode was that of the middle copy */
  isFromMiddle: boolean;
  /** a GIF: no frame of it plays yet */
  needsStill: boolean;
  /** the `source` of the last decode, and the longest side that it should give */
  decoded: unknown;
  askedSize: number;
  decodes: number;
  current: ImageTexture | null;
  /** shows below the current one until the fade ends */
  previous: ImageTexture | null;
  /** `performance.now()`, 0 for no fade */
  fadeStart: number;
  /** longest side that the last list needs, in px */
  need: number;
  /** the same for the element that shows it smallest */
  least: number;
  isInView: boolean;
  /** it is in the view, but a zoom is about to push it out */
  isLeaving: boolean;
  priority: number;
  /** whether the limit has room for it, after all that are more urgent */
  hasRoom: boolean;
  /** number of the last list that has the image */
  lastUse: number;
  isUploading: boolean;
  /** how many times in a row no room was left */
  refusals: number;
  /** no room was left: not again before this time */
  retryAt: number;
  /** what it needed then, and the bytes of the texture */
  refusedNeed: number;
  refusedBytes: number;
};

type Upload = {
  record: ImageRecord;
  image: DecodedImage;
  /** the first row that is not uploaded yet */
  row: number;
  target: ImageTexture | null;
};

const getBytes = (width: number, height: number, hasMipmaps = true) =>
  width * height * 4 + (hasMipmaps ? Math.ceil((width * height * 4) / 3) : 0);

/** The sizes are 1.19 times apart, so a texture has at most 1.41 times the px
 * that the screen shows. In a zoom in, larger steps save decodes. */
const roundUp = (size: number, stepsForDouble = 4) =>
  Math.round(
    SMALL_SIZE *
      2 **
        (Math.max(0, Math.ceil(Math.log2(size / SMALL_SIZE) * stepsForDouble)) /
          stepsForDouble),
  );

/** Gives the memory of a picture back at once. Else it stays until the garbage
 * collector runs, and a gesture leaves hundreds of MB that way. */
const freePixels = (pixels: ArrayBuffer) => {
  (pixels as ArrayBuffer & { transfer?: (size: number) => void }).transfer?.(0);
};

/**
 * One texture for each image, with about as many px as the screen shows of it.
 *
 * - A larger one is decoded in a worker, and comes to the graphics chip in strips.
 * - A smaller one is a copy of a mipmap, on the graphics chip itself.
 * - Above the limit, images that were out of view for the longest time shrink
 *   first. When the view alone needs more, all in it get a bit fewer px.
 */
export class ImageStore {
  private records = new Map<FileId, ImageRecord>();
  private uploads: Upload[] = [];
  private workers: DecodeWorkers;
  private bytes = 0;
  /** what the frames of GIFs leave of the limit */
  private maxBytes = IMAGE_TEXTURES_MAX_BYTES;
  private waitingBytes = 0;
  private middleBytes = 0;
  /** of the images in the view and those around it */
  private neededBytes = 0;
  /** below 1 when the view needs more than the limit */
  private share = 1;
  /** false during a zoom, when the size on screen changes with each step */
  private isExact = true;
  private photoTimer: number | null = null;
  /** see `LossGuard` */
  private calmTimer: number | null = null;
  /** tries dead files again */
  private fileTimer: { at: number; id: number } | null = null;
  private rereads: { record: ImageRecord; file: BinaryFileData }[] = [];
  private runningRereads = 0;
  private askedCopies = 0;
  /** `startDecodes` made a texture itself */
  private hasNew = false;
  /** an image that needs a decode did not get it in the last frame */
  private hasSkipped = false;
  /** the view is still, and wants its images as sharp as they can be */
  private isRefining = false;
  private now = 0;
  /** the records of the last list, the most urgent first */
  private wanted: ImageRecord[] = [];
  private scratch: HTMLCanvasElement;
  private readBuffer: WebGLFramebuffer | null = null;
  private drawBuffer: WebGLFramebuffer | null = null;
  private fadeEnd = 0;
  /** how long the upload of one takes, learned on the way */
  private thumbnailMs = 1;
  stats = {
    decodes: 0,
    middles: 0,
    prepared: 0,
    thumbnails: 0,
    fromMiddle: 0,
    shrunk: 0,
    dropped: 0,
    uploads: 0,
    uploadedMB: 0,
    uploadMs: 0,
    thumbnailMs: 0,
    /** new textures, smaller copies, and mipmaps */
    textureMs: 0,
    decodeStartMs: 0,
    longestUpload: 0,
  };

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly app: AppClassProperties,
    private readonly options: {
      /** work waits */
      onWork: () => void;
      onNoWorker: () => void;
      /** a texture is gone, which the last list can have */
      onFreed: (texture: WebGLTexture) => void;
      /** the middle copy of one more image is ready */
      onPrepared: () => void;
    },
  ) {
    const { ownerDocument, ownerWindow } = app;
    const cores = ownerWindow.navigator.hardwareConcurrency || 2;
    this.workers = new DecodeWorkers(
      ownerWindow,
      {
        workers: Math.max(
          1,
          Math.min(isIOS ? 2 : isAndroid ? 4 : 5, cores - 1),
        ),
        // the page and the graphics chip need some cores too, while they move
        moving: Math.max(1, cores >= 8 ? 3 : Math.ceil((cores - 1) / 2)),
        // Decoded originals: 4 bytes for each pixel. Safari always has all px of
        // a photo in memory, and ends a page that takes too much.
        pixels: (isIOS ? 16 : isAndroid ? 40 : 80) * 1e6,
        photos: isIOS ? 3 : Infinity,
      },
      {
        decoded: this.onDecoded,
        failed: (id) => {
          const record = this.records.get(id as FileId);
          if (record) {
            this.onFailed(record);
          }
          options.onWork();
        },
        probed: (infos) => {
          for (const [id, info] of infos) {
            const record = this.records.get(id as FileId);
            if (record && info) {
              record.info = info;
              record.natural = Math.max(info.width, info.height);
            }
          }
          options.onWork();
        },
        middle: this.onMiddle,
        prepared: (id, blob) => {
          if (blob) {
            this.stats.prepared++;
            this.onMiddle(id, blob);
          }
          if (this.hasSkipped) {
            // a decode had to wait for this worker, or for this file
            options.onWork();
          } else {
            options.onPrepared();
          }
        },
        thumbnails: this.onThumbnails,
        noWorker: options.onNoWorker,
      },
    );
    this.workers.warmUp();
    this.scratch = ownerDocument.createElement("canvas");
  }

  getBytes() {
    return this.bytes;
  }

  getWaitingBytes() {
    return this.waitingBytes;
  }

  getMiddleBytes() {
    return this.middleBytes;
  }

  /** Call it for all images of the board, when the board changed. Returns whether
   * the list has to be made again, because it could not ask for an image yet. */
  sync(fileIds: ReadonlySet<FileId>) {
    const { files, imageCache } = this.app;
    let isListOld = this.removeOthers(fileIds);
    const unknown: { id: string; blob: Blob }[] = [];
    for (const fileId of fileIds) {
      const file = files[fileId];
      const source = file
        ? file.blob ?? file.dataURL
        : imageCache.get(fileId)?.image;
      let record = this.records.get(fileId);
      // an image is there before its thumbnail, with no source at all
      if (record && record.source === source) {
        continue;
      }
      isListOld ||= !record || record.hasFailed;
      if (!record) {
        record = {
          fileId,
          source,
          info: null,
          natural: Infinity,
          middle: null,
          middleSize: MIDDLE_SIZE,
          hostCopy: "unknown",
          askAgainAt: 0,
          isPrepared: false,
          thumbnail: 0,
          hasFailed: false,
          isDead: false,
          deadDelay: 0,
          reread: null,
          wasReread: false,
          isRereading: false,
          isFromMiddle: false,
          needsStill: true,
          decoded: null,
          askedSize: 0,
          decodes: 0,
          current: null,
          previous: null,
          fadeStart: 0,
          need: 0,
          least: 0,
          isInView: false,
          isLeaving: false,
          priority: 0,
          hasRoom: false,
          lastUse: 0,
          isUploading: false,
          refusals: 0,
          retryAt: 0,
          refusedNeed: 0,
          refusedBytes: 0,
        };
        this.records.set(fileId, record);
      }
      record.source = source;
      record.thumbnail = 0;
      record.hasFailed = false;
      record.isDead = false;
      record.deadDelay = 0;
      record.reread = null;
      record.wasReread = false;
      record.info = null;
      record.natural = Infinity;
      record.isPrepared = false;
      this.dropMiddle(record);
      record.hostCopy = "unknown";
      record.askAgainAt = 0;
      if (
        file &&
        file.mimeType !== MIME_TYPES.svg &&
        file.mimeType !== MIME_TYPES.gif
      ) {
        unknown.push({ id: fileId, blob: getBinaryFileBlob(file) });
      }
    }
    if (unknown.length) {
      this.workers.readInfos(unknown);
    }
    return isListOld;
  }

  /** Forgets the images that are not on the board any more, with all their
   * memory. Returns whether there was one: the last list can have its texture. */
  private removeOthers(fileIds: ReadonlySet<FileId>) {
    let hasRemoved = false;
    for (const [fileId, record] of this.records) {
      if (fileIds.has(fileId)) {
        continue;
      }
      for (const upload of this.uploads.filter(
        (upload) => upload.record === record,
      )) {
        this.dropUpload(upload);
      }
      for (const texture of [record.current, record.previous]) {
        if (texture) {
          this.free(texture);
        }
      }
      this.dropMiddle(record);
      this.records.delete(fileId);
      hasRemoved = true;
    }
    if (hasRemoved) {
      this.wanted = this.wanted.filter(({ fileId }) => fileIds.has(fileId));
    }
    return hasRemoved;
  }

  /** A file, or its middle copy, could not be decoded. */
  private onFailed(record: ImageRecord) {
    if (record.decoded !== record.source) {
      // there is another file now
      return;
    }
    if (record.isFromMiddle && record.middle) {
      // the file can still be fine
      this.dropMiddle(record);
      record.hostCopy = "none";
      record.askAgainAt = Infinity;
      return;
    }
    const file = this.app.files[record.fileId];
    if (file && !record.wasReread && this.app.props.rereadFile) {
      record.wasReread = true;
      record.isRereading = true;
      this.rereads.push({ record, file });
      this.startRereads();
      return;
    }
    record.isDead = true;
    record.isPrepared = true;
    record.reread = null;
    // Until then, what is there shows as it is. Without anything, the icon does.
    record.hasFailed = !this.getLimit(record);
    record.deadDelay = Math.min(
      record.deadDelay * 2 || RETRY_FILE_DELAY,
      MAX_RETRY_FILE_DELAY,
    );
    this.scheduleRetry(record.deadDelay);
  }

  private dropMiddle(record: ImageRecord) {
    this.middleBytes -= record.middle?.size ?? 0;
    record.middle = null;
    record.middleSize = MIDDLE_SIZE;
  }

  private scheduleRetry(delay: number) {
    const at = performance.now() + delay;
    if (this.fileTimer && this.fileTimer.at <= at) {
      return;
    }
    const { ownerWindow } = this.app;
    ownerWindow.clearTimeout(this.fileTimer?.id);
    this.fileTimer = { at, id: ownerWindow.setTimeout(this.retryFiles, delay) };
  }

  /** Tries the files again that could not be read. Those that the view does not
   * need cost nothing. */
  retryFiles = () => {
    this.app.ownerWindow.clearTimeout(this.fileTimer?.id);
    this.fileTimer = null;
    let hasDead = false;
    for (const record of this.records.values()) {
      if (record.isDead) {
        record.isDead = false;
        record.wasReread = false;
        hasDead = true;
      }
    }
    if (hasDead) {
      this.options.onWork();
    }
  };

  /** A few at a time: the host can have to download them. One that takes long
   * makes room for the next. */
  private startRereads() {
    while (this.runningRereads < MAX_REREADS && this.rereads.length) {
      const { record, file } = this.rereads.shift()!;
      this.runningRereads++;
      let hasEnded = false;
      const end = () => {
        if (!hasEnded) {
          hasEnded = true;
          this.runningRereads--;
          this.startRereads();
        }
      };
      const { ownerWindow } = this.app;
      const timer = ownerWindow.setTimeout(end, SLOW_REREAD);
      this.reread(record, file).finally(() => {
        ownerWindow.clearTimeout(timer);
        end();
      });
    }
  }

  /** see `RereadFile` */
  private async reread(record: ImageRecord, file: BinaryFileData) {
    const { source } = record;
    const isCurrent = () =>
      this.records.get(record.fileId) === record && record.source === source;
    let blob: Blob | null = null;
    try {
      blob = (isCurrent() && (await this.app.props.rereadFile?.(file))) || null;
    } catch (error) {
      console.error(error);
    }
    record.isRereading = false;
    if (this.records.get(record.fileId) !== record) {
      return;
    }
    if (isCurrent()) {
      if (blob) {
        record.reread = getBinaryFileBlob({
          ...file,
          blob,
          dataURL: undefined,
        });
        record.isPrepared = false;
      } else {
        this.onFailed(record);
      }
    }
    this.options.onWork();
  }

  private getFileBlob({ fileId, reread }: ImageRecord) {
    return reread ?? getBinaryFileBlob(this.app.files[fileId]);
  }

  get(fileId: FileId) {
    return this.records.get(fileId);
  }

  /** Call it before a list is made. */
  startList(now: number, gifBytes: number) {
    const limit = IMAGE_TEXTURES_MAX_BYTES * lossGuard.share;
    this.maxBytes =
      limit - Math.min(Math.ceil(gifBytes / GIF_STEP) * GIF_STEP, limit / 2);
    this.now = now;
    this.wanted = [];
  }

  /** `size`: longest side of the whole image on screen, in device px, now or soon.
   * `shown`: the same now. A lower `priority` comes first. */
  want(
    record: ImageRecord,
    size: number,
    shown: number,
    isInView: boolean,
    priority: number,
    isLeaving = false,
  ) {
    if (record.lastUse !== this.now) {
      record.lastUse = this.now;
      record.need = size;
      record.least = Math.min(size, shown);
      if (isInView && !record.isInView) {
        record.refusals = 0;
      }
      record.isInView = isInView;
      record.isLeaving = isLeaving;
      record.priority = priority;
      this.wanted.push(record);
      return;
    }
    // two elements with the same file
    record.need = Math.max(record.need, size);
    record.least = Math.min(record.least, size, shown);
    record.isInView ||= isInView;
    record.isLeaving &&= isLeaving;
    record.priority = Math.min(record.priority, priority);
  }

  /** Call it when the list has all images. */
  endList(isExact: boolean) {
    this.isExact = isExact;
    this.isRefining = false;
    this.wanted.sort((a, b) => a.priority - b.priority);
    let isTight = false;
    const getNeeded = (record: ImageRecord) => {
      const { width, height } = record.info ?? { width: 4, height: 3 };
      const size = Math.min(
        // when they do not all fit, those that `getPerfect` gives
        isTight
          ? record.need * this.share
          : roundUp((record.need * this.share) / STRETCH),
        this.getLimit(record),
        this.getMaxSize(record),
      );
      const scale = size / Math.max(width, height);
      return getBytes(width * scale, height * scale);
    };
    this.share = 1;
    const getSum = () =>
      this.wanted.reduce(
        (sum, record) => sum + (record.isInView ? getNeeded(record) : 0),
        0,
      );
    const room = this.maxBytes * 0.8;
    if (getSum() > room) {
      isTight = true;
      this.share = Math.min(1, Math.sqrt(room / getSum()));
    }
    // Those around the view leave some room. Else each new texture throws out
    // another one, which is made again a moment later.
    const roomAround = this.maxBytes * 0.5;
    let sum = 0;
    for (const record of this.wanted) {
      sum += getNeeded(record);
      record.hasRoom = record.isInView || sum < roomAround;
    }
    this.neededBytes = Math.min(sum, room);
  }

  /** Longest side of the best picture that can be made now. For a file that
   * cannot be read, that is what the page has besides it. */
  private getLimit(record: ImageRecord) {
    return record.isDead
      ? Math.max(
          record.current?.size ?? 0,
          this.getThumbnailBlob(record) ? record.thumbnail : 0,
          this.getThumbnailSize(record),
          record.middle ? record.middleSize : 0,
        )
      : record.natural;
  }

  /** The new texture of an image and the one before it must fit together, or it
   * would be decoded again and again. Does not depend on the present one, so that
   * two sizes cannot take turns. */
  private getMaxSize({ info }: ImageRecord) {
    const { width, height } = info ?? { width: 4, height: 3 };
    const pixels = (this.maxBytes * MAX_SHARE_OF_ONE * 3) / 16;
    const ratio = Math.max(width, height) / Math.min(width, height);
    return Math.min(MAX_SIZE, Math.floor(Math.sqrt(pixels * ratio)));
  }

  /** the icon shows, until the file is tried again */
  private isLost(record: ImageRecord) {
    return record.hasFailed && record.isDead;
  }

  /** px that the texture should have at least */
  private getMinimum(record: ImageRecord) {
    const stretch = this.isExact ? STRETCH : ZOOM_STRETCH;
    return Math.min(
      (record.need * this.share) / stretch,
      this.getLimit(record),
      this.getMaxSize(record),
    );
  }

  isSharp(record: ImageRecord) {
    return (
      this.isLost(record) ||
      (!!record.current &&
        record.current.size >= Math.floor(this.getMinimum(record)))
    );
  }

  /** At least as many px as the screen shows. Without it, the picture is up to
   * a tenth larger than its texture. */
  private isPerfect(record: ImageRecord) {
    return (
      this.isSharp(record) &&
      (this.isLost(record) || record.current!.size >= this.getPerfect(record))
    );
  }

  private getPerfect(record: ImageRecord) {
    return Math.floor(
      Math.min(
        record.need * this.share,
        this.getLimit(record),
        this.getMaxSize(record),
      ),
    );
  }

  /** Call it when all is sharp and the view is still. Returns whether some
   * images in the view can be a bit sharper. */
  refine() {
    if (
      this.isRefining ||
      !this.isExact ||
      // a sharper one would take px from the others in the view
      this.bytes > this.maxBytes * 0.85
    ) {
      return false;
    }
    this.isRefining = this.wanted.some(
      (record) => record.isInView && !this.isPerfect(record),
    );
    return this.isRefining;
  }

  isFading(time: number) {
    return time < this.fadeEnd;
  }

  hasWork() {
    return this.uploads.length > 0;
  }

  /** the same, but only for what a person can see now */
  hasVisibleWork() {
    return this.uploads.some(
      ({ record }) => record.isInView && record.lastUse === this.now,
    );
  }

  /** Uploads what fits into the frame, and gives the workers new files. Returns
   * whether an image has another texture now. */
  work(budget: FrameBudget, time: number, isMoving: boolean): boolean {
    let isNew = false;
    // those that got hidden since the last list
    this.wanted = this.wanted.filter((record) => !this.isHidden(record));
    if (this.fadeEnd && time >= this.fadeEnd) {
      this.fadeEnd = 0;
      for (const record of this.records.values()) {
        if (record.previous) {
          this.free(record.previous);
          record.previous = null;
        }
        record.fadeStart = 0;
      }
      isNew = true;
    }

    // small ones that an element shows even smaller now, e.g. after a zoom out
    for (const record of this.wanted) {
      const { current } = record;
      if (
        !current ||
        current.hasMipmaps ||
        !this.needsMipmaps(current.size, record)
      ) {
        continue;
      }
      if (!budget.has(ADD_MIPMAPS_MS)) {
        this.options.onWork();
        break;
      }
      this.addMipmaps(record);
      isNew = true;
    }

    // The `<img>` of a thumbnail is there at once, so no place is empty for long.
    // It takes time of the page: the workers get those that do not fit.
    for (const record of this.wanted) {
      if (record.current || record.hasFailed || record.isUploading) {
        continue;
      }
      const isForWorker = !!this.getThumbnailBlob(record);
      if (
        isForWorker &&
        (isMoving ||
          !record.isInView ||
          this.workers.isBusy(record.fileId) ||
          !this.getThumbnail(record))
      ) {
        continue;
      }
      if (!budget.getMegabytes() || !budget.has(this.thumbnailMs)) {
        const isLate =
          isMoving ||
          !record.isInView ||
          (isForWorker && this.thumbnailMs > SLOW_THUMBNAIL) ||
          budget.getTime() > FIRST_PICTURES;
        if (isLate) {
          this.options.onWork();
          break;
        }
      }
      if (this.uploadThumbnail(record, time)) {
        budget.use(record.current!.bytes / 1e6);
        isNew = true;
      }
    }

    {
      const { gl } = this;
      this.uploads.sort((a, b) => a.record.priority - b.record.priority);
      while (this.uploads.length) {
        const upload = this.uploads[0];
        const { record, image } = upload;
        const isStale =
          this.isHidden(record) ||
          (!!record.current &&
            (record.lastUse !== this.now ||
              record.current.size >= Math.max(image.width, image.height)));
        if (isStale) {
          this.dropUpload(upload);
          continue;
        }
        const { width, height, pixels } = image;
        const rowMB = (width * 4) / 1e6;
        const left = (height - upload.row) * rowMB;
        const least = Math.min(left, MIN_UPLOAD);
        const isFirst =
          !record.current &&
          record.isInView &&
          !isMoving &&
          budget.getTime() < FIRST_PICTURES;
        if (
          (!budget.getMegabytes() || !budget.has(least * budget.msPerMB)) &&
          !isFirst
        ) {
          break;
        }
        if (!upload.target) {
          upload.target = this.create(width, height, record);
          if (!upload.target) {
            record.refusals++;
            record.refusedNeed = record.need;
            record.refusedBytes = getBytes(width, height);
            record.retryAt = time + RETRY_DELAY;
            // nothing else may happen until then
            this.app.ownerWindow.setTimeout(this.options.onWork, RETRY_DELAY);
            this.dropUpload(upload);
            continue;
          }
        }
        // as many rows as the frame has time for
        const megabytes = Math.min(
          left,
          Math.max(
            least,
            Math.min(budget.getMegabytes(), budget.getRest() / budget.msPerMB),
          ),
        );
        const rows = Math.min(
          height - upload.row,
          Math.max(1, Math.ceil(megabytes / rowMB)),
        );
        const start = performance.now();
        gl.bindTexture(gl.TEXTURE_2D, upload.target.texture);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.texSubImage2D(
          gl.TEXTURE_2D,
          0,
          0,
          upload.row,
          width,
          rows,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          new Uint8Array(pixels, upload.row * width * 4, rows * width * 4),
        );
        const ms = performance.now() - start;
        const uploaded = rows * rowMB;
        budget.addUpload(uploaded, ms);
        this.stats.uploads++;
        this.stats.uploadedMB += uploaded;
        this.stats.uploadMs += ms;
        this.stats.longestUpload = Math.max(this.stats.longestUpload, ms);
        this.waitingBytes -= rows * width * 4;
        upload.row += rows;
        if (upload.row === height) {
          this.uploads.shift();
          freePixels(pixels);
          record.isUploading = false;
          this.show(record, upload.target, time);
          // else nothing on the screen changes
          isNew ||= record.lastUse === this.now;
        }
      }
    }

    const start = performance.now();
    this.hasSkipped = false;
    this.hasNew = false;
    this.startThumbnails(time, isMoving);
    this.startDecodes(time, isMoving);
    this.stats.decodeStartMs += performance.now() - start;
    return isNew || this.hasNew;
  }

  /** the file of the thumbnail, for a worker */
  private getThumbnailBlob({ fileId, thumbnail }: ImageRecord) {
    const entry = this.app.imageCache.get(fileId);
    return thumbnail >= 0 &&
      entry?.thumbnailBlob &&
      entry.mimeType !== MIME_TYPES.svg
      ? entry.thumbnailBlob
      : null;
  }

  /** Whether the thumbnail has all px that the image needs now, or can have
   * them. An original takes a hundred times as long. */
  private isThumbnailEnough(record: ImageRecord) {
    return (
      !!this.getThumbnailBlob(record) &&
      (!record.thumbnail ||
        record.thumbnail >=
          (this.isRefining && record.isInView
            ? this.getPerfect(record)
            : this.getMinimum(record)))
    );
  }

  /** It has enough px, or at least many more than what shows now: a soft picture
   * at once, and the sharp one when the photo is decoded. */
  private isThumbnailUseful(record: ImageRecord) {
    return (
      this.isThumbnailEnough(record) ||
      (!!this.getThumbnailBlob(record) &&
        !!record.current &&
        record.thumbnail >= record.current.size * 1.7)
    );
  }

  private isReady(record: ImageRecord) {
    return this.isRefining && record.isInView
      ? this.isPerfect(record)
      : this.isSharp(record);
  }

  /** px of the texture that is made for an image now */
  private getTarget(record: ImageRecord) {
    if (!record.current && record.refusals) {
      // a soft picture is better than none
      return SMALL_SIZE;
    }
    return Math.max(
      1,
      this.isExact && record.need
        ? // the px of the texture are those of the screen
          Math.ceil(this.getPerfect(record))
        : Math.min(
            // so large that the next steps of the zoom need no other one
            // (a large one takes too much memory for that)
            roundUp(record.need * this.share, record.need > 1024 ? 4 : 1),
            this.getLimit(record),
            this.getMaxSize(record),
          ),
    );
  }

  private startThumbnails(time: number, isMoving: boolean) {
    let files: { id: string; blob: Blob; size: number }[] = [];
    // More px than now, as far as the memory goes, so that a zoom needs no other
    // one. A px has 4 bytes, and few pictures are square.
    const roomy = Math.sqrt((this.maxBytes * 0.5) / this.wanted.length / 4);
    const isFew = this.wanted.filter(({ isInView }) => isInView).length < 40;
    let hasVisible = false;
    const start = () => {
      if (files.length) {
        this.stats.thumbnails += files.length;
        this.workers.startThumbnails(files, !isChrome);
        files = [];
        hasVisible = false;
      }
    };
    for (const record of this.wanted) {
      if (
        record.hasFailed ||
        record.isUploading ||
        record.retryAt > time ||
        this.hasGivenUp(record) ||
        (record.current &&
          (!record.hasRoom ||
            this.isReady(record) ||
            !this.isThumbnailUseful(record)))
      ) {
        continue;
      }
      const blob = this.getThumbnailBlob(record);
      if (!blob || this.workers.isBusy(record.fileId)) {
        continue;
      }
      if (
        !this.workers.canStartThumbnails(isMoving) ||
        this.waitingBytes > MAX_WAITING_BYTES
      ) {
        this.hasSkipped = true;
        break;
      }
      files.push({
        id: record.fileId,
        blob,
        size: record.hasRoom
          ? Math.max(roomy, this.getTarget(record))
          : SMALL_SIZE,
      });
      hasVisible ||= record.isInView;
      // those that a person waits for come in more, smaller parts
      if (
        files.length === (hasVisible && isFew ? SMALL_BATCH : THUMBNAIL_BATCH)
      ) {
        start();
      }
    }
    start();
  }

  private onThumbnails = (images: DecodedThumbnail[]) => {
    for (const image of images) {
      const record = this.records.get(image.id as FileId);
      if (!record) {
        continue;
      }
      if (!image.natural) {
        record.thumbnail = -1;
        continue;
      }
      record.thumbnail = Math.max(image.natural.width, image.natural.height);
      this.addUpload(record, image);
    }
    this.options.onWork();
  };

  /** a spoiler: no picture of it is needed until it shows again */
  private isHidden({ fileId }: ImageRecord) {
    return this.app.spoilers.isFileHidden(fileId);
  }

  private addUpload(record: ImageRecord, image: DecodedImage) {
    if (this.isHidden(record)) {
      freePixels(image.pixels);
      return;
    }
    record.isUploading = true;
    this.waitingBytes += image.width * image.height * 4;
    this.uploads.push({ record, image, row: 0, target: null });
  }

  private startDecodes(time: number, isMoving: boolean) {
    const calm = lossGuard.getCalm(performance.now());
    if (calm) {
      this.calmTimer ??= this.app.ownerWindow.setTimeout(() => {
        this.calmTimer = null;
        this.options.onWork();
      }, calm);
    }
    for (const record of this.wanted) {
      if (
        !this.workers.hasFreeWorker(isMoving) ||
        this.waitingBytes > MAX_WAITING_BYTES
      ) {
        this.hasSkipped = true;
        return;
      }
      const file = this.app.files[record.fileId];
      if (
        !file ||
        record.isRereading ||
        record.isUploading ||
        record.retryAt > time ||
        this.hasGivenUp(record) ||
        this.isReady(record) ||
        this.isThumbnailEnough(record) ||
        // its place in the queue is worth more to those that stay
        (record.isLeaving && !!record.current) ||
        // its frames have textures of their own
        (!!this.app.imageCache.get(record.fileId)?.gif && !record.needsStill) ||
        (!record.current && this.getThumbnailSize(record) >= record.need) ||
        !record.hasRoom
      ) {
        continue;
      }
      if (this.workers.isBusy(record.fileId)) {
        this.hasSkipped = true;
        continue;
      }
      if (calm && file.mimeType !== MIME_TYPES.svg) {
        // blurs and thumbnails show meanwhile, which an SVG does not have
        this.hasSkipped = true;
        continue;
      }
      let size = this.getTarget(record);
      if (
        file.mimeType === MIME_TYPES.svg ||
        file.mimeType === MIME_TYPES.gif
      ) {
        this.uploadImage(record, size, time);
        continue;
      }
      if (record.isDead && !(record.middle && size <= record.middleSize)) {
        if (this.getThumbnailSize(record) > (record.current?.size ?? 0)) {
          this.hasNew = this.uploadThumbnail(record, time) || this.hasNew;
        }
        continue;
      }
      if (
        record.middle &&
        size > record.middleSize &&
        record.isInView &&
        (record.current?.size ?? 0) < record.middleSize / 2
      ) {
        // the copy first, which is there in no time, and then the photo
        size = record.middleSize;
      }
      if (!record.middle && this.askForCopy(record, file)) {
        this.hasSkipped = true;
        continue;
      }
      const isFromMiddle = !!record.middle && size <= record.middleSize;
      const pixels = isFromMiddle
        ? record.middleSize * record.middleSize
        : record.info
        ? record.info.width * record.info.height
        : 12e6;
      const isPhoto = !isFromMiddle && pixels > PHOTO_PIXELS;
      if (isPhoto && !this.canStartPhoto(isMoving)) {
        // a copy, or a small file, can still come
        this.hasSkipped = true;
        continue;
      }
      if (!this.workers.canStart(pixels)) {
        this.hasSkipped = true;
        return;
      }
      this.stats.decodes++;
      record.decodes++;
      if (
        isIOS &&
        isPhoto &&
        size <= MIDDLE_SIZE &&
        !record.isPrepared &&
        this.middleBytes < MAX_MIDDLE_BYTES * 0.95
      ) {
        // The copy, and all sizes from it: the photo is in memory only once, and
        // not again for each step of a zoom.
        this.hasSkipped = true;
        this.startPrepare(record);
        continue;
      }
      record.isFromMiddle = isFromMiddle;
      record.decoded = record.source;
      record.askedSize = size;
      this.stats.fromMiddle += isFromMiddle ? 1 : 0;
      this.workers.start(
        {
          id: record.fileId,
          blob: isFromMiddle ? record.middle! : this.getFileBlob(record),
          info: isFromMiddle ? null : record.info,
          size,
          isStepwise: !isChrome,
          wantsMiddle:
            // The worker would keep the whole photo for it, while the next one
            // starts already. At rest, `prepare` makes them one by one.
            isIOS ||
            isFromMiddle ||
            record.middle ||
            this.middleBytes >= MAX_MIDDLE_BYTES
              ? "no"
              : record.decodes > 1
              ? "now"
              : "idle",
        },
        pixels,
      );
    }
  }

  /** Returns whether to wait for the medium copy of the host. It has it already: a
   * copy of our own needs the whole photo in memory once. */
  private askForCopy(record: ImageRecord, file: BinaryFileData) {
    const { mediumImages } = this.app.props;
    if (!mediumImages) {
      return false;
    }
    const { info, source } = record;
    if (info && Math.max(info.width, info.height) <= mediumImages.maxSide) {
      // the file is as small
      return false;
    }
    const isAgain = record.askAgainAt > 0;
    if (record.hostCopy === "none" && performance.now() < record.askAgainAt) {
      return false;
    }
    if (record.hostCopy === "asked" || this.askedCopies >= MAX_REREADS) {
      return !isAgain;
    }
    record.hostCopy = "asked";
    this.askedCopies++;
    const { ownerWindow } = this.app;
    let hasEnded = false;
    /** makes room for the next one, and stops to wait */
    const end = () => {
      if (!hasEnded) {
        hasEnded = true;
        this.askedCopies--;
        ownerWindow.clearTimeout(timer);
        if (record.source === source && record.hostCopy === "asked") {
          record.hostCopy = "none";
          // the host can make one meanwhile
          record.askAgainAt = performance.now() + NO_COPY_DELAY;
        }
      }
      if (this.records.size) {
        this.options.onWork();
      }
    };
    // the photo itself, when the host takes too long
    const timer = ownerWindow.setTimeout(end, SLOW_REREAD);
    Promise.resolve()
      .then(() => mediumImages.read(file))
      .then(
        (copy) => {
          // also a late one
          if (
            copy &&
            !record.middle &&
            record.source === source &&
            this.records.get(record.fileId) === record
          ) {
            record.hostCopy = "used";
            record.middle = copy;
            record.middleSize = mediumImages.maxSide;
            this.middleBytes += copy.size;
            this.freeHostCopies();
          }
        },
        (error) =>
          console.warn("Could not read the medium copy of an image", error),
      )
      .then(end);
    // the second time, the photo does not wait for it
    return !isAgain;
  }

  /** The host can give a new Blob in memory for each. It has them still, so those
   * far from the view go, and are asked for again. The few in and around the view
   * can pass the limit: they would be asked for again at once, without an end. */
  private freeHostCopies() {
    if (this.middleBytes <= MAX_MIDDLE_BYTES) {
      return;
    }
    const unused = [...this.records.values()]
      .filter(
        ({ hostCopy, middle, lastUse }) =>
          middle && hostCopy === "used" && lastUse !== this.now,
      )
      .sort((a, b) => a.lastUse - b.lastUse);
    for (const record of unused) {
      if (this.middleBytes <= MAX_MIDDLE_BYTES) {
        return;
      }
      this.dropMiddle(record);
      record.hostCopy = "unknown";
      record.askAgainAt = 0;
    }
  }

  private onMiddle = (id: string, blob: Blob) => {
    const record = this.records.get(id as FileId);
    if (
      record &&
      !record.middle &&
      this.middleBytes + blob.size < MAX_MIDDLE_BYTES
    ) {
      record.middle = blob;
      this.middleBytes += blob.size;
      this.stats.middles++;
    }
  };

  /** Makes the middle copy of one image that has none, those near the view
   * first, so that a later zoom or pan has small files to decode. Call it only
   * when nothing else is to do. */
  prepare(isLongRest: boolean) {
    // the last one could be too large to keep
    if (
      this.workers.running ||
      // what the view needs comes first
      this.hasSkipped ||
      lossGuard.getCalm(performance.now())
    ) {
      return;
    }
    const find = (records: Iterable<ImageRecord>) => {
      for (const record of records) {
        const { info, middle, isPrepared, hasFailed, isRereading, fileId } =
          record;
        if (
          info &&
          !middle &&
          !isPrepared &&
          !hasFailed &&
          !isRereading &&
          !this.isHidden(record) &&
          // the host has made one
          (!this.app.props.mediumImages || record.hostCopy === "none") &&
          Math.max(info.width, info.height) > MIN_FOR_MIDDLE &&
          this.app.files[fileId]
        ) {
          return record;
        }
      }
      return null;
    };
    const record =
      this.middleBytes < MAX_MIDDLE_BYTES * 0.95
        ? find(this.wanted) ?? find(this.records.values())
        : null;
    if (record) {
      this.startPrepare(record);
    } else if (isIOS && isLongRest) {
      this.workers.endIdle();
    }
  }

  private startPrepare(record: ImageRecord) {
    record.isPrepared = true;
    this.workers.prepare({
      id: record.fileId,
      blob: this.getFileBlob(record),
      info: record.info,
      isStepwise: !isChrome,
    });
  }

  /** An image found no room some times: it does not ask again until it comes
   * into the view, or needs another size, or there is more room. */
  private hasGivenUp({
    isInView,
    refusals,
    need,
    refusedNeed,
    refusedBytes,
  }: ImageRecord) {
    return (
      refusals > 2 &&
      (!isInView ||
        (Math.abs(need / refusedNeed - 1) < 0.1 &&
          this.bytes + refusedBytes > this.maxBytes))
    );
  }

  /** see `PHOTO_PAUSE` */
  private canStartPhoto(isMoving: boolean) {
    if (!isIOS) {
      return true;
    }
    if (this.workers.hasPhoto() || this.waitingBytes > 2 * MB) {
      // the end of it starts the next frame
      return false;
    }
    const pause = isMoving ? PHOTO_PAUSE_MOVING : PHOTO_PAUSE;
    const left = this.workers.lastPhoto + pause - performance.now();
    if (left <= 0) {
      return true;
    }
    this.photoTimer ??= this.app.ownerWindow.setTimeout(() => {
      this.photoTimer = null;
      this.options.onWork();
    }, left);
    return false;
  }

  private onDecoded = (image: DecodedImage) => {
    const record = this.records.get(image.id as FileId);
    if (!record) {
      return;
    }
    if (!record.isFromMiddle && record.decoded === record.source) {
      // when it gets lost again, the host is asked again
      record.wasReread = false;
      record.deadDelay = 0;
    }
    if (image.natural && !record.info) {
      // that of a middle copy is not larger than what is known
      if (!record.isFromMiddle) {
        record.natural = Math.max(image.natural.width, image.natural.height);
      }
    }
    const size = Math.max(image.width, image.height);
    // the worker gives at least the whole px of what is asked for
    if (size < Math.floor(record.askedSize)) {
      // it has no more: else it would be asked for them again and again
      if (record.isFromMiddle) {
        record.middleSize = size;
      } else {
        record.natural = size;
      }
    }
    this.addUpload(record, image);
    this.options.onWork();
  };

  private dropUpload(upload: Upload) {
    this.uploads.splice(this.uploads.indexOf(upload), 1);
    upload.record.isUploading = false;
    const { width, height } = upload.image;
    this.waitingBytes -= (height - upload.row) * width * 4;
    freePixels(upload.image.pixels);
    if (upload.target) {
      this.free(upload.target);
    }
  }

  /** the `<img>` that the editor has already, when it is small */
  private getThumbnail({ fileId }: ImageRecord) {
    const entry = this.app.imageCache.get(fileId);
    const image = entry?.image;
    if (
      !image ||
      image instanceof Promise ||
      entry.mimeType === MIME_TYPES.svg ||
      // an original, which would decode here
      Math.max(image.naturalWidth, image.naturalHeight) > 512
    ) {
      return null;
    }
    return image;
  }

  private getThumbnailSize(record: ImageRecord) {
    const image = this.getThumbnail(record);
    return image ? Math.max(image.naturalWidth, image.naturalHeight) : 0;
  }

  private uploadThumbnail(record: ImageRecord, time: number) {
    const image = this.getThumbnail(record);
    if (!image?.naturalWidth) {
      return false;
    }
    const target = this.create(image.naturalWidth, image.naturalHeight, record);
    if (!target) {
      return false;
    }
    const start = performance.now();
    this.upload(target.texture, image);
    const ms = performance.now() - start;
    this.stats.thumbnailMs += ms;
    this.thumbnailMs = this.thumbnailMs * 0.9 + ms * 0.1;
    this.show(record, target, time);
    return true;
  }

  /** An SVG, or the still image of a GIF that does not play: both from the
   * `<img>` of the editor. */
  private uploadImage(record: ImageRecord, size: number, time: number) {
    const entry = this.app.imageCache.get(record.fileId);
    const image = entry?.image;
    if (!image || image instanceof Promise) {
      return;
    }
    const natural = Math.max(image.naturalWidth, image.naturalHeight) || 1;
    const isSVG = entry.mimeType === MIME_TYPES.svg;
    if (!isSVG) {
      // it has no more px, and a thumbnail comes in another way
      if (entry.mimeType !== MIME_TYPES.gif || !image.naturalWidth) {
        return;
      }
      record.natural = natural;
    }
    if (size > 2048) {
      record.natural = Math.min(record.natural, 2048);
    }
    const largest = Math.min(size, 2048, isSVG ? Infinity : natural);
    if (record.current && record.current.size >= largest) {
      return;
    }
    const scale = largest / natural;
    const { scratch } = this;
    scratch.width = Math.max(1, Math.round(image.naturalWidth * scale));
    scratch.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const target = this.create(scratch.width, scratch.height, record);
    if (target) {
      scratch
        .getContext("2d", { willReadFrequently: true })!
        .drawImage(image, 0, 0, scratch.width, scratch.height);
      this.upload(target.texture, scratch);
      this.show(record, target, time);
      this.hasNew = true;
      this.options.onWork();
    }
    // up to 16 MB
    scratch.width = 0;
  }

  private show(record: ImageRecord, target: ImageTexture, time: number) {
    const { gl } = this;
    if (target.hasMipmaps) {
      gl.bindTexture(gl.TEXTURE_2D, target.texture);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    if (record.previous) {
      this.free(record.previous);
      record.previous = null;
    }
    const old = record.current;
    record.current = target;
    record.refusals = 0;
    record.hasFailed = false;
    const isVisible =
      record.isInView &&
      record.lastUse === this.now &&
      (!old || target.size > old.size * FADE_RATIO) &&
      // else both look sharp
      (!old || old.size * FADE_RATIO < record.need);
    if (isVisible) {
      record.previous = old;
      record.fadeStart = time;
      this.fadeEnd = Math.max(this.fadeEnd, time + FADE);
    } else {
      record.fadeStart = 0;
      if (old) {
        this.free(old);
      }
    }
  }

  /** null when there is no room */
  private create(width: number, height: number, owner: ImageRecord) {
    const bytes = getBytes(width, height);
    return this.bytes + bytes <= this.maxBytes ||
      this.trim(this.maxBytes - bytes, owner)
      ? this.allocate(
          width,
          height,
          this.needsMipmaps(Math.max(width, height), owner),
        )
      : null;
  }

  /** Whether an element of the last list shows a texture of this size so small
   * that it would flicker without mipmaps. All large ones have them: they are few,
   * and a zoom out needs them at once. */
  private needsMipmaps(size: number, { least, lastUse }: ImageRecord) {
    return (
      size > MAX_SIZE_WITHOUT_MIPMAPS ||
      (lastUse === this.now && least < size * MIPMAPS_BELOW)
    );
  }

  private allocate(
    width: number,
    height: number,
    hasMipmaps: boolean,
  ): ImageTexture {
    const start = performance.now();
    const { gl } = this;
    const bytes = getBytes(width, height, hasMipmaps);
    const size = Math.max(width, height);
    const texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(
      gl.TEXTURE_2D,
      hasMipmaps ? Math.floor(Math.log2(size)) + 1 : 1,
      gl.RGBA8,
      width,
      height,
    );
    for (const [name, value] of [
      [gl.TEXTURE_MIN_FILTER, hasMipmaps ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR],
      [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ]) {
      gl.texParameteri(gl.TEXTURE_2D, name, value);
    }
    this.bytes += bytes;
    this.stats.textureMs += performance.now() - start;
    return { texture, width, height, size, hasMipmaps, bytes };
  }

  private free({ texture, bytes }: ImageTexture) {
    this.gl.deleteTexture(texture);
    this.bytes -= bytes;
    this.options.onFreed(texture);
  }

  private upload(texture: WebGLTexture, source: TexImageSource) {
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }

  /** Makes the texture smaller, but not below `atLeast` px: copies a mipmap on
   * the graphics chip, with no decode. */
  private shrink(record: ImageRecord, atLeast: number) {
    let level = 0;
    while (record.current!.size / 2 ** (level + 1) >= atLeast) {
      level++;
    }
    if (!level) {
      return;
    }
    if (!record.current!.hasMipmaps) {
      this.addMipmaps(record);
    }
    this.replaceWithLevel(record, level, false);
    this.stats.shrunk++;
  }

  /** Makes a new texture: one without mipmaps has no room for them. */
  private addMipmaps(record: ImageRecord) {
    this.replaceWithLevel(record, 0, true);
  }

  /** Puts a copy of one mipmap, or of the whole texture, in its place. */
  private replaceWithLevel(
    record: ImageRecord,
    level: number,
    wantsMipmaps: boolean,
  ) {
    const old = record.current!;
    const { gl } = this;
    const width = Math.max(1, old.width >> level);
    const height = Math.max(1, old.height >> level);
    // above the limit for a moment, by less than it gives back
    const target = this.allocate(
      width,
      height,
      wantsMipmaps || this.needsMipmaps(Math.max(width, height), record),
    );
    const start = performance.now();
    this.readBuffer ??= gl.createFramebuffer();
    this.drawBuffer ??= gl.createFramebuffer();
    for (const [buffer, framebuffer, texture, mipmap] of [
      [gl.READ_FRAMEBUFFER, this.readBuffer, old.texture, level],
      [gl.DRAW_FRAMEBUFFER, this.drawBuffer, target.texture, 0],
    ] as const) {
      gl.bindFramebuffer(buffer, framebuffer);
      gl.framebufferTexture2D(
        buffer,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        texture,
        mipmap,
      );
    }
    gl.blitFramebuffer(
      0,
      0,
      width,
      height,
      0,
      0,
      width,
      height,
      gl.COLOR_BUFFER_BIT,
      gl.NEAREST,
    );
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (target.hasMipmaps) {
      gl.bindTexture(gl.TEXTURE_2D, target.texture);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    this.free(old);
    record.current = target;
    this.stats.textureMs += performance.now() - start;
  }

  /** Gives memory back until at most that many bytes are left. */
  private trim(limit: number, except?: ImageRecord) {
    const records = Array.from(this.records.values()).filter(
      (record) => record.current && record !== except && !record.previous,
    );
    const unused = records
      .filter(({ lastUse }) => lastUse !== this.now)
      .sort((a, b) => a.lastUse - b.lastUse);
    const used = records.filter(({ lastUse }) => lastUse === this.now);
    const steps: [ImageRecord[], (record: ImageRecord) => void][] = [
      // more px than the view needs
      [used, (record) => this.shrink(record, this.getMinimum(record))],
      [unused, (record) => this.shrink(record, SMALL_SIZE)],
      [
        used.filter(({ hasRoom }) => !hasRoom).reverse(),
        (record) => this.shrink(record, Math.min(256, this.getMinimum(record))),
      ],
    ];
    if (except?.isInView) {
      // what is only near the view gives way to what is in it
      steps.push([
        used
          .filter(({ isInView }) => !isInView)
          .sort((a, b) => b.priority - a.priority),
        (record) => this.shrink(record, SMALL_SIZE),
      ]);
    }
    // The small pictures of all others are worth more than one that is sharper:
    // without them, a zoom out shows an empty board. Only when it has no picture
    // at all, or found no room some times.
    if (!except?.current || except.refusals > 2) {
      steps.push([
        unused,
        (record) => {
          this.free(record.current!);
          record.current = null;
          this.stats.dropped++;
        },
      ]);
    }
    for (const [candidates, giveBack] of steps) {
      for (const record of candidates) {
        if (this.bytes <= limit) {
          return true;
        }
        giveBack(record);
      }
    }
    return this.bytes <= limit;
  }

  /** Work for a moment when nothing else happens. Draws nothing, but a texture
   * can be another one after it. Returns `more` when some is left. `mayTrim`:
   * the view has not moved for some time, so larger textures can go. */
  rest(
    budget: FrameBudget,
    time: number,
    mayTrim: boolean,
  ): { isNew: boolean; more: boolean } {
    let isNew = false;
    // a small picture of each image, so that a pan has no empty places
    const files: { id: string; blob: Blob; size: number }[] = [];
    if (this.bytes < this.maxBytes * 0.4 && this.workers.hasFreeWorker(true)) {
      for (const record of this.records.values()) {
        const blob =
          !record.current &&
          !record.hasFailed &&
          !record.isUploading &&
          !this.isHidden(record)
            ? this.getThumbnailBlob(record)
            : null;
        if (blob && !this.workers.isBusy(record.fileId)) {
          files.push({ id: record.fileId, blob, size: SMALL_SIZE });
          if (files.length === THUMBNAIL_BATCH * 4) {
            break;
          }
        }
      }
      if (files.length) {
        this.stats.thumbnails += files.length;
        this.workers.startThumbnails(files, !isChrome);
      }
    }
    if (mayTrim) {
      this.shrinkUnused(this.neededBytes * (1 + KEEP) + 16 * MB);
    }
    for (const record of this.records.values()) {
      const isUsed = record.lastUse === this.now;
      if (!record.current) {
        if (
          !record.hasFailed &&
          !this.isHidden(record) &&
          !this.getThumbnailBlob(record) &&
          this.bytes < this.maxBytes * 0.4 &&
          this.uploadThumbnail(record, time)
        ) {
          budget.use(record.current!.bytes / 1e6);
          this.shrink(record, SMALL_SIZE);
          isNew ||= isUsed;
        }
      } else if (
        mayTrim &&
        isUsed &&
        !record.previous &&
        record.current.size >= this.getPerfect(record) * 2
      ) {
        const { current } = record;
        // not below what `refine` wants, or the two take turns for ever
        this.shrink(record, this.getPerfect(record));
        isNew ||= current !== record.current;
      }
      if (!budget.getMegabytes() || !budget.has(0.5)) {
        return { isNew, more: true };
      }
    }
    return { isNew, more: false };
  }

  /** The pictures of the last draw stay, so that nothing blinks on the way
   * back. */
  goToBackground() {
    for (const upload of this.uploads.filter(
      ({ record }) => record.lastUse !== this.now,
    )) {
      this.dropUpload(upload);
    }
    this.shrinkUnused(0);
    this.workers.endIdle();
  }

  private shrinkUnused(limit: number) {
    const unused = Array.from(this.records.values())
      .filter(
        ({ current, previous, lastUse }) =>
          current && !previous && lastUse !== this.now,
      )
      .sort((a, b) => a.lastUse - b.lastUse);
    for (const record of unused) {
      if (this.bytes <= limit) {
        return;
      }
      this.shrink(record, SMALL_SIZE);
    }
  }

  /** Forgets all textures, but not the middle copies: the context is lost. */
  lose() {
    for (const upload of [...this.uploads]) {
      upload.target = null;
      this.dropUpload(upload);
    }
    for (const record of this.records.values()) {
      record.current = null;
      record.previous = null;
      record.fadeStart = 0;
    }
    this.bytes = 0;
    this.fadeEnd = 0;
    this.readBuffer = null;
    this.drawBuffer = null;
  }

  destroy() {
    this.workers.destroy();
    const { ownerWindow } = this.app;
    ownerWindow.clearTimeout(this.fileTimer?.id);
    ownerWindow.clearTimeout(this.photoTimer ?? undefined);
    ownerWindow.clearTimeout(this.calmTimer ?? undefined);
    this.rereads = [];
    for (const record of this.records.values()) {
      for (const texture of [record.current, record.previous]) {
        if (texture) {
          this.gl.deleteTexture(texture.texture);
        }
      }
    }
    this.lose();
    this.records.clear();
    this.scratch.width = 0;
  }
}
