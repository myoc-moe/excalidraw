/**
 * MyOC: the color space of the canvases the scene is drawn into.
 *
 * Canvases are sRGB by default, which clips wide-gamut images (e.g. Display
 * P3 photos from phones) to sRGB on screen and in PNG exports. On a wide-gamut
 * display, a `display-p3` canvas keeps them: sRGB colors (all element colors,
 * which are sRGB hex) are converted exactly and look the same.
 *
 * The color space of a canvas is fixed by its first `getContext()` call, so
 * every scene canvas gets its context through `getCanvasContext2D`. Pixels
 * read back for colors must be requested in sRGB (`getImageDataInSRGB`).
 */

export type CanvasColorSpaceSetting = "auto" | "srgb" | "display-p3";

export type CanvasColorSpace = "srgb" | "display-p3";

let setting: CanvasColorSpaceSetting = "auto";
let resolved: CanvasColorSpace | null = null;

/** whether this browser makes `display-p3` canvases (Firefox does not) */
const supportsDisplayP3Canvas = () => {
  if (typeof document === "undefined") {
    return false;
  }
  try {
    const context = document
      .createElement("canvas")
      .getContext("2d", { colorSpace: "display-p3" });
    return context?.getContextAttributes?.().colorSpace === "display-p3";
  } catch {
    return false;
  }
};

// (defensive: a partial `matchMedia` polyfill may return nothing)
const isWideGamutDisplay = () => {
  try {
    return (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(color-gamut: p3)")?.matches === true
    );
  } catch {
    return false;
  }
};

/**
 * Sets the color space of the canvases created from now on. Canvases (and
 * their cached element bitmaps) created before keep theirs.
 */
export const setCanvasColorSpace = (next: CanvasColorSpaceSetting) => {
  if (next !== setting) {
    setting = next;
    resolved = null;
  }
};

/**
 * The color space scene canvases are created in: `display-p3` on a
 * wide-gamut display where the browser supports it (`"auto"`, the default),
 * else `srgb`.
 */
export const getCanvasColorSpace = (): CanvasColorSpace => {
  if (resolved) {
    return resolved;
  }
  const wanted =
    setting === "auto"
      ? isWideGamutDisplay()
        ? "display-p3"
        : "srgb"
      : setting;
  resolved =
    wanted === "display-p3" && supportsDisplayP3Canvas()
      ? "display-p3"
      : "srgb";
  return resolved;
};

/** The 2D context of a scene canvas, in `getCanvasColorSpace()`. */
export const getCanvasContext2D = <
  TCanvas extends HTMLCanvasElement | OffscreenCanvas,
>(
  canvas: TCanvas,
  settings?: CanvasRenderingContext2DSettings,
): TCanvas extends OffscreenCanvas
  ? OffscreenCanvasRenderingContext2D | null
  : CanvasRenderingContext2D | null =>
  canvas.getContext("2d", {
    ...settings,
    colorSpace: getCanvasColorSpace(),
  }) as any;

/**
 * Pixels of a canvas in sRGB, whatever its color space: what colors read off
 * the canvas (e.g. the eye dropper's) are stored as.
 */
export const getImageDataInSRGB = (
  context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
) => context.getImageData(x, y, width, height, { colorSpace: "srgb" });
