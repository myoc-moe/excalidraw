import {
  clampDotGridStrength,
  DEFAULT_DOT_GRID_COLORS,
  DEFAULT_DOT_GRID_STYLE,
} from "../dotGrid";
import { isCssColor } from "../helpers";

import { parseColor } from "./quads";

import type { LayeredSceneRenderConfig } from "../../scene/types";

/** see `DOT_GRID_MIN_SCREEN_SPACING` */
const MIN_SPACING = 6;

const positiveOr = (value: number | undefined, fallback: number) =>
  Number.isFinite(value) && value! > 0 ? value! : fallback;

/** The dots for the shader, or null when none show. `matrix` is from the scene to
 * device px. The same rules as in `getDotGridCSS`. */
export const getDots = (
  { appState, renderConfig, scale, canvas }: LayeredSceneRenderConfig,
  [a, b, c, d, e, f]: readonly number[],
): number[] | null => {
  const strength = clampDotGridStrength(renderConfig.dotGridStrength);
  if (!renderConfig.renderDotGrid || renderConfig.renderGrid || !strength) {
    return null;
  }
  const zoom = appState.zoom.value;
  const spacing = positiveOr(
    renderConfig.dotGridSpacing,
    DEFAULT_DOT_GRID_STYLE.spacing,
  );
  const boldEvery = Math.round(
    Number.isFinite(renderConfig.dotGridBoldEvery)
      ? Math.max(0, renderConfig.dotGridBoldEvery!)
      : DEFAULT_DOT_GRID_STYLE.boldEvery,
  );
  const getStep = (every: number) =>
    every && spacing * every * zoom >= MIN_SPACING ? spacing * every : 0;
  const step = getStep(1);
  const boldStep = getStep(boldEvery);
  if (!step && !boldStep) {
    return null;
  }
  const { ownerDocument } = canvas;
  const getColor = (color: string | undefined, fallback: string) =>
    parseColor(
      color && isCssColor(color, ownerDocument.defaultView ?? window)
        ? color
        : fallback,
      ownerDocument,
    ).map((value) => value * strength);
  const defaults = DEFAULT_DOT_GRID_COLORS[renderConfig.theme];

  const determinant = a * d - b * c;
  // far from the origin of the scene, 32 bits have too few digits
  const period = spacing * Math.max(1, boldEvery);
  const toStart = (value: number) =>
    value - Math.round(value / period) * period;
  return [
    d / determinant,
    -b / determinant,
    -c / determinant,
    a / determinant,
    toStart((c * f - d * e) / determinant),
    toStart((b * e - a * f) / determinant),
    step,
    boldStep,
    ...getColor(renderConfig.dotGridColor, defaults.color),
    ...getColor(renderConfig.dotGridBoldColor, defaults.boldColor),
    positiveOr(renderConfig.dotGridRadius, DEFAULT_DOT_GRID_STYLE.radius) *
      scale,
    positiveOr(
      renderConfig.dotGridBoldRadius,
      DEFAULT_DOT_GRID_STYLE.boldRadius,
    ) * scale,
    zoom * scale,
    0,
  ];
};
