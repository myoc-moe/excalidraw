import { THEME } from "@excalidraw/common";
import { isRightAngleRads } from "@excalidraw/math";

import type { Theme } from "@excalidraw/element/types";

import { isCssColor } from "./helpers";
import {
  getViewBounds,
  getViewMatrix,
  matrixToCSS,
  multiplyMatrices,
} from "./viewMatrix";

import type { StaticCanvasRenderConfig } from "../scene/types";
import type {
  DotGridStyle,
  DotGridStyleInput,
  StaticCanvasAppState,
} from "../types";

/** MyOC: the dot grid of the floref lander (its Studio canvas ground): a dot
 * every 20 units and a bold dot every 5th step. The lander draws the dots as
 * radial gradients that fade from 1.1 to 1.3 px (bold: 1.4 to 1.6 px); the
 * radii here are the middle of that edge. A host sets its own values with the
 * `dotGrid.style` prop. */
export const DEFAULT_DOT_GRID_STYLE = {
  spacing: 20,
  boldEvery: 5,
  radius: 1.2,
  boldRadius: 1.5,
} as const;

/** MyOC: the dot colors when neither `dotGrid.style` nor the CSS vars
 * `--color-dot-grid` and `--color-dot-grid-bold` give one (the same values as
 * theme.scss) */
export const DEFAULT_DOT_GRID_COLORS = {
  [THEME.LIGHT]: {
    color: "rgba(28, 30, 32, 0.12)",
    boldColor: "rgba(28, 30, 32, 0.2)",
  },
  [THEME.DARK]: {
    color: "rgba(241, 238, 232, 0.09)",
    boldColor: "rgba(241, 238, 232, 0.16)",
  },
} as const;

/** MyOC: no dots of a step when the screen distance between them is below
 * this */
const DOT_GRID_MIN_SCREEN_SPACING = 6;
export const DEFAULT_DOT_GRID_STRENGTH = 1;

/** MyOC: `strength` multiplies the alpha of the dot colors, 0-1 */
export const clampDotGridStrength = (strength: number | undefined) =>
  Number.isFinite(strength)
    ? Math.min(1, Math.max(0, strength as number))
    : DEFAULT_DOT_GRID_STRENGTH;

/** MyOC: the style of `dotGrid.style` for a theme. A function is called with
 * the theme, so a host can keep its values in one function. */
export const resolveDotGridStyle = (
  style: DotGridStyleInput | undefined,
  theme: Theme,
): Partial<DotGridStyle> =>
  (typeof style === "function" ? style(theme) : style) ?? {};

const positiveOr = (value: number | undefined, fallback: number) =>
  Number.isFinite(value) && (value as number) > 0
    ? (value as number)
    : fallback;

/** A larger tile (in device pixels) is not repeated: each dot is an image of
 * its own size. Few dots show at that zoom, and a browser that keeps a picture
 * of the tile would need a lot of memory for it. */
const DOT_TILE_MAX_SIZE = 256;

/** The element with the dots starts at a multiple of this many CSS px from a bold
 * dot, in whole device pixels, else a browser would soften the dots. */
const START_STEP = 64;

/** The CSS of the element that shows the dots. */
export type DotGridCSS = Readonly<{
  width: string;
  height: string;
  transform: string;
  willChange: string;
  opacity: string;
  backgroundImage: string;
  backgroundSize: string;
  backgroundPosition: string;
  backgroundRepeat: string;
}>;

/**
 * MyOC: the canvas dot grid: regular dots every `spacing` units, and bold dots
 * every `boldEvery`-th step on top (as the lander stacks its two gradients).
 * When zoomed far out only the bold dots stay. Null when no dots show.
 *
 * The browser repeats one tile with one dot, so the dots need no canvas of the
 * size of the view. The element covers the view and has the transform of the
 * scene, so the dots keep to the scene in a view that is turned or flipped, too.
 */
