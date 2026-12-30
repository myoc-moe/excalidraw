import { isAndroid, isChrome, isIOS, MIME_TYPES } from "@excalidraw/common";
import { getBinaryFileBlob } from "@excalidraw/element";

import type { FileId } from "@excalidraw/element/types";

import { DecodeWorkers, MIDDLE_SIZE } from "./decodeWorker";

import type { AppClassProperties } from "../../types";
import type { DecodedImage, ImageInfo } from "./decodeWorker";
import type { FrameBudget } from "./frameBudget";

const isSmallDevice = isIOS || isAndroid;
const MB = 1024 * 1024;

/** The hard limit for the textures of all images. */
export const IMAGE_TEXTURES_MAX_BYTES = (isSmallDevice ? 112 : 256) * MB;
/** decoded pictures that wait for their upload */
const MAX_WAITING_BYTES = (isSmallDevice ? 24 : 64) * MB;
/** The middle copies are files, which a browser can keep on the disk. */
const MAX_MIDDLE_BYTES = (isSmallDevice ? 48 : 192) * MB;
/** An original with fewer px (longest side) decodes fast enough without one. */
const MIN_FOR_MIDDLE = MIDDLE_SIZE * 1.5;
/** The smallest upload in MB, unless less is left. */
const MIN_UPLOAD = 0.25;
const MAX_SIZE = 4096;
/** the size of the texture of an image that was out of view for long. It shows
 * until a better one is there, so that no place is empty. */
const SMALL_SIZE = 48;
/** What a still view keeps besides its own images: this many times their size, so
 * that a short way back needs no decode. */
const KEEP = 1;
/** Up to this many times larger than its texture, an image looks sharp. */
const STRETCH = 1.09;
/** the same during a zoom, when nobody can see so much detail */
const ZOOM_STRETCH = 1.25;
/** ms that a frame of a still view may take for images that have no picture yet:
 * on an open board, one long frame is better than some frames with icons */
const FIRST_PICTURES = 30;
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
  /** a middle copy was made before it was needed, or could not be made */
  isPrepared: boolean;
  hasFailed: boolean;
  decodes: number;
  current: ImageTexture | null;
  /** shows below the current one until the fade ends */
  previous: ImageTexture | null;
  /** `performance.now()`, 0 for no fade */
  fadeStart: number;
  /** longest side that the last list needs, in px */
  need: number;
  isInView: boolean;
  priority: number;
  /** whether the limit has room for it, after all that are more urgent */
  hasRoom: boolean;
  /** number of the last list that has the image */
  lastUse: number;
  isUploading: boolean;
  /** no room was left: not again before this time */
  retryAt: number;
};

type Upload = {
  record: ImageRecord;
  image: DecodedImage;
  /** the first row that is not uploaded yet */
  row: number;
  target: ImageTexture | null;
};

const getBytes = (width: number, height: number) =>
  // with its mipmaps
  Math.ceil((width * height * 4 * 4) / 3);

/** The sizes are 1.19 times apart, so a texture has at most 1.41 times the px
 * that the screen shows. In a zoom in, larger steps save decodes. */
