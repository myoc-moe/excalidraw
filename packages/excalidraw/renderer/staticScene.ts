import {
  applyDarkModeFilter,
  COLOR_WHITE,
  FRAME_STYLE,
  THEME,
  throttleRAF,
  viewportBoxToSceneBounds,
} from "@excalidraw/common";
import { isRightAngleRads } from "@excalidraw/math";

import { isElementLink } from "@excalidraw/element";
import { createPlaceholderEmbeddableLabel } from "@excalidraw/element";
import { getBoundTextElement } from "@excalidraw/element";
import {
  isEmbeddableElement,
  isIframeLikeElement,
  isTextElement,
} from "@excalidraw/element";
import {
  elementOverlapsWithFrame,
  getTargetFrame,
  isFrameClippable,
  shouldApplyFrameClip,
} from "@excalidraw/element";

import {
  getRenderElementWithPositionOverride,
  resolveElementRenderState,
  renderElement,
  withSavedContext,
} from "@excalidraw/element";

import { getRenderEnvironment } from "@excalidraw/element/renderEnvironment";

import { getElementAbsoluteCoords } from "@excalidraw/element";

import type { Bounds } from "@excalidraw/common";

import type { RenderEnvironment } from "@excalidraw/element/renderEnvironment";

import type { ElementRenderState } from "@excalidraw/element";

import type {
  ElementsMap,
  ExcalidrawElement,
  ExcalidrawFrameLikeElement,
  NonDeletedExcalidrawElement,
  Theme,
} from "@excalidraw/element/types";

import {
  getExternalLinkImg,
  getElementLinkImg,
  getLinkHandleFromCoords,
} from "../components/hyperlink/helpers";

import {
  bootstrapCanvas,
  getNormalizedCanvasDimensions,
  snapScrollToDevicePixels,
} from "./helpers";
import { applyViewTransform } from "./viewpoint";

import type {
  StaticCanvasRenderConfig,
  StaticSceneRenderConfig,
} from "../scene/types";
import type {
  DotGridStyle,
  DotGridStyleInput,
  StaticCanvasAppState,
  Zoom,
} from "../types";

/**
 * A render failure is per-element on purpose, on export too: one bad element
 * must not blank the canvas or fail the export, the rest of the scene
 * survives it.
 */
const logElementRenderError = (
  error: unknown,
  element: NonDeletedExcalidrawElement,
) => {
  console.error(
    error,
    element.id,
    element.x,
    element.y,
    element.width,
    element.height,
  );
};

const GridLineColor = {
  [THEME.LIGHT]: {
    bold: "#dddddd",
    regular: "#e5e5e5",
  },
  [THEME.DARK]: {
    bold: applyDarkModeFilter("#dddddd"),
    regular: applyDarkModeFilter("#e5e5e5"),
  },
} as const;

/**
 * MyOC: the part of the context, `[minX, minY, maxX, maxY]` in zoomed units,
 * that the canvas shows: more than the canvas size when the view is turned.
 */
const getVisibleContextBounds = (
  appState: StaticCanvasAppState,
  width: number,
  height: number,
  isExporting: boolean,
): Bounds =>
  isExporting
    ? [0, 0, width / appState.zoom.value, height / appState.zoom.value]
    : viewportBoxToSceneBounds(
        { left: 0, top: 0, right: width, bottom: height },
        // the context has its origin at the scroll
        { ...appState, scrollX: 0, scrollY: 0, offsetLeft: 0, offsetTop: 0 },
      );

