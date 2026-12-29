import type { DecodeJob, ResizeStep } from "./reducedImages";

/**
 * MyOC: WebKit had several bugs in which `createImageBitmap` ignores the EXIF
 * rotation, which most portrait photos of a phone have. So outside Chromium,
 * the first workers also decode this JPEG: 16 x 8, the left half black and the
 * right half white, and EXIF turns it to 8 x 16 with black at the top.
 */
const TURNED_JPEG =
  "/9j/4AAQSkZJRgABAQAAAQABAAD/4QAiRXhpZgAATU0AKgAAAAgAAQESAAMAAAABAAYAAAAAAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/wAALCAAIABABAREA/8QAFQABAQAAAAAAAAAAAAAAAAAABwj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAA/AD9QD//Z";

const WIDTH = 4;
const HEIGHT = 8;
const SMALL = { width: WIDTH, height: HEIGHT };

/** each way in which `getReductionSteps` decodes an image */
const STEPS: readonly (readonly ResizeStep[])[] = [
  [{}],
  [{ size: SMALL, quality: "medium" }],
  [{}, { size: SMALL, quality: "low" }],
];

export const createTurnedPhotoJobs = (
  window: Window & typeof globalThis,
): DecodeJob[] => {
  const bytes = Uint8Array.from(window.atob(TURNED_JPEG), (char) =>
    char.charCodeAt(0),
  );
  const blob = new window.Blob([bytes], { type: "image/jpeg" });
  return STEPS.map((steps) => ({ blob, steps }));
};

/** Whether the results of these jobs have black at the top, or null when the
 * browser has emptied one, which says nothing. Closes them. */
export const areTurned = (
  bitmaps: readonly ImageBitmap[],
  window: Window & typeof globalThis,
) => {
  let isLost = false;
  const isTurned = (bitmap: ImageBitmap) => {
    const canvas = window.document.createElement("canvas");
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) {
      // e.g. no memory is left for a canvas
      return false;
    }
    context.drawImage(bitmap, 0, 0, WIDTH, HEIGHT);
    const { data } = context.getImageData(0, 0, WIDTH, HEIGHT);
    isLost ||= !data[3];
    const getRed = (x: number, y: number) => data[(y * WIDTH + x) * 4];
    return [0, WIDTH - 1].every(
      (x) => getRed(x, 1) < 64 && getRed(x, HEIGHT - 2) > 192,
    );
  };
  // a job that failed has no result
  const result = bitmaps.length === STEPS.length && bitmaps.every(isTurned);
  bitmaps.forEach((bitmap) => bitmap.close());
  return isLost ? null : result;
};
