import type { ExcalidrawElementWithCanvas } from "@excalidraw/element";

/** px of the picture that is only there to be looked at. A browser can keep a
 * smaller one in another kind of memory. */
const MARKER_SIZE = 256;
/** px of the copy of each picture that is looked at */
const SAMPLE_SIZE = 4;
/** pictures to look at in one go */
const MAX_SAMPLES = 64;

/** Draws all pictures small next to each other and reads them once: one read
 * waits for the graphics chip, so it must not be one for each picture. */
const findEmpty = (
  pictures: readonly HTMLCanvasElement[],
  document: Document,
) => {
  const canvas = document.createElement("canvas");
  canvas.width = pictures.length * SAMPLE_SIZE;
  canvas.height = SAMPLE_SIZE;
  const context = canvas.getContext("2d")!;
  pictures.forEach((picture, index) => {
    if (picture.width && picture.height) {
      context.drawImage(
        picture,
        index * SAMPLE_SIZE,
        0,
        SAMPLE_SIZE,
        SAMPLE_SIZE,
      );
    }
  });
  const { data } = context.getImageData(0, 0, canvas.width, SAMPLE_SIZE);
  canvas.width = 0;
  return pictures.map((_, index) => {
    for (let y = 0; y < SAMPLE_SIZE; y++) {
      for (let x = 0; x < SAMPLE_SIZE; x++) {
        const pixel = y * pictures.length * SAMPLE_SIZE + index * SAMPLE_SIZE;
        if (data[(pixel + x) * 4 + 3]) {
          return false;
        }
      }
    }
    return true;
  });
};

/**
 * MyOC: finds out whether the browser has emptied the pictures of an editor.
 *
 * WebKit draws in a process of its own. When that process ends, for lack of
 * memory or while the page is in the background, each canvas and each
 * `ImageBitmap` is transparent, with no error and no event.
 */
export class PictureCheck {
  private marker: HTMLCanvasElement | null = null;

  constructor(private readonly document: Document) {
    this.mark();
  }

  /** Call it again after a loss. */
  mark() {
    this.marker = this.document.createElement("canvas");
    this.marker.width = MARKER_SIZE;
    this.marker.height = MARKER_SIZE;
    const context = this.marker.getContext("2d");
    if (context) {
      context.fillRect(0, 0, MARKER_SIZE, MARKER_SIZE);
    }
  }

  /** Looks at the first pictures. */
  find(entries: readonly ExcalidrawElementWithCanvas[]) {
    const checked = entries.slice(0, MAX_SAMPLES);
    const [isAll, ...areEmpty] = findEmpty(
      [this.marker!, ...checked.map(({ canvas }) => canvas)],
      this.document,
    );
    return {
      checked: checked.length,
      empty: checked.filter((_, index) => areEmpty[index]),
      /** whether a picture that nothing else uses is empty too: then the browser
       * emptied all of them */
      isAll,
    };
  }
}
