import { isAndroid, isIOS } from "@excalidraw/common";

const PAGE_SIZE = 2048;
/** On an iPad, each counts: 16 MB. */
export const ATLAS_MAX_PAGES = isIOS ? 2 : isAndroid ? 3 : 5;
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
  /** number of the last list that uses it */
  lastUse: number;
  /** the same, but not for a picture of another resolution that shows
   * stretched: that one gives way */
  lastSharpUse: number;
};

/** Pictures of everything that is not an image, in a few textures of one size.
 * When all pages are full, the one that was not drawn for the longest time is
 * emptied. */
export class Atlas {
  private pages: Page[] = [];

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly maxPages = ATLAS_MAX_PAGES,
  ) {}

  getBytes() {
    return this.pages.length * PAGE_BYTES;
  }

  /** null when all pages are in use. `mayEvict`: can empty a page. */
  reserve(
    width: number,
    height: number,
    now: number,
    mayEvict = true,
  ): Cell | null {
    const cell = this.allocate(width, height, now, mayEvict);
    if (cell) {
      this.use(cell, now, true);
    }
    return cell;
  }

  /** Gives back the cell that was reserved last. */
  release(cell: Cell) {
    const { page, width } = cell;
    page.cells.pop();
    page.shelves.find(({ y }) => y === cell.y)!.x -= width;
    cell.isAlive = false;
  }

  use({ page }: Cell, now: number, isSharp: boolean) {
    page.lastUse = now;
    if (isSharp) {
      page.lastSharpUse = now;
    }
  }

  /** `source` has the size of the cell. */
  fill(cell: Cell, source: HTMLCanvasElement) {
    const { gl } = this;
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
  }

  getUV({ x, y, width, height }: Cell, gutter: number) {
    return [
      (x + gutter) / PAGE_SIZE,
      (y + gutter) / PAGE_SIZE,
      (x + width - gutter) / PAGE_SIZE,
      (y + height - gutter) / PAGE_SIZE,
    ] as const;
  }

  private allocate(
    width: number,
    height: number,
    now: number,
    mayEvict: boolean,
  ): Cell | null {
    for (const page of this.pages) {
      const cell = this.place(page, width, height);
      if (cell) {
        return cell;
      }
    }
    if (this.pages.length < this.maxPages) {
      this.pages.push(this.createPage());
    } else {
      const oldest = this.pages.reduce((a, b) =>
        a.lastSharpUse <= b.lastSharpUse ? a : b,
      );
      // the list that is made now can still come to what the last one used
      if (
        !mayEvict ||
        oldest.lastUse >= now ||
        oldest.lastSharpUse >= now - 1
      ) {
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
    return {
      texture,
      shelves: [],
      bottom: 0,
      cells: [],
      lastUse: 0,
      lastSharpUse: 0,
    };
  }

  /** Gives back the memory of the pages that the last list did not use. */
  trim(now: number) {
    this.pages = this.pages.filter((page) => {
      if (page.lastUse >= now) {
        return true;
      }
      this.empty(page);
      this.gl.deleteTexture(page.texture);
      return false;
    });
  }

  /** The next list has to draw all that is in the view again. */
  clear() {
    this.pages.forEach((page) => this.empty(page));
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
