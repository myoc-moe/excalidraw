import { Atlas, MAX_SHARED_SIZE, PAGE_SIZE } from "./atlas";
import { getTextureBytes } from "./gpuCore";

import type { Place } from "./atlas";
import type { GpuCore, TextureSlot } from "./gpuCore";

export type Box = readonly [x1: number, y1: number, x2: number, y2: number];

/** What Canvas 2D draws once: everything but photos. */
export type RasterSource = {
  /** changes with the look, but not with the place, the angle or the zoom */
  signature: string;
  /** all that it draws, in its own coords with 0, 0 in the middle */
  box: Box;
  draw: (context: CanvasRenderingContext2D) => void;
};

export type Raster = {
  source: RasterSource;
  signature: string;
  /** px for each scene unit */
  scale: number;
  /** what the texture shows. Not all of `source.box` when that is too large. */
  box: Box;
  slot: TextureSlot;
  /** in the texture */
  uv: Box;
  place: Place | null;
  bytes: number;
  lastUsed: number;
};

/** larger ones are only drawn where the view shows them */
const MAX_PIXELS = 4 * 1024 * 1024;

const SCRATCH_SIZE = 1024 + 2;

const contains = (outer: Box, inner: Box) =>
  outer[0] <= inner[0] + 1e-3 &&
  outer[1] <= inner[1] + 1e-3 &&
  outer[2] >= inner[2] - 1e-3 &&
  outer[3] >= inner[3] - 1e-3;

export const intersect = (a: Box, b: Box): Box => [
  Math.max(a[0], b[0]),
  Math.max(a[1], b[1]),
  Math.min(a[2], b[2]),
  Math.min(a[3], b[3]),
];

const isEmpty = ([x1, y1, x2, y2]: Box) => x2 <= x1 || y2 <= y1;

/** Shapes, lines, strokes, texts: drawn with the code of Canvas 2D into
 * textures that they share. */
export class RasterTextures {
  private readonly rasters = new Map<string, Raster>();
  private readonly atlas = new Atlas();
  private readonly pages = new Map<number, TextureSlot>();
  /** Elements are drawn side by side here, and go to the graphics chip with one
   * copy for each frame: that copy is what takes long. */
  private scratch: HTMLCanvasElement;
  private staging: TextureSlot | null = null;
  private batch: {
    from: { x: number; y: number };
    to: { x: number; y: number };
    slot: TextureSlot;
    width: number;
    height: number;
  }[] = [];
  /** the next free place in `scratch` */
  private next = { x: 0, y: 0, rowHeight: 0 };
  /** of the elements. Pages count when they are made. */
  bytes = 0;
  drawCount = 0;
  version = 0;

  constructor(
    private readonly core: GpuCore,
    ownerDocument: Document,
    private readonly maxBytes: number,
  ) {
    this.scratch = ownerDocument.createElement("canvas");
    this.scratch.width = SCRATCH_SIZE;
    this.scratch.height = SCRATCH_SIZE;
    // Kept in memory: a canvas on the graphics chip has to be brought from one
    // API of the browser to the other, which is the slower way.
    this.scratch.getContext("2d", { willReadFrequently: true });
  }

  get(key: string) {
    return this.rasters.get(key);
  }

  /** - `none`: nothing to draw it with
   * - `old`: it looks different now, or the view shows more of it
   * - `soft`: right, but drawn for another zoom */
  getStatus(
    key: string,
    source: RasterSource,
    scale: number,
    shown: Box,
  ): "none" | "old" | "soft" | "sharp" {
    const raster = this.rasters.get(key);
    if (!raster) {
      return "none";
    }
    const needed = intersect(source.box, shown);
    if (
      raster.signature !== source.signature ||
      (!isEmpty(needed) && !contains(raster.box, needed))
    ) {
      return "old";
    }
    return Math.abs(raster.scale - this.getScale(source, scale, shown)) <
      scale * 1e-6
      ? "sharp"
      : "soft";
  }

  /** The whole element when it is small enough, else what the view shows and
   * some more around it. */
  private getBox({ box }: RasterSource, scale: number, shown: Box): Box {
    const pixels = (box[2] - box[0]) * (box[3] - box[1]) * scale * scale;
    const longest = Math.max(box[2] - box[0], box[3] - box[1]) * scale;
    if (pixels <= MAX_PIXELS && longest <= 4096) {
      return box;
    }
    const x = (shown[2] - shown[0]) * 0.15;
    const y = (shown[3] - shown[1]) * 0.15;
    const part = intersect(box, [
      shown[0] - x,
      shown[1] - y,
      shown[2] + x,
      shown[3] + y,
    ]);
    if (isEmpty(part)) {
      return box;
    }
    // whole px, so that a part lies on the same grid as the whole
    const snap = (value: number, origin: number, round: typeof Math.floor) =>
      origin + round((value - origin) * scale) / scale;
    return [
      snap(part[0], box[0], Math.floor),
      snap(part[1], box[1], Math.floor),
      snap(part[2], box[0], Math.ceil),
      snap(part[3], box[1], Math.ceil),
    ];
  }

  private getScale(source: RasterSource, scale: number, shown: Box) {
    const [x1, y1, x2, y2] = this.getBox(source, scale, shown);
    const width = (x2 - x1) * scale;
    const height = (y2 - y1) * scale;
    // one part of a turned view can still be too large
    return (
      scale *
      Math.min(
        1,
        Math.sqrt((MAX_PIXELS * 2) / (width * height)),
        8000 / width,
        8000 / height,
      )
    );
  }