const roundUp = (size: number, stepsForDouble = 4) =>
  Math.round(
    SMALL_SIZE *
      2 **
        (Math.max(0, Math.ceil(Math.log2(size / SMALL_SIZE) * stepsForDouble)) /
          stepsForDouble),
  );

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
  private waitingBytes = 0;
  private middleBytes = 0;
  /** of the images in the view and those around it */
  private neededBytes = 0;
  /** below 1 when the view needs more than the limit */
  private share = 1;
  /** false during a zoom, when the size on screen changes with each step */
  private isExact = true;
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
      /** the middle copy of one more image is ready */
      onPrepared: () => void;
    },
  ) {
    const { ownerDocument, ownerWindow } = app;
    const cores = ownerWindow.navigator.hardwareConcurrency || 2;
    this.workers = new DecodeWorkers(
      ownerWindow,
      {
        workers: Math.max(1, Math.min(isSmallDevice ? 3 : 5, cores - 1)),
        // Decoded originals: 4 bytes for each pixel. Safari always has all px of
        // a photo in memory, and ends a page that takes too much.
        pixels: (isIOS ? 16 : isAndroid ? 26 : 80) * 1e6,
      },
      {
        decoded: this.onDecoded,
        failed: (id) => {
          const record = this.records.get(id as FileId);
          if (record) {
            record.hasFailed = true;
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
  sync(fileIds: Iterable<FileId>) {
    const { files, imageCache } = this.app;
    let isListOld = false;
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
          isPrepared: false,
          hasFailed: false,
          decodes: 0,
          current: null,
          previous: null,
          fadeStart: 0,
          need: 0,
          isInView: false,
          priority: 0,
          hasRoom: false,
          lastUse: 0,
          isUploading: false,
          retryAt: 0,
        };
        this.records.set(fileId, record);
      }
      record.source = source;
      record.hasFailed = false;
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

  get(fileId: FileId) {
    return this.records.get(fileId);
  }

  /** Call it before a list is made. */
  startList(now: number) {
    this.now = now;
    this.wanted = [];
  }

  /** `size`: longest side of the whole image on screen, in device px. A lower
   * `priority` comes first. */
  want(record: ImageRecord, size: number, isInView: boolean, priority: number) {
    if (record.lastUse !== this.now) {
      record.lastUse = this.now;
      record.need = size;
      record.isInView = isInView;
      record.priority = priority;
      this.wanted.push(record);
      return;
    }
    // two elements with the same file
    record.need = Math.max(record.need, size);
    record.isInView ||= isInView;
    record.priority = Math.min(record.priority, priority);
  }

  /** Call it when the list has all images. */
  endList(isExact: boolean) {
    this.isExact = isExact;
    this.isRefining = false;
    this.wanted.sort((a, b) => a.priority - b.priority);
    const getNeeded = (record: ImageRecord) => {
      const { width, height } = record.info ?? { width: 4, height: 3 };
      const size = Math.min(
        roundUp((record.need * this.share) / STRETCH),
        record.natural,
        MAX_SIZE,
      );
      const scale = size / Math.max(width, height);
      return getBytes(width * scale, height * scale);
    };
    this.share = 1;
    let bytes = 0;
    for (const record of this.wanted) {
      bytes += record.isInView ? getNeeded(record) : 0;
    }
    const room = IMAGE_TEXTURES_MAX_BYTES * 0.8;
    this.share = bytes > room ? Math.sqrt(room / bytes) : 1;
    let sum = 0;
    for (const record of this.wanted) {
      sum += getNeeded(record);
      record.hasRoom = record.isInView || sum < room;
    }
    this.neededBytes = Math.min(sum, room);
  }

  /** px that the texture should have at least */
  private getMinimum({ need, natural }: ImageRecord) {
    const stretch = this.isExact ? STRETCH : ZOOM_STRETCH;
    return Math.min((need * this.share) / stretch, natural, MAX_SIZE);
  }

  isSharp(record: ImageRecord) {
    return (
      record.hasFailed ||
      (!!record.current &&
        record.current.size >= Math.floor(this.getMinimum(record)))
    );
  }

  /** At least as many px as the screen shows. Without it, the picture is up to
   * a tenth larger than its texture. */
  private isPerfect(record: ImageRecord) {
    return (
      this.isSharp(record) &&
      (record.hasFailed ||
        record.current!.size >= Math.min(MAX_SIZE, this.getPerfect(record)))
    );
  }

  private getPerfect({ need, natural }: ImageRecord) {
    return Math.floor(Math.min(need * this.share, natural, MAX_SIZE));
  }

  /** Call it when all is sharp and the view is still. Returns whether some
   * images in the view can be a bit sharper. */
  refine() {
    if (this.isRefining || !this.isExact) {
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

  /** Uploads what fits into the frame, and gives the workers new files. Returns
   * whether an image has another texture now. */
  work(budget: FrameBudget, time: number, isMoving: boolean): boolean {
    let isNew = false;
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

    // a thumbnail is there at once, so no place is empty for long
    for (const record of this.wanted) {
      if (
        record.hasFailed ||
        (record.current && !this.isThumbnailBetter(record))
      ) {
        continue;
      }
      if (
        (!budget.getMegabytes() || !budget.has(this.thumbnailMs)) &&
        (isMoving || !record.isInView || budget.getTime() > FIRST_PICTURES)
      ) {
        this.options.onWork();
        break;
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
          !!record.current &&
          (record.lastUse !== this.now ||
            record.current.size >= Math.max(image.width, image.height));
        if (isStale) {
          this.dropUpload(upload);
          continue;
        }
        const { width, height, pixels } = image;
        const rowMB = (width * 4) / 1e6;
        const left = (height - upload.row) * rowMB;
        const least = Math.min(left, MIN_UPLOAD);
        if (!budget.getMegabytes() || !budget.has(least * budget.msPerMB)) {
          break;
        }
        if (!upload.target) {
          upload.target = this.create(width, height, record);
          if (!upload.target) {
            record.retryAt = time + 1500;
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
          record.isUploading = false;
          this.show(record, upload.target, time);
          isNew = true;
        }
      }
    }

    const start = performance.now();
    this.startDecodes(time, isMoving);
    this.stats.decodeStartMs += performance.now() - start;
    return isNew;
  }

  private startDecodes(time: number, isMoving: boolean) {
    this.hasSkipped = false;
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
        record.isUploading ||
        record.retryAt > time ||
        (this.isRefining && record.isInView
          ? this.isPerfect(record)
          : this.isSharp(record)) ||
        file.mimeType === MIME_TYPES.gif ||
        ((!record.current || this.isThumbnailBetter(record)) &&
          this.getThumbnailSize(record) >= record.need) ||
        !record.hasRoom
      ) {
        continue;
      }
      if (this.workers.isBusy(record.fileId)) {
        this.hasSkipped = true;
        continue;
      }
      const size = Math.max(
        1,
        this.isExact && record.need
          ? // the px of the texture are those of the screen
            Math.ceil(this.getPerfect(record))
          : Math.min(
              // so large that the next steps of the zoom need no other one
              roundUp(record.need * this.share, 1),
              record.natural,
              MAX_SIZE,
            ),
      );
      if (file.mimeType === MIME_TYPES.svg) {
        this.uploadSVG(record, size, time);
        continue;
      }
      const isFromMiddle = !!record.middle && size <= MIDDLE_SIZE;
      const pixels = isFromMiddle
        ? MIDDLE_SIZE * MIDDLE_SIZE
        : record.info
        ? record.info.width * record.info.height
        : 12e6;
      if (!this.workers.canStart(pixels)) {
        this.hasSkipped = true;
        return;
      }
      this.stats.decodes++;
      record.decodes++;
      this.stats.fromMiddle += isFromMiddle ? 1 : 0;
      this.workers.start(
        {
          id: record.fileId,
          blob: isFromMiddle ? record.middle! : getBinaryFileBlob(file),
          info: isFromMiddle ? null : record.info,
          size,
          isStepwise: !isChrome,
          wantsMiddle:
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
  prepare() {
    // the last one could be too large to keep
    if (this.workers.running || this.middleBytes > MAX_MIDDLE_BYTES * 0.95) {
      return;
    }
    const find = (records: Iterable<ImageRecord>) => {
      for (const record of records) {
        const { info, middle, isPrepared, hasFailed, fileId } = record;
        if (
          info &&
          !middle &&
          !isPrepared &&
          !hasFailed &&
          Math.max(info.width, info.height) > MIN_FOR_MIDDLE &&
          this.app.files[fileId]
        ) {
          return record;
        }
      }
      return null;
    };
    const record = find(this.wanted) ?? find(this.records.values());
    if (record) {
      record.isPrepared = true;
      this.workers.prepare({
        id: record.fileId,
        blob: getBinaryFileBlob(this.app.files[record.fileId]),
        info: record.info,
        isStepwise: !isChrome,
      });
    }
  }

  private onDecoded = (image: DecodedImage) => {
    const record = this.records.get(image.id as FileId);
    if (!record) {
      return;
    }
    if (image.natural && !record.info) {
      // that of a middle copy is not larger than what is known
      const natural = Math.max(image.natural.width, image.natural.height);
      if (!record.middle) {
        record.natural = natural;
      }
    }
    record.isUploading = true;
    this.waitingBytes += image.width * image.height * 4;
    this.uploads.push({ record, image, row: 0, target: null });
    this.options.onWork();
  };

  private dropUpload(upload: Upload) {
    this.uploads.splice(this.uploads.indexOf(upload), 1);
    upload.record.isUploading = false;
    const { width, height } = upload.image;
    this.waitingBytes -= (height - upload.row) * width * 4;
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

  /** Its texture was made smaller to save memory, and the thumbnail has more px.
   * That takes a moment, and to decode the file again takes a long one. */
  private isThumbnailBetter(record: ImageRecord) {
    return (
      !!record.current &&
      !record.previous &&
      !this.isSharp(record) &&
      this.getThumbnailSize(record) > record.current.size * 1.25
    );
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

  private uploadSVG(record: ImageRecord, size: number, time: number) {
    const image = this.app.imageCache.get(record.fileId)?.image;
    if (!image || image instanceof Promise) {
      return;
    }
    const natural = Math.max(image.naturalWidth, image.naturalHeight) || 1;
    const scale = Math.min(size, 2048) / natural;
    const { scratch } = this;
    scratch.width = Math.max(1, Math.round(image.naturalWidth * scale));
    scratch.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const target = this.create(scratch.width, scratch.height, record);
    if (target) {
      scratch
        .getContext("2d", { willReadFrequently: true })!
        .drawImage(image, 0, 0, scratch.width, scratch.height);
      this.upload(target.texture, scratch);
      if (size > 2048) {
        record.natural = 2048;
      }
      this.show(record, target, time);
      this.options.onWork();
    }
  }

  private show(record: ImageRecord, target: ImageTexture, time: number) {
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, target.texture);
    gl.generateMipmap(gl.TEXTURE_2D);
    if (record.previous) {
      this.free(record.previous);
      record.previous = null;
    }
    const old = record.current;
    record.current = target;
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
    return this.bytes + bytes <= IMAGE_TEXTURES_MAX_BYTES ||
      this.trim(IMAGE_TEXTURES_MAX_BYTES - bytes, owner)
      ? this.allocate(width, height)
      : null;
  }

  private allocate(width: number, height: number): ImageTexture {
    const start = performance.now();
    const { gl } = this;
    const bytes = getBytes(width, height);
    const size = Math.max(width, height);
    const texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(
      gl.TEXTURE_2D,
      Math.floor(Math.log2(size)) + 1,
      gl.RGBA8,
      width,
      height,
    );
    for (const [name, value] of [
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR],
      [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ]) {
      gl.texParameteri(gl.TEXTURE_2D, name, value);
    }
    this.bytes += bytes;
    this.stats.textureMs += performance.now() - start;
    return { texture, width, height, size, bytes };
  }

  private free({ texture, bytes }: ImageTexture) {
    this.gl.deleteTexture(texture);
    this.bytes -= bytes;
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
    const old = record.current!;
    let level = 0;
    while (old.size / 2 ** (level + 1) >= atLeast) {
      level++;
    }
    if (!level) {
      return;
    }
    const { gl } = this;
    const width = Math.max(1, old.width >> level);
    const height = Math.max(1, old.height >> level);
    // above the limit for a moment, by less than it gives back
    const target = this.allocate(width, height);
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
    gl.bindTexture(gl.TEXTURE_2D, target.texture);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.free(old);
    record.current = target;
    this.stats.shrunk++;
    this.stats.textureMs += performance.now() - start;
  }

  /** whether the smallest picture of every image fits into a part of the limit */
  private canKeepSmall() {
    return (
      this.records.size * getBytes(SMALL_SIZE * 1.4, SMALL_SIZE * 1.4) <
      IMAGE_TEXTURES_MAX_BYTES * 0.35
    );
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
      [
        unused,
        (record) => {
          // The smallest one stays. It takes 22 KB, and without it a zoom out
          // waits for a new picture of every image.
          if (record.current!.size < SMALL_SIZE * 2 && this.canKeepSmall()) {
            return;
          }
          this.free(record.current!);
          record.current = null;
          this.stats.dropped++;
        },
      ],
    ];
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
    if (mayTrim) {
      this.shrinkUnused(this.neededBytes * (1 + KEEP) + 16 * MB);
    }
    for (const record of this.records.values()) {
      const isUsed = record.lastUse === this.now;
      if (!record.current) {
        // a small picture of each image, so that a pan has no empty places
        if (
          !record.hasFailed &&
          this.bytes <
            IMAGE_TEXTURES_MAX_BYTES * (this.canKeepSmall() ? 0.85 : 0.4) &&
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
        record.current.size >= this.getMinimum(record) * 2
      ) {
        const { current } = record;
        this.shrink(record, this.getMinimum(record));
        isNew ||= current !== record.current;
      }
      if (!budget.getMegabytes() || !budget.has(0.5)) {
        return { isNew, more: true };
      }
    }
    return { isNew, more: false };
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
