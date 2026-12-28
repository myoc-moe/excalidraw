import { THEME } from "@excalidraw/common";
import { getRenderEnvironment } from "@excalidraw/element/renderEnvironment";

import type { Bounds } from "@excalidraw/common";
import type { RenderEnvironment } from "@excalidraw/element/renderEnvironment";
import type { Theme } from "@excalidraw/element/types";

import type { StaticCanvasRenderConfig } from "../scene/types";
import type {
  DotGridStyle,
  DotGridStyleInput,
  StaticCanvasAppState,
  Zoom,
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

const DOT_TILE_CACHE_LIMIT = 16;
/** above this tile size (device px) the dots are drawn as arcs: few dots
 * show at that zoom, and a large tile for each zoom frame costs more */
const DOT_TILE_MAX_SIZE = 256;
const dotTileCaches = new WeakMap<
  RenderEnvironment,
  Map<string, HTMLCanvasElement>
>();

/** one dot, centered, on a square tile of whole device pixels */
const getDotTile = (
  renderEnvironment: RenderEnvironment,
  tileSize: number,
  radius: number,
  color: string,
) => {
  let cache = dotTileCaches.get(renderEnvironment);
  if (!cache) {
    cache = new Map();
    dotTileCaches.set(renderEnvironment, cache);
  }
  const key = `${tileSize}|${radius}|${color}`;
  let tile = cache.get(key);
  if (!tile) {
    tile = renderEnvironment.createCanvas();
    tile.width = tileSize;
    tile.height = tileSize;
    const tileContext = tile.getContext("2d");
    if (tileContext) {
      tileContext.fillStyle = color;
      tileContext.beginPath();
      tileContext.arc(tileSize / 2, tileSize / 2, radius, 0, Math.PI * 2);
      tileContext.fill();
    }
    if (cache.size >= DOT_TILE_CACHE_LIMIT) {
      cache.clear();
    }
    cache.set(key, tile);
  }
  return tile;
};

/**
 * MyOC: one layer of dots every `step` scene units, aligned to scene 0,0, so
 * they move and scale with pan and zoom. One `CanvasPattern` of a tile with
 * one dot fills the viewport once. At a high zoom (a tile larger than
 * `DOT_TILE_MAX_SIZE`) one path of arcs draws the few visible dots. The
 * context is already scaled by zoom and `scale` (and flipped and turned); the
 * bounds are its visible part in zoomed units. `radius` is in screen px.
 */
const fillDots = (
  context: CanvasRenderingContext2D,
  renderEnvironment: RenderEnvironment,
  step: number,
  radius: number,
  color: string,
  scrollX: number,
  scrollY: number,
  zoom: Zoom,
  scale: number,
  [minX, minY, maxX, maxY]: Bounds,
) => {
  if (step * zoom.value < DOT_GRID_MIN_SCREEN_SPACING) {
    return;
  }

  // the tile has a whole number of device pixels, the matrix below scales it
  // to exactly `step` units
  const tileSize = Math.max(1, Math.round(step * zoom.value * scale));
  // a dot is at x = scrollX % step + step * k (and the same for y), in
  // zoomed units
  const offsetX = scrollX % step;
  const offsetY = scrollY % step;

  if (tileSize > DOT_TILE_MAX_SIZE) {
    const arcRadius = radius / zoom.value;
    // the first dot at or left of the visible part (and at or above it)
    const startX = offsetX - step * Math.ceil((offsetX - minX) / step);
    const startY = offsetY - step * Math.ceil((offsetY - minY) / step);
    context.fillStyle = color;
    context.beginPath();
    for (let y = startY; y <= maxY + arcRadius; y += step) {
      for (let x = startX; x <= maxX + arcRadius; x += step) {
        context.moveTo(x + arcRadius, y);
        context.arc(x, y, arcRadius, 0, Math.PI * 2);
      }
    }
    context.fill();
    return;
  }

  const pattern = context.createPattern(
    getDotTile(renderEnvironment, tileSize, radius * scale, color),
    "repeat",
  );
  if (pattern) {
    // a plain matrix object is a valid `DOMMatrix2DInit`: this needs no
    // `DOMMatrix`, which jsdom lacks
    const unitsPerPixel = step / tileSize;
    pattern.setTransform({
      a: unitsPerPixel,
      b: 0,
      c: 0,
      d: unitsPerPixel,
      // the dot is at the center of the tile
      e: offsetX - step / 2,
      f: offsetY - step / 2,
    });
    context.fillStyle = pattern;
    context.fillRect(minX, minY, maxX - minX, maxY - minY);
  }
};

/**
 * MyOC: the canvas dot grid: regular dots every `spacing` units, then bold
 * dots every `boldEvery`-th step on top (as the lander stacks its two
 * gradients). When zoomed far out only the bold dots stay.
 */
export const strokeDotGrid = (
  context: CanvasRenderingContext2D,
  appState: StaticCanvasAppState,
  scale: number,
  renderConfig: StaticCanvasRenderConfig,
  visibleBounds: Bounds,
) => {
  const strength = clampDotGridStrength(renderConfig.dotGridStrength);
  if (strength === 0) {
    return;
  }
  const spacing = positiveOr(
    renderConfig.dotGridSpacing,
    DEFAULT_DOT_GRID_STYLE.spacing,
  );
  const boldEvery = Math.round(
    Number.isFinite(renderConfig.dotGridBoldEvery)
      ? Math.max(0, renderConfig.dotGridBoldEvery as number)
      : DEFAULT_DOT_GRID_STYLE.boldEvery,
  );
  const defaultColors = DEFAULT_DOT_GRID_COLORS[renderConfig.theme];
  const renderEnvironment = getRenderEnvironment(
    renderConfig.renderEnvironment,
  );
  const { scrollX, scrollY, zoom } = appState;

  context.save();
  context.globalAlpha = strength;
  fillDots(
    context,
    renderEnvironment,
    spacing,
    positiveOr(renderConfig.dotGridRadius, DEFAULT_DOT_GRID_STYLE.radius),
    renderConfig.dotGridColor || defaultColors.color,
    scrollX,
    scrollY,
    zoom,
    scale,
    visibleBounds,
  );
  if (boldEvery > 0) {
    fillDots(
      context,
      renderEnvironment,
      spacing * boldEvery,
      positiveOr(
        renderConfig.dotGridBoldRadius,
        DEFAULT_DOT_GRID_STYLE.boldRadius,
      ),
      renderConfig.dotGridBoldColor || defaultColors.boldColor,
      scrollX,
      scrollY,
      zoom,
      scale,
      visibleBounds,
    );
  }
  context.restore();
};
