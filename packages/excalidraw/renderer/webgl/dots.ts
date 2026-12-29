import {
  clampDotGridStrength,
  DEFAULT_DOT_GRID_COLORS,
  DEFAULT_DOT_GRID_STYLE,
} from "../dotGrid";

import type { LayeredSceneRenderConfig } from "../../scene/types";
import type { Dots } from "./program";

/** below this many CSS px between two dots, they do not show */
const MIN_SPACING = 6;

const positiveOr = (value: number | undefined, fallback: number) =>
  Number.isFinite(value) && value! > 0 ? value! : fallback;

/** The dots of the ground for the shader, or null. The same rules as
 * `getDotGridCSS`. */
export const getDots = (
  { appState, scale, renderConfig }: LayeredSceneRenderConfig,
  /** the scene to CSS px */
  [a, b, c, d, e, f]: readonly number[],
  height: number,
  getColor: (
    color: string,
    fallback: string,
  ) => readonly [number, number, number, number],
): Dots | null => {
  const strength = clampDotGridStrength(renderConfig.dotGridStrength);
  if (!renderConfig.renderDotGrid || renderConfig.renderGrid || !strength) {
    return null;
  }
  const zoom = appState.zoom.value;
  const spacing = positiveOr(
    renderConfig.dotGridSpacing,
    DEFAULT_DOT_GRID_STYLE.spacing,
  );
  const every = Math.round(
    Number.isFinite(renderConfig.dotGridBoldEvery)
      ? Math.max(0, renderConfig.dotGridBoldEvery!)
      : DEFAULT_DOT_GRID_STYLE.boldEvery,
  );
  const shows = (step: number) => (step * zoom >= MIN_SPACING ? step : 0);
  const step = shows(spacing);
  const boldStep = shows(spacing * every);
  if (!step && !boldStep) {
    return null;
  }
  const determinant = a * d - b * c;
  // device px from the bottom left, as `gl_FragCoord`, to the scene
  const linear = [
    d / determinant / scale,
    -b / determinant / scale,
    c / determinant / scale,
    -a / determinant / scale,
  ] as const;
  const top = height / scale;
  const period = spacing * Math.max(1, every);
  const toScene = (x: number, y: number) => [
    (d * (x - e) - c * (y - f)) / determinant,
    (a * (y - f) - b * (x - e)) / determinant,
  ];
  const [x0, y0] = toScene(0, top);
  // small numbers, for the precision of the shader
  const [middleX, middleY] = toScene(appState.width / 2, appState.height / 2);
  const originX = Math.round(middleX / period) * period;
  const originY = Math.round(middleY / period) * period;
  const colors = DEFAULT_DOT_GRID_COLORS[renderConfig.theme];
  const withStrength = (color: readonly number[]) =>
    color.map((value) => value * strength) as [number, number, number, number];
  return {
    linear,
    offset: [x0 - originX, y0 - originY],
    scale: zoom * scale,
    step,
    radius:
      positiveOr(renderConfig.dotGridRadius, DEFAULT_DOT_GRID_STYLE.radius) *
      scale,
    boldStep,
    boldRadius:
      positiveOr(
        renderConfig.dotGridBoldRadius,
        DEFAULT_DOT_GRID_STYLE.boldRadius,
      ) * scale,
    color: withStrength(
      getColor(renderConfig.dotGridColor ?? "", colors.color),
    ),
    boldColor: withStrength(
      getColor(renderConfig.dotGridBoldColor ?? "", colors.boldColor),
    ),
  };
};