const strokeGrid = (
  context: CanvasRenderingContext2D,
  /** grid cell pixel size */
  gridSize: number,
  /** setting to 1 will disble bold lines */
  gridStep: number,
  scrollX: number,
  scrollY: number,
  zoom: Zoom,
  gridColorBold: string,
  gridColorRegular: string,
  [minX, minY, maxX, maxY]: Bounds,
  scale: number,
  /** off when the lines are not along the pixel grid */
  snapToPixels: boolean,
) => {
  // the cell of the grid at the top left of the visible part
  const startX = Math.floor(minX / gridSize) * gridSize;
  const startY = Math.floor(minY / gridSize) * gridSize;
  const width = maxX - startX;
  const height = maxY - startY;
  const offsetX = startX + (scrollX % gridSize) - gridSize;
  const offsetY = startY + (scrollY % gridSize) - gridSize;

  const actualGridSize = gridSize * zoom.value;

  const spaceWidth = 1 / zoom.value;

  // scene units → device pixels
  const devicePixels = zoom.value * scale;

  // A line at least a device pixel wide is drawn a whole number of device
  // pixels wide and centered to cover them exactly — on the half pixel when
  // the count is odd. Straddling a pixel boundary renders it as two lighter
  // pixels, which is how the grid looked at every zoom but 100%. Thinner
  // lines (zoomed far out) keep their sub-pixel width: their lightness is
  // the point.
  const snap = (position: number, maxWidthInCssPixels: number) => {
    // a line is `min(1 / zoom, max)` scene units wide; computed straight in
    // device pixels, so `(1 / zoom) × zoom` never lands just under 1
    const widthInDevicePixels = Math.min(
      scale,
      maxWidthInCssPixels * devicePixels,
    );
    if (widthInDevicePixels < 1 || !snapToPixels) {
      return { position, lineWidth: widthInDevicePixels / devicePixels };
    }
    const wholeWidth = Math.round(widthInDevicePixels);
    const center = wholeWidth % 2 ? 0.5 : 0;
    return {
      position:
        (Math.round(position * devicePixels - center) + center) / devicePixels,
      lineWidth: wholeWidth / devicePixels,
    };
  };

  context.save();

  // vertical lines
  for (let x = offsetX; x < offsetX + width + gridSize * 2; x += gridSize) {
    const isBold =
      gridStep > 1 && Math.round(x - scrollX) % (gridStep * gridSize) === 0;
    // don't render regular lines when zoomed out and they're barely visible
    if (!isBold && actualGridSize < 10) {
      continue;
    }

    const { position, lineWidth } = snap(x, isBold ? 4 : 1);
    context.lineWidth = lineWidth;
    const lineDash = [lineWidth * 3, spaceWidth + (lineWidth + spaceWidth)];

    context.beginPath();
    context.setLineDash(isBold ? [] : lineDash);
    context.strokeStyle = isBold ? gridColorBold : gridColorRegular;
    context.moveTo(position, offsetY - gridSize);
    context.lineTo(position, Math.ceil(offsetY + height + gridSize * 2));
    context.stroke();
  }

  for (let y = offsetY; y < offsetY + height + gridSize * 2; y += gridSize) {
    const isBold =
      gridStep > 1 && Math.round(y - scrollY) % (gridStep * gridSize) === 0;
    if (!isBold && actualGridSize < 10) {
      continue;
    }

    const { position, lineWidth } = snap(y, isBold ? 4 : 1);
    context.lineWidth = lineWidth;
    const lineDash = [lineWidth * 3, spaceWidth + (lineWidth + spaceWidth)];

    context.beginPath();
    context.setLineDash(isBold ? [] : lineDash);
    context.strokeStyle = isBold ? gridColorBold : gridColorRegular;
    context.moveTo(offsetX - gridSize, position);
    context.lineTo(Math.ceil(offsetX + width + gridSize * 2), position);
    context.stroke();
  }
  context.restore();
};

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
const strokeDotGrid = (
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

export const frameClip = (
  frame: ExcalidrawFrameLikeElement,
  context: CanvasRenderingContext2D,
  renderConfig: StaticCanvasRenderConfig,
  appState: StaticCanvasAppState,
) => {
  context.translate(frame.x + appState.scrollX, frame.y + appState.scrollY);
  context.beginPath();
  if (context.roundRect) {
    context.roundRect(
      0,
      0,
      frame.width,
      frame.height,
      FRAME_STYLE.radius / appState.zoom.value,
    );
  } else {
    context.rect(0, 0, frame.width, frame.height);
  }
  context.clip();
  context.translate(
    -(frame.x + appState.scrollX),
    -(frame.y + appState.scrollY),
  );
};

type LinkIconCanvasCacheType = "regularLink" | "elementLink";

const linkIconCanvasCache = new WeakMap<
  RenderEnvironment,
  Map<string, HTMLCanvasElement>
>();
const LINK_ICON_CACHE_MAX_ENTRIES = 8;

const getLinkIconCacheKey = (
  type: LinkIconCanvasCacheType,
  canvasWidth: number,
  canvasHeight: number,
  backgroundColor: string,
) => `${type}:${canvasWidth}x${canvasHeight}:${backgroundColor}`;

const renderLinkIcon = (
  element: NonDeletedExcalidrawElement,
  context: CanvasRenderingContext2D,
  appState: StaticCanvasAppState,
  elementsMap: ElementsMap,
  renderState: ElementRenderState,
  /** backing-store scale, see StaticCanvasRenderConfig["scale"] */
  scale: number,
  renderEnvironment: RenderEnvironment,
) => {
  if (element.link && !appState.selectedElementIds[element.id]) {
    const [x1, y1, x2, y2] = getElementAbsoluteCoords(element, elementsMap);
    const [x, y, width, height] = getLinkHandleFromCoords(
      [
        x1 + renderState.offset.x,
        y1 + renderState.offset.y,
        x2 + renderState.offset.x,
        y2 + renderState.offset.y,
      ],
      element.angle,
      appState,
    );
    const centerX = x + width / 2;
    const centerY = y + height / 2;
    context.save();
    context.translate(appState.scrollX + centerX, appState.scrollY + centerY);
    context.rotate(element.angle);

    const canvasKey: LinkIconCanvasCacheType = isElementLink(element.link)
      ? "elementLink"
      : "regularLink";

    const linkImg =
      canvasKey === "elementLink"
        ? getElementLinkImg(renderEnvironment)
        : getExternalLinkImg(renderEnvironment);

    if (linkImg.status !== "decoded") {
      context.restore();
      return;
    }

    const canvasWidth = Math.max(
      1,
      Math.floor(width * scale * appState.zoom.value),
    );
    const canvasHeight = Math.max(
      1,
      Math.floor(height * scale * appState.zoom.value),
    );
    const backgroundColor = appState.viewBackgroundColor || COLOR_WHITE;
    const cacheKey = getLinkIconCacheKey(
      canvasKey,
      canvasWidth,
      canvasHeight,
      backgroundColor,
    );

    let cache = linkIconCanvasCache.get(renderEnvironment);
    if (!cache) {
      cache = new Map();
      linkIconCanvasCache.set(renderEnvironment, cache);
    }

    let linkCanvas = cache.get(cacheKey);

    if (linkCanvas) {
      cache.delete(cacheKey);
      cache.set(cacheKey, linkCanvas);
    } else {
      linkCanvas = renderEnvironment.createCanvas();
      linkCanvas.width = canvasWidth;
      linkCanvas.height = canvasHeight;
      cache.set(cacheKey, linkCanvas);
      if (cache.size > LINK_ICON_CACHE_MAX_ENTRIES) {
        const lruKey = cache.keys().next().value;
        if (lruKey !== undefined) {
          cache.delete(lruKey);
        }
      }

      const linkCanvasCacheContext = linkCanvas.getContext("2d")!;
      linkCanvasCacheContext.scale(
        scale * appState.zoom.value,
        scale * appState.zoom.value,
      );

      // Seed a sane default so a corrupted color (silently rejected by the
      // canvas) falls back to white instead of a stale fillStyle.
      linkCanvasCacheContext.fillStyle = COLOR_WHITE;
      linkCanvasCacheContext.fillStyle = backgroundColor;

      linkCanvasCacheContext.fillRect(0, 0, width, height);

      linkCanvasCacheContext.drawImage(linkImg.img, 0, 0, width, height);

      linkCanvasCacheContext.restore();
    }
    context.globalAlpha = renderState.opacity;
    context.drawImage(linkCanvas, x - centerX, y - centerY, width, height);
    context.restore();
  }
};

/** The grid or the dots, on a context with the transform of the view. */
const drawGrid = (
  context: CanvasRenderingContext2D,
  appState: StaticCanvasAppState,
  scale: number,
  renderConfig: StaticCanvasRenderConfig,
  [normalizedWidth, normalizedHeight]: [number, number],
) => {
  const { renderGrid = true, isExporting } = renderConfig;
  const visibleBounds = getVisibleContextBounds(
    appState,
    normalizedWidth,
    normalizedHeight,
    isExporting,
  );

  if (renderGrid) {
    strokeGrid(
      context,
      appState.gridSize,
      appState.gridStep,
      appState.scrollX,
      appState.scrollY,
      appState.zoom,
      renderConfig.gridColorBold ?? GridLineColor[renderConfig.theme].bold,
      renderConfig.gridColorRegular ??
        GridLineColor[renderConfig.theme].regular,
      visibleBounds,
      scale,
      isExporting || isRightAngleRads(appState.viewpointRotation),
    );
  }

  // MyOC: canvas dots (never together with the line grid)
  if (renderConfig.renderDotGrid && !renderGrid && !isExporting) {
    strokeDotGrid(context, appState, scale, renderConfig, visibleBounds);
  }
};

/** MyOC: only what lies under the elements: the background color and the grid
 * or the dots. See `CanvasLayers`. */
export const renderGround = ({
  canvas,
  scale,
  appState,
  renderConfig,
}: Pick<
  StaticSceneRenderConfig,
  "canvas" | "scale" | "appState" | "renderConfig"
>) => {
  const size = getNormalizedCanvasDimensions(canvas, scale);
  const context = bootstrapCanvas({
    canvas,
    scale,
    normalizedWidth: size[0],
    normalizedHeight: size[1],
    theme: appState.theme,
    viewBackgroundColor: appState.viewBackgroundColor,
  });
  applyViewTransform(context, appState);
  drawGrid(context, appState, scale, renderConfig, size);
};

const _renderStaticScene = (scene: StaticSceneRenderConfig) => {
  const {
    canvas,
    elementsMap,
    allElementsMap,
    visibleElements,
    scale,
    appState: unsnappedAppState,
    renderConfig,
    layers,
  } = scene;
  if (canvas === null) {
    return;
  }

  const { isExporting } = renderConfig;
  // export draws vectors, not cached bitmaps — nothing to keep on the grid
  const appState = isExporting
    ? unsnappedAppState
    : snapScrollToDevicePixels(unsnappedAppState, scale);

  renderConfig.zoomRedraw?.prepare({
    visibleElements,
    elementsMap,
    allElementsMap,
    renderConfig,
    appState,
  });

  if (layers && !layers.canvasLayers.update({ ...scene, appState, layers })) {
    return;
  }

  const [normalizedWidth, normalizedHeight] = getNormalizedCanvasDimensions(
    canvas,
    scale,
  );

  const context = bootstrapCanvas({
    canvas,
    scale,
    normalizedWidth,
    normalizedHeight,
    theme: appState.theme,
    isExporting,
    // the layers draw the background on their own canvas
    viewBackgroundColor: layers ? "transparent" : appState.viewBackgroundColor,
  });

  // Keep exports in canonical document orientation. The viewpoint flip and
  // rotation are local viewing aids and must not leak into exported output.
  if (isExporting) {
    context.scale(appState.zoom.value, appState.zoom.value);
  } else {
    applyViewTransform(context, appState);
  }

  if (!layers) {
    drawGrid(context, appState, scale, renderConfig, [
      normalizedWidth,
      normalizedHeight,
    ]);
  }

  if (renderConfig.clipToFrame) {
    const frame = renderConfig.clipToFrame;
    context.beginPath();
    context.rect(
      frame.x + appState.scrollX,
      frame.y + appState.scrollY,
      frame.width,
      frame.height,
    );
    context.clip();
  }

  renderSceneElements(context, { ...scene, appState });
};

/** Draws the elements on a context that has the transform of the view, without
 * the scroll. */
export const renderSceneElements = (
  context: CanvasRenderingContext2D,
  {
    rc,
    elementsMap,
    allElementsMap,
    visibleElements,
    scale,
    appState,
    renderConfig,
  }: Omit<StaticSceneRenderConfig, "canvas">,
) => {
  const { isExporting } = renderConfig;
  const groupsToBeAddedToFrame = new Set<string>();

  visibleElements.forEach((element) => {
    if (
      element.groupIds.length > 0 &&
      appState.frameToHighlight &&
      appState.selectedElementIds[element.id] &&
      (elementOverlapsWithFrame(
        element,
        appState.frameToHighlight,
        elementsMap,
      ) ||
        element.groupIds.find((groupId) => groupsToBeAddedToFrame.has(groupId)))
    ) {
      element.groupIds.forEach((groupId) =>
        groupsToBeAddedToFrame.add(groupId),
      );
    }
  });

  const inFrameGroupsMap = new Map<string, boolean>();

  const getRenderState = (element: ExcalidrawElement) =>
    resolveElementRenderState(
      element,
      elementsMap,
      renderConfig,
      allElementsMap,
    );

  const clipElementToFrame = (
    element: NonDeletedExcalidrawElement,
    renderState: ElementRenderState,
  ) => {
    if (
      !(element.frameId || appState.frameToHighlight?.id) ||
      !appState.frameRendering.enabled ||
      !appState.frameRendering.clip ||
      !isFrameClippable(element, elementsMap)
    ) {
      return;
    }
    const targetFrame = getTargetFrame(element, elementsMap, appState);
    if (!targetFrame) {
      return;
    }
    const frameState = getRenderState(targetFrame);
    const frame = getRenderElementWithPositionOverride(
      targetFrame,
      frameState.offset,
    );
    const isTranslated = (state: ElementRenderState) =>
      state.offset.x !== 0 || state.offset.y !== 0;
    if (
      (element.frameId === frame.id &&
        (isTranslated(renderState) || isTranslated(frameState))) ||
      shouldApplyFrameClip(
        getRenderElementWithPositionOverride(element, renderState.offset),
        frame,
        appState,
        elementsMap,
        inFrameGroupsMap,
      )
    ) {
      frameClip(frame, context, renderConfig, appState);
    }
  };

  // Paint visible elements
  visibleElements
    .filter((el) => !isIframeLikeElement(el))
    .forEach((element) => {
      try {
        if (
          isTextElement(element) &&
          element.containerId &&
          elementsMap.has(element.containerId)
        ) {
          // will be rendered with the container
          return;
        }

        const boundTextElement = getBoundTextElement(element, elementsMap);

        const renderState = getRenderState(element);
        withSavedContext(context, () => {
          clipElementToFrame(element, renderState);
          renderElement(
            element,
            elementsMap,
            allElementsMap,
            rc,
            context,
            renderConfig,
            appState,
            renderState,
          );

          if (boundTextElement) {
            renderElement(
              boundTextElement,
              elementsMap,
              allElementsMap,
              rc,
              context,
              renderConfig,
              appState,
            );
          }
        });

        if (!isExporting && renderConfig.renderLinks !== false) {
          renderLinkIcon(
            element,
            context,
            appState,
            elementsMap,
            renderState,
            scale,
            getRenderEnvironment(renderConfig.renderEnvironment),
          );
        }
      } catch (error: any) {
        logElementRenderError(error, element);
      }
    });

  // render embeddables on top
  visibleElements
    .filter((el) => isIframeLikeElement(el))
    .forEach((element) => {
      try {
        const renderState = getRenderState(element);
        withSavedContext(context, () => {
          clipElementToFrame(element, renderState);
          renderElement(
            element,
            elementsMap,
            allElementsMap,
            rc,
            context,
            renderConfig,
            appState,
            renderState,
          );

          if (
            isIframeLikeElement(element) &&
            (isExporting ||
              (isEmbeddableElement(element) &&
                renderConfig.embedsValidationStatus.get(element.id) !==
                  true)) &&
            element.width &&
            element.height
          ) {
            const label = {
              ...createPlaceholderEmbeddableLabel(
                element,
                renderConfig.renderEnvironment,
              ),
              // Synthetic visual: resolve overrides and frame opacity through
              // its owner, without creating another animation target.
              id: element.id,
              frameId: element.frameId,
            };
            renderElement(
              label,
              elementsMap,
              allElementsMap,
              rc,
              context,
              renderConfig,
              appState,
            );
          }
          if (!isExporting && renderConfig.renderLinks !== false) {
            renderLinkIcon(
              element,
              context,
              appState,
              elementsMap,
              renderState,
              scale,
              getRenderEnvironment(renderConfig.renderEnvironment),
            );
          }
        });
      } catch (error: any) {
        logElementRenderError(error, element);
      }
    });

  // render pending nodes for flowcharts
  renderConfig.pendingFlowchartNodes?.forEach((element) => {
    try {
      renderElement(
        element,
        elementsMap,
        allElementsMap,
        rc,
        context,
        renderConfig,
        appState,
      );
    } catch (error) {
      logElementRenderError(error, element);
    }
  });
};

type StaticSceneThrottle = ReturnType<typeof throttleRAF>;

const staticSceneThrottles = new WeakMap<
  HTMLCanvasElement,
  { throttle: StaticSceneThrottle; ownerWindow: Window }
>();

const getStaticSceneThrottle = (canvas: HTMLCanvasElement) => {
  const ownerWindow = canvas.ownerDocument.defaultView ?? window;
  let entry = staticSceneThrottles.get(canvas);
  // the owner window is captured when the throttle is built, so a canvas
  // adopted into another document (moved rather than remounted) would keep
  // scheduling on the old window's rAF -- which never fires once that window
  // is closed. rebuild whenever the owner window no longer matches.
  if (entry && entry.ownerWindow !== ownerWindow) {
    entry.throttle.cancel();
    entry = undefined;
  }
  if (!entry) {
    entry = {
      throttle: throttleRAF((config: StaticSceneRenderConfig) => {
        _renderStaticScene(config);
      }, ownerWindow),
      ownerWindow,
    };
    staticSceneThrottles.set(canvas, entry);
  }
  return entry.throttle;
};

/**
 * Throttled to animation framerate, one throttle per canvas. A shared
 * throttle drops all but the last caller's pending frame when multiple
 * editors render in the same frame, and a module-realm scheduler would run
 * popout renders on the main window's rAF, which freezes while that window
 * is hidden.
 */
export const renderStaticSceneThrottled = (config: StaticSceneRenderConfig) => {
  getStaticSceneThrottle(config.canvas)(config);
};

/** Drops the canvas' pending frame; the throttle itself is dropped with the
 * canvas. */
export const cancelStaticSceneThrottle = (canvas: HTMLCanvasElement) => {
  staticSceneThrottles.get(canvas)?.throttle.cancel();
};

/**
 * Static scene is the non-ui canvas where we render elements.
 */
export const renderStaticScene = (
  renderConfig: StaticSceneRenderConfig,
  throttle?: boolean,
) => {
  if (throttle) {
    renderStaticSceneThrottled(renderConfig);
    return;
  }

  _renderStaticScene(renderConfig);
};