  draw(
    key: string,
    source: RasterSource,
    wantedScale: number,
    shown: Box,
    view: number,
  ) {
    const scale = this.getScale(source, wantedScale, shown);
    const box = this.getBox(source, wantedScale, shown);
    const width = Math.max(1, Math.ceil((box[2] - box[0]) * scale - 1e-4));
    const height = Math.max(1, Math.ceil((box[3] - box[1]) * scale - 1e-4));

    const isShared = width <= MAX_SHARED_SIZE && height <= MAX_SHARED_SIZE;
    let from = { x: 0, y: 0 };
    let { scratch } = this;
    if (isShared) {
      from = this.findScratchPlace(width + 1, height + 1);
    } else {
      scratch = scratch.ownerDocument.createElement("canvas");
      scratch.width = width;
      scratch.height = height;
    }
    const context = scratch.getContext("2d")!;
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.beginPath();
    context.rect(from.x, from.y, width, height);
    context.clip();
    context.setTransform(
      scale,
      0,
      0,
      scale,
      from.x - box[0] * scale,
      from.y - box[1] * scale,
    );
    try {
      source.draw(context);
    } finally {
      context.restore();
    }

    this.remove(key);
    let slot: TextureSlot;
    let place: Place | null = null;
    let bytes = 0;
    let uv: Box = [0, 0, 1, 1];
    if (isShared) {
      place = this.atlas.allocate(width, height);
      const page = this.pages.get(place.page);
      if (page) {
        slot = page;
      } else {
        [slot] = this.core.createTexture(PAGE_SIZE, PAGE_SIZE, 1, false);
        this.bytes += getTextureBytes(PAGE_SIZE, PAGE_SIZE, 1, false);
        this.pages.set(place.page, slot);
      }
      uv = [
        place.x / PAGE_SIZE,
        place.y / PAGE_SIZE,
        (place.x + width) / PAGE_SIZE,
        (place.y + height) / PAGE_SIZE,
      ];
    } else {
      [slot] = this.core.createTexture(width, height, 1, false);
      bytes = getTextureBytes(width, height, 1, false);
      this.bytes += bytes;
    }
    if (place) {
      // with the free px around it, which can have a part of an older one
      this.batch.push({
        from,
        to: place,
        slot,
        width: Math.min(width + 1, PAGE_SIZE - place.x),
        height: Math.min(height + 1, PAGE_SIZE - place.y),
      });
    } else {
      this.core.upload(slot, scratch, { width, height });
      scratch.width = 0;
      scratch.height = 0;
    }
    this.rasters.set(key, {
      source,
      signature: source.signature,
      scale,
      box: [box[0], box[1], box[0] + width / scale, box[1] + height / scale],
      slot,
      uv,
      place,
      bytes,
      lastUsed: view,
    });
    this.drawCount++;
    this.version++;
  }

  private findScratchPlace(width: number, height: number) {
    const { next } = this;
    if (next.x + width > SCRATCH_SIZE) {
      next.x = 0;
      next.y += next.rowHeight;
      next.rowHeight = 0;
    }
    if (next.y + height > SCRATCH_SIZE) {
      this.flush();
    }
    const place = { x: next.x, y: next.y };
    next.x += width;
    next.rowHeight = Math.max(next.rowHeight, height);
    return place;
  }

  /** Call it before the draw that uses the new textures. */
  flush() {
    const { batch, scratch, next } = this;
    if (batch.length) {
      this.staging ??= this.core.createTexture(
        SCRATCH_SIZE,
        SCRATCH_SIZE,
        1,
        false,
      )[0];
      this.core.upload(this.staging, scratch, {
        width: SCRATCH_SIZE,
        height: Math.min(SCRATCH_SIZE, next.y + next.rowHeight),
      });
      this.core.copyParts(this.staging, batch);
      this.batch = [];
      const context = scratch.getContext("2d")!;
      context.clearRect(0, 0, SCRATCH_SIZE, SCRATCH_SIZE);
    }
    next.x = 0;
    next.y = 0;
    next.rowHeight = 0;
  }

  remove(key: string) {
    const raster = this.rasters.get(key);
    if (!raster) {
      return;
    }
    this.rasters.delete(key);
    this.version++;
    if (!raster.place) {
      this.core.destroyTexture(raster.slot);
      this.bytes -= raster.bytes;
    } else if (this.atlas.release(raster.place)) {
      this.pages.delete(raster.place.page);
      this.core.destroyTexture(raster.slot);
      this.bytes -= getTextureBytes(PAGE_SIZE, PAGE_SIZE, 1, false);
    }
  }

  /** Frees those that the scene no longer has, and above the limit those that
   * the view needed last the longest time ago. */
  trim(isInScene: (key: string) => boolean, view: number) {
    for (const key of [...this.rasters.keys()]) {
      if (!isInScene(key)) {
        this.remove(key);
      }
    }
    if (this.bytes <= this.maxBytes) {
      return;
    }
    const unused = [...this.rasters]
      .filter(([, raster]) => raster.lastUsed < view)
      .sort(([, a], [, b]) => a.lastUsed - b.lastUsed);
    for (const [key] of unused) {
      if (this.bytes <= this.maxBytes * 0.8) {
        return;
      }
      this.remove(key);
    }
  }

  destroy() {
    this.scratch.width = 0;
    this.scratch.height = 0;
  }
}
