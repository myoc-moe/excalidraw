import { isAndroid, isIOS, MIME_TYPES } from "@excalidraw/common";
import { getBinaryFileBlob } from "@excalidraw/element";

import type { FileId } from "@excalidraw/element/types";

import { ImageDecoder } from "./imageDecoder";

import type { AppClassProperties } from "../../types";
import type { Decoded, DecodedLevel } from "./imageDecoder";

const isSmallDevice = isIOS || isAndroid;
const MB = 1024 * 1024;

/** Longest side of each size of an image, in px. The thumbnail of the host (250
 * px) counts as the one of 256. */
export const LEVELS = [128, 256, 512, 1024, 2048, 4096];
const BASE = 0;
const THUMBNAIL = 1;

/** The hard limit for the textures of all images. */
export const IMAGE_TEXTURES_MAX_BYTES = (isSmallDevice ? 128 : 256) * MB;
/** decoded pictures that wait for their upload */
const MAX_WAITING_BYTES = (isSmallDevice ? 32 : 96) * MB;
const MAX_WORKERS = isSmallDevice ? 2 : 4;
/** for uploads in one frame */
const UPLOAD_BYTES = (isSmallDevice ? 4 : 8) * MB;
const UPLOAD_MS = 5;

type Texture = {
  texture: WebGLTexture;
  level: number;
  width: number;
  height: number;
  bytes: number;
  lastUse: number;
};

type ImageRecord = {
  fileId: FileId;
  textures: Map<number, Texture>;
  /** longest side of the original, when it is known */
  natural: number;
  hasFailed: boolean;
  /** no room was left: not again before this time */
  retryAt: number;
  /** the source of the textures; another one starts again */
  source: unknown;
};

export type ImageNeed = {
  fileId: FileId;
  /** longest side of the whole image on screen, in device px */
  size: number;
  /** false: only near the view */
  isInView: boolean;
  /** to the middle of the view */
  distance: number;
};

const getBytes = (width: number, height: number) =>
  // with its mipmaps
  Math.ceil((width * height * 4 * 4) / 3);

/** of an image whose shape is not known, 4 : 3 */
const estimateBytes = (size: number) => getBytes(size, size * 0.75);

type Upload = { record: ImageRecord; level: DecodedLevel; next: number } & {
  target: Texture | null;
};

/**
 * The textures of all images. Each image has up to six sizes, and the view asks
 * for the one that it needs. Above the limit, those that were not drawn for the
 * longest time go first, and the smallest size of an image last. When the view
 * alone needs more than the limit, its largest sizes are left out.
 */
