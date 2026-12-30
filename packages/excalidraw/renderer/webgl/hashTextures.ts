import { isAndroid, isIOS } from "@excalidraw/common";
import { decodeThumbHash } from "@excalidraw/element";

const PAGE_SIZE = 1024;
/** The largest side of a decoded ThumbHash is 32 px. One more around it, so that
 * a smooth edge does not take in its neighbour. */
const CELL_SIZE = 34;
const COLUMNS = Math.floor(PAGE_SIZE / CELL_SIZE);
const CELLS = COLUMNS * COLUMNS;
const PAGE_BYTES = PAGE_SIZE * PAGE_SIZE * 4;
/** 900 images and 4 MB each */
const MAX_PAGES = isIOS || isAndroid ? 2 : 4;
/** ms for new ones in one frame. The rest shows a plain color until the next. */
const MAX_MS = 12;

type Slot = {
  page: WebGLTexture;
  uv: readonly [number, number, number, number];
  /** number of the last list that uses it */
  lastUse: number;
  x: number;
  y: number;
};

export type HashTexture = Pick<Slot, "page" | "uv">;

/** The blurs of the ThumbHashes, for images that have no picture yet and for the
 * covers of spoilers. They are so small that they stay: there is one to show
 * also when all pictures had to go. */
export class HashTextures {
  private pages: WebGLTexture[] = [];
  private slots = new Map<string, Slot>();
  private ms = 0;
  private now = 0;
  /** one was not made, because the frame has no time left for it */
  hasSkipped = false;

  constructor(private readonly gl: WebGL2RenderingContext) {}

  getBytes() {
    return this.pages.length * PAGE_BYTES;
  }

  /** Call it before a list is made. */
  startList(now: number) {
    this.now = now;
    this.ms = 0;
    this.hasSkipped = false;
  }

  /** null when it is not valid, or cannot be made now */
  get(thumbHash: string): HashTexture | null {
    const known = this.slots.get(thumbHash);
    if (known) {
      known.lastUse = this.now;
      return known;
    }
    if (this.ms > MAX_MS) {
      this.hasSkipped = true;
      return null;
    }
    const start = performance.now();
    const picture = decodeThumbHash(thumbHash);
    const place = picture && this.allocate();
    if (!place) {
      return null;
    }
    const { page, x, y } = place;
    const { w, h, rgba } = picture;
    const width = w + 2;
    const pixels = new Uint8Array(width * (h + 2) * 4);
    for (let row = 0; row < h + 2; row++) {
      for (let column = 0; column < width; column++) {
        // the pixels of the edge again
        const from =
          (Math.min(h - 1, Math.max(0, row - 1)) * w +
            Math.min(w - 1, Math.max(0, column - 1))) *
          4;
        const to = (row * width + column) * 4;
        const alpha = rgba[from + 3];
        for (let i = 0; i < 3; i++) {
          pixels[to + i] = Math.round((rgba[from + i] * alpha) / 255);
        }
        pixels[to + 3] = alpha;
      }
    }
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, page);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      x,
      y,
      width,
      h + 2,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      pixels,
    );
    const slot: Slot = {
      ...place,
      lastUse: this.now,
      uv: [
        (x + 1) / PAGE_SIZE,
        (y + 1) / PAGE_SIZE,
        (x + 1 + w) / PAGE_SIZE,
        (y + 1 + h) / PAGE_SIZE,
      ],
    };
    this.slots.set(thumbHash, slot);
    this.ms += performance.now() - start;
    return slot;
  }

  private allocate() {
    const index = this.slots.size % CELLS;
    if (this.slots.size < this.pages.length * CELLS || this.addPage()) {
      return {
        page: this.pages[Math.floor(this.slots.size / CELLS)],
        x: (index % COLUMNS) * CELL_SIZE,
        y: Math.floor(index / COLUMNS) * CELL_SIZE,
      };
    }
    // the one that was not needed for the longest time gives way
    let oldest: [string, Slot] | null = null;
    for (const entry of this.slots) {
      if (!oldest || entry[1].lastUse < oldest[1].lastUse) {
        oldest = entry;
      }
    }
    // the last list still shows until this one is ready
    if (!oldest || oldest[1].lastUse >= this.now - 1) {
      return null;
    }
    this.slots.delete(oldest[0]);
    const { page, x, y } = oldest[1];
    return { page, x, y };
  }

  private addPage() {
    if (this.pages.length >= MAX_PAGES) {
      return false;
    }
    const { gl } = this;
    const texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, PAGE_SIZE, PAGE_SIZE);
    for (const [name, value] of [
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
      [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ]) {
      gl.texParameteri(gl.TEXTURE_2D, name, value);
    }
    this.pages.push(texture);
    return true;
  }

  destroy() {
    this.pages.forEach((page) => this.gl.deleteTexture(page));
    this.pages = [];
    this.slots.clear();
  }
}
