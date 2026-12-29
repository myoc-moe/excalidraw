import { isAndroid, isIOS } from "@excalidraw/common";

const PAGE_SIZE = 2048;
export const ATLAS_MAX_PAGES = isIOS || isAndroid ? 3 : 5;
const PAGE_BYTES = PAGE_SIZE * PAGE_SIZE * 4;

export type Cell = {
  page: Page;
  x: number;
  y: number;
  width: number;
  height: number;
  /** false when its page has gone */
  isAlive: boolean;
};

type Page = {
  texture: WebGLTexture;
  /** rows of cells, from the top */
  shelves: { y: number; height: number; x: number }[];
  bottom: number;
  cells: Cell[];
  lastUse: number;
};

/** Pictures of everything that is not an image, in a few textures of one size.
 * When all pages are full, the one that was not drawn for the longest time is
 * emptied. */
export class Atlas {
  private pages: Page[] = [];

  constructor(private readonly gl: WebGL2RenderingContext) {}

  getBytes() {
    return this.pages.length * PAGE_BYTES;
  }

  /** null when all pages are in use */
  add(source: HTMLCanvasElement, now: number): Cell | null {
    const { gl } = this;
    const { width, height } = source;
    const cell = this.allocate(width, height, now);
    if (!cell) {
      return null;
    }
    gl.bindTexture(gl.TEXTURE_2D, cell.page.texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      cell.x,
      cell.y,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      source,
    );
    cell.page.lastUse = now;
    return cell;
  }

  getUV({ x, y, width, height }: Cell, gutter: number) {
    return [
      (x + gutter) / PAGE_SIZE,
      (y + gutter) / PAGE_SIZE,
      (x + width - gutter) / PAGE_SIZE,
      (y + height - gutter) / PAGE_SIZE,
    ] as const;
  }

  private allocate(width: number, height: number, now: number): Cell | null {
    for (const page of this.pages) {
      const cell = this.place(page, width, height);
      if (cell) {
        return cell;
      }
    }
    if (this.pages.length < ATLAS_MAX_PAGES) {
      this.pages.push(this.createPage());
    } else {
      const oldest = this.pages.reduce((a, b) =>
        a.lastUse <= b.lastUse ? a : b,
      );
      if (oldest.lastUse >= now) {
        return null;
      }
      this.empty(oldest);
      this.pages.splice(this.pages.indexOf(oldest), 1);
      this.pages.push(oldest);
    }
    return this.place(this.pages[this.pages.length - 1], width, height);
  }

  private place(page: Page, width: number, height: number): Cell | null {
    let best: Page["shelves"][number] | null = null;
    for (const shelf of page.shelves) {
      if (
        shelf.height >= height &&
        // not a low cell in a high row
        shelf.height <= height * 1.5 + 16 &&
        shelf.x + width <= PAGE_SIZE &&
        (!best || shelf.height < best.height)
      ) {
        best = shelf;
      }
    }
    if (!best) {
      const rowHeight = Math.ceil(height / 8) * 8;
      if (page.bottom + rowHeight > PAGE_SIZE || width > PAGE_SIZE) {
        return null;
      }
      best = { y: page.bottom, height: rowHeight, x: 0 };
      page.bottom += rowHeight;
      page.shelves.push(best);
    }
    const cell = { page, x: best.x, y: best.y, width, height, isAlive: true };
    best.x += width;
    page.cells.push(cell);
    return cell;
  }

  private createPage(): Page {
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
    return { texture, shelves: [], bottom: 0, cells: [], lastUse: 0 };
  }

  private empty(page: Page) {
    page.cells.forEach((cell) => (cell.isAlive = false));
    page.cells = [];
    page.shelves = [];
    page.bottom = 0;
  }

  destroy() {
    for (const page of this.pages) {
      this.empty(page);
      this.gl.deleteTexture(page.texture);
    }
    this.pages = [];
  }
}