export const getDotGridCSS = (
  appState: StaticCanvasAppState,
  scale: number,
  renderConfig: StaticCanvasRenderConfig,
  view: Window,
): DotGridCSS | null => {
  const strength = clampDotGridStrength(renderConfig.dotGridStrength);
  if (strength === 0) {
    return null;
  }
  const zoom = appState.zoom.value;
  const spacing = positiveOr(
    renderConfig.dotGridSpacing,
    DEFAULT_DOT_GRID_STYLE.spacing,
  );
  const boldEvery = Math.round(
    Number.isFinite(renderConfig.dotGridBoldEvery)
      ? Math.max(0, renderConfig.dotGridBoldEvery as number)
      : DEFAULT_DOT_GRID_STYLE.boldEvery,
  );
  const period = spacing * Math.max(1, boldEvery);

  // A browser can round the size of a tile to whole device pixels, and the
  // dots would drift from the scene. The tile has such a size already, and the
  // transform scales it to exactly `spacing` units.
  const tile = Math.max(1, Math.round(spacing * zoom * scale)) / scale;
  const unitsPerPixel = spacing / tile;
  /** a CSS px of the screen, in px of the element */
  const screenPixel = 1 / (unitsPerPixel * zoom);

  const [minX, minY, maxX, maxY] = getViewBounds(appState);
  // Not much larger than the view, or at a high zoom it would take a lot of
  // memory. It starts at whole steps from a bold dot, so that most steps of a pan
  // change only the transform.
  const startStep = (Math.round(START_STEP * scale) / scale) * unitsPerPixel;
  const getStart = (min: number) => {
    const dot = Math.floor(min / period) * period;
    // one px before the view, for its soft edge
    return (
      dot + Math.floor((min - unitsPerPixel - dot) / startStep) * startStep
    );
  };
  const getLength = (min: number, max: number) =>
    // a rounding error must not change the size on a step of a pan
    Math.ceil((max - min + startStep) / unitsPerPixel - 1e-6) + 2;
  const startX = getStart(minX);
  const startY = getStart(minY);

  const images: {
    image: string;
    size: number;
    x: number;
    y: number;
    repeat: "repeat" | "no-repeat";
  }[] = [];
  const addDots = (every: number, radius: number, color: string) => {
    const step = spacing * every;
    if (step * zoom < DOT_GRID_MIN_SCREEN_SPACING) {
      return;
    }
    // an edge of one device pixel
    const inner = Math.max(0, radius - 0.5 / scale) * screenPixel;
    const outer = (radius + 0.5 / scale) * screenPixel;
    const image = `radial-gradient(circle, ${color} ${inner}px, transparent ${outer}px)`;
    if (tile * every * scale <= DOT_TILE_MAX_SIZE) {
      const size = tile * every;
      // puts the middle of a tile at a dot
      const getOffset = (start: number) => {
        const dot = Math.floor(start / step) * step;
        return (dot - start) / unitsPerPixel - size / 2;
      };
      images.push({
        image,
        size,
        x: getOffset(startX),
        y: getOffset(startY),
        repeat: "repeat",
      });
      return;
    }
    const size = 2 * Math.ceil(outer);
    const margin = radius / zoom + unitsPerPixel;
    const getFirst = (min: number) => Math.ceil((min - margin) / step) * step;
    for (let y = getFirst(minY); y <= maxY + margin; y += step) {
      for (let x = getFirst(minX); x <= maxX + margin; x += step) {
        images.push({
          image,
          size,
          x: (x - startX) / unitsPerPixel - size / 2,
          y: (y - startY) / unitsPerPixel - size / 2,
          repeat: "no-repeat",
        });
      }
    }
  };
  const defaultColors = DEFAULT_DOT_GRID_COLORS[renderConfig.theme];
  // one color that is not valid would hide all dots
  const colorOr = (color: string | undefined, fallback: string) =>
    color && isCssColor(color, view) ? color : fallback;
  // the first image is on top
  if (boldEvery > 0) {
    addDots(
      boldEvery,
      positiveOr(
        renderConfig.dotGridBoldRadius,
        DEFAULT_DOT_GRID_STYLE.boldRadius,
      ),
      colorOr(renderConfig.dotGridBoldColor, defaultColors.boldColor),
    );
  }
  addDots(
    1,
    positiveOr(renderConfig.dotGridRadius, DEFAULT_DOT_GRID_STYLE.radius),
    colorOr(renderConfig.dotGridColor, defaultColors.color),
  );
  if (!images.length) {
    return null;
  }

  return {
    width: `${getLength(minX, maxX)}px`,
    height: `${getLength(minY, maxY)}px`,
    transform: matrixToCSS(
      multiplyMatrices(getViewMatrix(appState), [
        unitsPerPixel,
        0,
        0,
        unitsPerPixel,
        startX,
        startY,
      ]),
    ),
    // Its own layer in a turned view: the graphics chip turns the picture of the
    // dots. Safari on an iPad paints them at an angle else, on each step of a
    // zoom, at 17 frames a second in place of 58.
    willChange:
      appState.viewpointRotation &&
      !isRightAngleRads(appState.viewpointRotation)
        ? "transform"
        : "",
    opacity: `${strength}`,
    backgroundImage: images.map(({ image }) => image).join(", "),
    backgroundSize: images.map(({ size }) => `${size}px ${size}px`).join(", "),
    backgroundPosition: images.map(({ x, y }) => `${x}px ${y}px`).join(", "),
    backgroundRepeat: images.map(({ repeat }) => repeat).join(", "),
  };
};
