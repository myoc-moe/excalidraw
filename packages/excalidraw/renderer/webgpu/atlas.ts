/** the size of a texture that many elements share */
export const PAGE_SIZE = 2048;
/** An element that is larger gets a texture of its own. */
export const MAX_SHARED_SIZE = 1024;
/** Rows have a height of a multiple of this, so that a place can be used again. */
const ROW_STEP = 16;

type Row = { y: number; height: number; gaps: { x: number; width: number }[] };

export type Place = {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
};

/** Finds places in square pages, in rows. */
export class Atlas {
  private pages = new Map<number, { rows: Row[]; used: number }>();
  private nextPage = 0;

  allocate(width: number, height: number): Place {
    // one px free on the right and below
    const w = width + 1;
    const h = Math.ceil((height + 1) / ROW_STEP) * ROW_STEP;
    let best: { page: number; row: Row; gap: Row["gaps"][number] } | null =
      null;
    for (const [page, { rows }] of this.pages) {
      for (const row of rows) {
        if (
          row.height < h ||
          row.height > h * 1.5 ||
          (best && best.row.height <= row.height)
        ) {
          continue;
        }
        const gap = row.gaps.find((candidate) => candidate.width >= w);
        if (gap) {
          best = { page, row, gap };
        }
      }
    }
    if (!best) {
      best = this.addRow(h);
    }
    const { page, row, gap } = best;
    const place = { page, x: gap.x, y: row.y, width, height };
    gap.x += w;
    gap.width -= w;
    this.pages.get(page)!.used++;
    return place;
  }

  private addRow(height: number) {
    for (const [page, { rows }] of this.pages) {
      const last = rows[rows.length - 1];
      const y = last ? last.y + last.height : 0;
      if (y + height <= PAGE_SIZE) {
        const gap = { x: 0, width: PAGE_SIZE };
        const row = { y, height, gaps: [gap] };
        rows.push(row);
        return { page, row, gap };
      }
    }
    const page = this.nextPage++;
    const gap = { x: 0, width: PAGE_SIZE };
    const row = { y: 0, height, gaps: [gap] };
    this.pages.set(page, { rows: [row], used: 0 });
    return { page, row, gap };
  }

  /** Returns whether the page has nothing left, and is gone. */
  release({ page, x, y, width }: Place): boolean {
    const entry = this.pages.get(page)!;
    entry.used--;
    if (!entry.used) {
      this.pages.delete(page);
      return true;
    }
    const { rows } = entry;
    const row = rows.find((candidate) => candidate.y === y)!;
    row.gaps.push({ x, width: width + 1 });
    row.gaps.sort((a, b) => a.x - b.x);
    row.gaps = row.gaps.reduce<Row["gaps"]>((gaps, gap) => {
      const last = gaps[gaps.length - 1];
      if (last && last.x + last.width === gap.x) {
        last.width += gap.width;
      } else if (gap.width) {
        gaps.push(gap);
      }
      return gaps;
    }, []);
    // empty rows at the end can get another height
    while (rows.length && rows[rows.length - 1].gaps[0]?.width === PAGE_SIZE) {
      rows.pop();
    }
    return false;
  }
}