export class ImageTextures {
  private records = new Map<FileId, ImageRecord>();
  private bytes = 0;
  private waitingBytes = 0;
  private uploads: Upload[] = [];
  private needs: ImageNeed[] = [];
  /** the largest level that all images in the view can have */
  private maxLevel = LEVELS.length - 1;
  private decoder: ImageDecoder;
  private scratch: HTMLCanvasElement;
  /** whether an `ImageBitmap` has to be premultiplied at its upload */
  private premultiply: boolean | null = null;
  private now = 0;
  decodes = 0;
  evictions = 0;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly app: AppClassProperties,
    private readonly options: {
      /** a texture is new, or work waits */
      onChange: () => void;
      onNoWorker: () => void;
    },
  ) {
    const { ownerDocument, ownerWindow } = app;
    this.decoder = new ImageDecoder(
      ownerWindow,
      Math.min(
        MAX_WORKERS,
        Math.max(1, (ownerWindow.navigator.hardwareConcurrency || 2) - 1),
      ),
      options.onNoWorker,
    );
    this.scratch = ownerDocument.createElement("canvas");
    void this.checkAlpha();
  }

  getBytes() {
    return this.bytes;
  }

  getWaitingBytes() {
    return this.waitingBytes;
  }

  /** The best texture for a size on screen, or null. */
  use(fileId: FileId, size: number, isInView: boolean) {
    const record = this.records.get(fileId);
    if (!record) {
      return null;
    }
    const wanted = this.getLevel(record, size);
    let best: Texture | null = null;
    for (const texture of record.textures.values()) {
      if (
        !best ||
        (best.level < wanted
          ? texture.level > best.level
          : texture.level >= wanted && texture.level < best.level)
      ) {
        best = texture;
      }
    }
    if (best) {
      // one that is only near the view gives way to those in it
      best.lastUse = isInView ? this.now : this.now - 1;
    }
    return best && { ...best, isSharp: best.level >= wanted };
  }

  /** the longest side of the largest texture, for the test page */
  getSize(fileId: FileId) {
    let size = 0;
    for (const { width, height } of this.records
      .get(fileId)
      ?.textures.values() ?? []) {
      size = Math.max(size, width, height);
    }
    return size;
  }

  hasFailed(fileId: FileId) {
    return !!this.records.get(fileId)?.hasFailed;
  }

  private getLevel(record: ImageRecord, size: number) {
    // no more than the original has
    const wanted = Math.min(size * 0.97, record.natural);
    const level = LEVELS.findIndex((side) => side >= wanted);
    return Math.min(
      level === -1 ? LEVELS.length - 1 : level,
      Math.max(this.maxLevel, BASE),
    );
  }

  /** What the view needs from now on. */
  setNeeds(needs: ImageNeed[], now: number) {
    this.now = now;
    this.needs = needs.sort(
      (a, b) =>
        Number(b.isInView) - Number(a.isInView) || a.distance - b.distance,
    );
    for (const { fileId } of needs) {
      this.ensureRecord(fileId);
    }
    // The hard limit: what is in the view has to fit.
    this.maxLevel = LEVELS.length - 1;
    while (this.maxLevel > THUMBNAIL) {
      const sizes = new Map<FileId, number>();
      for (const { fileId, size, isInView } of needs) {
        const record = this.records.get(fileId)!;
        if (isInView) {
          const side = Math.min(
            LEVELS[this.getLevel(record, size)],
            record.natural,
          );
          sizes.set(
            fileId,
            Math.max(sizes.get(fileId) ?? 0, estimateBytes(side)),
          );
        }
      }
      const sum = [...sizes.values()].reduce((a, b) => a + b, 0);
      if (sum <= IMAGE_TEXTURES_MAX_BYTES * 0.9) {
        break;
      }
      this.maxLevel--;
    }
  }

  private ensureRecord(fileId: FileId) {
    const entry = this.app.imageCache.get(fileId);
    const file = this.app.files[fileId];
    const source = file ? file.blob ?? file.dataURL : entry?.image;
    let record = this.records.get(fileId);
    if (!record) {
      record = {
        fileId,
        textures: new Map(),
        natural: Infinity,
        hasFailed: false,
        retryAt: 0,
        source,
      };
      this.records.set(fileId, record);
    } else if (record.source !== source) {
      // the file came after its thumbnail
      record.source = source;
      record.hasFailed = false;
    }
    return record;
  }

  hasWork() {
    return this.uploads.length > 0 || this.hasLoadable;
  }

  private hasLoadable = false;

  /** Starts decodes and uploads what fits into a frame. Returns whether a texture
   * is new. `isMoving`: only what has no picture at all is decoded. */
  work(isMoving: boolean): boolean {
    const start = performance.now();
    let uploaded = 0;
    let isNew = false;
    const isOver = () =>
      uploaded >= UPLOAD_BYTES || performance.now() - start > UPLOAD_MS;

    while (this.uploads.length && this.premultiply !== null && !isOver()) {
      const upload = this.uploads[0];
      const strip = upload.level.strips[upload.next];
      if (!upload.target) {
        upload.target = this.create(
          upload.record,
          upload.level.level,
          upload.level.width,
          upload.level.height,
        );
      }
      const { target } = upload;
      if (!target) {
        upload.record.retryAt = start + 2000;
      } else {
        this.upload(target.texture, strip.bitmap, strip.y, this.premultiply);
        uploaded += strip.bitmap.width * strip.bitmap.height * 4;
      }
      this.waitingBytes -= strip.bitmap.width * strip.bitmap.height * 4;
      strip.bitmap.close();
      upload.next++;
      if (upload.next === upload.level.strips.length) {
        this.uploads.shift();
        if (target) {
          this.finish(upload.record, target);
          isNew = true;
        }
      }
    }

    this.hasLoadable = false;
    for (const need of this.needs) {
      if (isOver()) {
        this.hasLoadable = true;
        break;
      }
      isNew =
        this.load(need, isMoving, (bytes) => (uploaded += bytes)) || isNew;
    }
    return isNew;
  }

  /** Makes a small size for each image of the board, so that a pan has no empty
   * places. One per call; returns whether there may be more. */
  prepareBase(fileIds: Iterable<FileId>) {
    if (this.bytes > IMAGE_TEXTURES_MAX_BYTES * 0.75) {
      return false;
    }
    const start = performance.now();
    for (const fileId of fileIds) {
      const record = this.ensureRecord(fileId);
      if (!record.textures.size && this.uploadThumbnail(record, BASE)) {
        if (performance.now() - start > 3) {
          return true;
        }
      }
    }
    return false;
  }

  private load(
    { fileId, size, isInView }: ImageNeed,
    isMoving: boolean,
    onUpload: (bytes: number) => void,
  ) {
    const record = this.records.get(fileId)!;
    const wanted = this.getLevel(record, size);
    if (
      record.hasFailed ||
      record.textures.has(wanted) ||
      record.retryAt > performance.now() ||
      (!isInView && this.bytes > IMAGE_TEXTURES_MAX_BYTES * 0.8)
    ) {
      return false;
    }
    if (record.textures.size && isMoving) {
      return false;
    }
    let isNew = false;
    if (wanted <= THUMBNAIL || !record.textures.size) {
      const bytes = this.uploadThumbnail(record, Math.min(wanted, THUMBNAIL));
      if (bytes) {
        onUpload(bytes);
        isNew = true;
      }
      if (record.textures.has(wanted)) {
        return isNew;
      }
    }
    const file = this.app.files[fileId];
    if (
      !file ||
      this.decoder.isRunning(fileId) ||
      this.uploads.some((upload) => upload.record === record) ||
      (isMoving && record.textures.size)
    ) {
      return isNew;
    }
    if (file.mimeType === MIME_TYPES.svg) {
      return this.uploadSVG(record, wanted, onUpload) || isNew;
    }
    if (
      !this.decoder.hasRoom() ||
      this.waitingBytes > MAX_WAITING_BYTES ||
      this.premultiply === null
    ) {
      return isNew;
    }
    this.decodes++;
    this.decoder.start({
      id: fileId,
      blob: getBinaryFileBlob(file),
      sizes: [
        { level: wanted, size: LEVELS[wanted] },
        // for a zoom out, and when the large one has to go
        ...(record.textures.size || wanted === BASE
          ? []
          : [{ level: BASE, size: LEVELS[BASE] }]),
      ],
      onDone: (decoded) => this.onDecoded(record, decoded),
    });
    return isNew;
  }

  private onDecoded(record: ImageRecord, decoded: Decoded | null) {
    if (this.records.get(record.fileId) !== record) {
      decoded?.levels.forEach(({ strips }) =>
        strips.forEach(({ bitmap }) => bitmap.close()),
      );
      return;
    }
    if (!decoded) {
      record.hasFailed = true;
    } else {
      const { width, height } = decoded.natural;
      record.natural = Math.max(width, height);
      for (const level of decoded.levels) {
        this.waitingBytes += level.width * level.height * 4;
        this.uploads.push({ record, level, next: 0, target: null });
      }
    }
    this.options.onChange();
  }

  /** From the `<img>` that the editor has already. Returns the bytes. */
  private uploadThumbnail(record: ImageRecord, level: number) {
    const image = this.app.imageCache.get(record.fileId)?.image;
    if (
      !image ||
      image instanceof Promise ||
      // an original, which would decode here
      Math.max(image.naturalWidth, image.naturalHeight) > 512 ||
      record.textures.has(level)
    ) {
      return 0;
    }
    return this.uploadScaled(record, image, level);
  }

  private uploadSVG(
    record: ImageRecord,
    level: number,
    onUpload: (bytes: number) => void,
  ) {
    const image = this.app.imageCache.get(record.fileId)?.image;
    if (!image || image instanceof Promise) {
      return false;
    }
    onUpload(this.uploadScaled(record, image, level, true));
    return true;
  }

  private uploadScaled(
    record: ImageRecord,
    image: HTMLImageElement,
    level: number,
    canGrow = false,
  ) {
    const natural = Math.max(image.naturalWidth, image.naturalHeight) || 1;
    const scale = Math.min(LEVELS[level] / natural, canGrow ? Infinity : 1);
    const width = Math.max(1, Math.round(image.naturalWidth * scale));
    const height = Math.max(1, Math.round(image.naturalHeight * scale));
    const target = this.create(record, level, width, height);
    if (!target) {
      return 0;
    }
    if (scale === 1) {
      this.upload(target.texture, image, 0, true);
    } else {
      const { scratch } = this;
      scratch.width = width;
      scratch.height = height;
      const context = scratch.getContext("2d", { willReadFrequently: true })!;
      context.imageSmoothingQuality = "high";
      context.drawImage(image, 0, 0, width, height);
      this.upload(target.texture, scratch, 0, true);
    }
    this.finish(record, target);
    return target.bytes;
  }

  private create(
    record: ImageRecord,
    level: number,
    width: number,
    height: number,
  ): Texture | null {
    const { gl } = this;
    const bytes = getBytes(width, height);
    if (!this.makeRoom(bytes)) {
      return null;
    }
    const texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(
      gl.TEXTURE_2D,
      Math.floor(Math.log2(Math.max(width, height))) + 1,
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
    return { texture, level, width, height, bytes, lastUse: this.now };
  }

  private upload(
    texture: WebGLTexture,
    source: TexImageSource,
    y: number,
    premultiply: boolean,
  ) {
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiply);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }

  private finish(record: ImageRecord, target: Texture) {
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, target.texture);
    gl.generateMipmap(gl.TEXTURE_2D);
    const previous = record.textures.get(target.level);
    if (previous) {
      this.remove(record, previous);
    }
    target.lastUse = this.now;
    record.textures.set(target.level, target);
  }

  private remove(record: ImageRecord, texture: Texture) {
    this.gl.deleteTexture(texture.texture);
    this.bytes -= texture.bytes;
    record.textures.delete(texture.level);
  }

  /** Whether that many bytes fit now. Never takes a texture that the last draw
   * used, except a smaller or larger one of an image that has a better one. */
  private makeRoom(bytes: number) {
    if (this.bytes + bytes <= IMAGE_TEXTURES_MAX_BYTES) {
      return true;
    }
    const unused: { record: ImageRecord; texture: Texture }[] = [];
    for (const record of this.records.values()) {
      for (const texture of record.textures.values()) {
        if (texture.lastUse < this.now) {
          unused.push({ record, texture });
        }
      }
    }
    unused.sort(
      (a, b) =>
        Number(a.texture.level === BASE) - Number(b.texture.level === BASE) ||
        a.texture.lastUse - b.texture.lastUse,
    );
    for (const { record, texture } of unused) {
      this.remove(record, texture);
      this.evictions++;
      if (this.bytes + bytes <= IMAGE_TEXTURES_MAX_BYTES) {
        return true;
      }
    }
    return false;
  }

  /** WebGL ignores the flag for an `ImageBitmap`, but not every browser did. */
  private async checkAlpha() {
    const { gl, app } = this;
    try {
      const canvas = app.ownerDocument.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const context = canvas.getContext("2d")!;
      context.fillStyle = "rgba(255, 0, 0, 0.5)";
      context.fillRect(0, 0, 1, 1);
      const bitmap = await app.ownerWindow.createImageBitmap(canvas, {
        premultiplyAlpha: "premultiply",
      });
      canvas.width = 0;
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        bitmap,
      );
      const framebuffer = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        texture,
        0,
      );
      const pixel = new Uint8Array(4);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(framebuffer);
      gl.deleteTexture(texture);
      bitmap.close();
      this.premultiply = pixel[0] > 200;
    } catch {
      this.premultiply = false;
    }
    this.options.onChange();
  }

  destroy() {
    this.decoder.destroy();
    for (const { level, next } of this.uploads) {
      level.strips.slice(next).forEach(({ bitmap }) => bitmap.close());
    }
    this.uploads = [];
    for (const record of this.records.values()) {
      for (const texture of record.textures.values()) {
        this.gl.deleteTexture(texture.texture);
      }
    }
    this.records.clear();
    this.bytes = 0;
    this.scratch.width = 0;
  }
}
