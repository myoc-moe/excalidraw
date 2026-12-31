import {
  clamp,
  pointDistance,
  pointFrom,
  pointsEqual,
  type GlobalPoint,
  type LocalPoint,
  type Radians,
  bezierEquation,
  pointRotateRads,
} from "@excalidraw/math";

import {
  arrayToMap,
  BIND_MODE_TIMEOUT,
  DEFAULT_TRANSFORM_HANDLE_SPACING,
  FRAME_STYLE,
  getFeatureFlag,
  invariant,
  shouldRotateWithDiscreteAngle,
  THEME,
  applyDarkModeFilter,
  isTransparent,
} from "@excalidraw/common";

import {
  deconstructDiamondElement,
  deconstructRectanguloidElement,
  elementCenterPoint,
  getAllMidpoints,
  FOCUS_POINT_SIZE,
  getOmitSidesForEditorInterface,
  getTransformHandles,
  getTransformHandlesFromCoords,
  hasBoundingBox,
  hitElementItself,
  isArrowElement,
  isBindableElement,
  isElbowArrow,
  isFrameLikeElement,
  isImageElement,
  isLinearElement,
  isLineElement,
  isTextElement,
  getTextElementWithAccuratePosition,
  LinearElementEditor,
  maxBindingDistance_simple,
  getActiveTextElement,
  getElementsInGroup,
  getSelectedGroupIds,
  isSelectedViaGroup,
  selectGroupsFromGivenElements,
} from "@excalidraw/element";

import { renderSelectionElement } from "@excalidraw/element";

import {
  getCommonBounds,
  getElementAbsoluteCoords,
  getElementBounds,
} from "@excalidraw/element";
import {
  getGlobalFixedPointForBindableElement,
  isFocusPointVisible,
} from "@excalidraw/element";

import type { EditorInterface } from "@excalidraw/common";

import type {
  TransformHandles,
  TransformHandleType,
} from "@excalidraw/element";

import type {
  ElementsMap,
  ExcalidrawArrowElement,
  ExcalidrawBindableElement,
  ExcalidrawElement,
  ExcalidrawFrameLikeElement,
  ExcalidrawImageElement,
  ExcalidrawLinearElement,
  ExcalidrawTextElement,
  GroupId,
  NonDeleted,
  NonDeletedExcalidrawElement,
  NonDeletedSceneElementsMap,
} from "@excalidraw/element/types";

import { renderSnaps } from "../renderer/renderSnaps";
import { roundRect } from "../renderer/roundRect";
import {
  getScrollBars,
  SCROLLBAR_COLOR,
  SCROLLBAR_WIDTH,
} from "../scene/scrollbars";

import { getClientColor, renderRemoteCursors } from "../clients";
import {
  getTextAutoResizeHandle,
  getTextBoxPadding,
} from "../textAutoResizeHandle";

import {
  bootstrapCanvas,
  fillCircle,
  strokeRectWithRotation_simple,
  snapScrollToDevicePixels,
} from "./helpers";
import { applyViewTransform } from "./viewpoint";

import type {
  AppState,
  AppClassProperties,
  InteractiveCanvasAppState,
} from "../types";
import type {
  InteractiveCanvasRenderConfig,
  InteractiveSceneRenderConfig,
  RenderableElementsMap,
} from "../scene/types";
import type { SelectionStyle } from "./helpers";

// The interactive canvas used to be inverted in dark mode via a CSS filter
// (`invert(93%) hue-rotate(180deg)`), which is prohibitively slow in browsers
// that composite in software (e.g. Firefox on software WebRender). We now map
// the colors in JS instead (see `applyDarkModeFilter`), so the dark-mode
// values below are the post-filter equivalents of the previous ones.
// ---------------------------------------------------------------------------

const BINDING_HIGHLIGHT_RGB = {
  [THEME.LIGHT]: "106, 189, 252",
  [THEME.DARK]: "104, 182, 240",
} as const;

const BINDING_MIDPOINT_COLOR = {
  [THEME.LIGHT]: "rgba(65, 65, 65, 0.5)",
  [THEME.DARK]: "rgba(237, 237, 237, 0.8)",
} as const;

const SEARCH_MATCH_COLOR = {
  [THEME.LIGHT]: {
    focus: "rgba(255, 124, 0, 0.4)",
    match: "rgba(255, 226, 0, 0.4)",
  },
  [THEME.DARK]: {
    focus: "rgba(250, 123, 53, 0.4)",
    match: "rgba(221, 181, 136, 0.4)",
  },
} as const;

/** maps a light-mode UI color to its dark-mode counterpart when in dark mode */
const getThemedColor = (
  color: string,
  theme: InteractiveCanvasAppState["theme"],
) => applyDarkModeFilter(color, theme === THEME.DARK);

const renderElbowArrowMidPointHighlight = (
  context: CanvasRenderingContext2D,
  appState: InteractiveCanvasAppState,
) => {
  invariant(appState.selectedLinearElement, "selectedLinearElement is null");

  const { segmentMidPointHoveredCoords } = appState.selectedLinearElement;

  invariant(segmentMidPointHoveredCoords, "midPointCoords is null");

  highlightPoint(segmentMidPointHoveredCoords, context, appState);
};

const renderLinearElementPointHighlight = (
  context: CanvasRenderingContext2D,
  appState: InteractiveCanvasAppState,
  elementsMap: ElementsMap,
) => {
  const { elementId, hoverPointIndex } = appState.selectedLinearElement!;
  if (
    appState.selectedLinearElement?.isEditing &&
    appState.selectedLinearElement?.selectedPointsIndices?.includes(
      hoverPointIndex,
    )
  ) {
    return;
  }
  if (appState.selectedLinearElement?.isDragging) {
    return;
  }
  const element = LinearElementEditor.getElement(elementId, elementsMap);

  if (!element) {
    return;
  }
  const point = LinearElementEditor.getPointAtIndexGlobalCoordinates(
    element,
    hoverPointIndex,
    elementsMap,
  );
  highlightPoint(point, context, appState);
};

/** draws the point marker in scene coordinates */
const highlightPoint = <Point extends LocalPoint | GlobalPoint>(
  point: Point,
  context: CanvasRenderingContext2D,
  appState: InteractiveCanvasAppState,
) => {
  context.save();
  context.translate(appState.scrollX, appState.scrollY);

  context.fillStyle = getThemedColor(
    "rgba(105, 101, 219, 0.4)",
    appState.theme,
  );

  fillCircle(
    context,
    point[0],
    point[1],
    LinearElementEditor.POINT_HANDLE_SIZE / appState.zoom.value,
    false,
  );

  context.restore();
};

const renderSingleLinearPoint = <Point extends GlobalPoint | LocalPoint>(
  context: CanvasRenderingContext2D,
  appState: InteractiveCanvasAppState,
  point: Point,
  radius: number,
  isSelected: boolean,
  isPhantomPoint: boolean,
  isOverlappingPoint: boolean,
) => {
  context.strokeStyle = getThemedColor("#5e5ad8", appState.theme);
  context.setLineDash([]);
  context.fillStyle = getThemedColor(
    "rgba(255, 255, 255, 0.9)",
    appState.theme,
  );
  if (isSelected) {
    context.fillStyle = getThemedColor(
      "rgba(134, 131, 226, 0.9)",
      appState.theme,
    );
  } else if (isPhantomPoint) {
    context.fillStyle = getThemedColor(
      "rgba(177, 151, 252, 0.7)",
      appState.theme,
    );
  }

  fillCircle(
    context,
    point[0],
    point[1],
    (isOverlappingPoint
      ? radius * (appState.selectedLinearElement?.isEditing ? 1.5 : 2)
      : radius) / appState.zoom.value,
    !isPhantomPoint,
    !isOverlappingPoint || isSelected,
  );
};

const renderBindingHighlightForBindableElement_simple = (
  context: CanvasRenderingContext2D,
  suggestedBinding: NonNullable<AppState["suggestedBinding"]>,
  elementsMap: ElementsMap,
  appState: InteractiveCanvasAppState,
  pointerCoords: GlobalPoint | null,
  angleLocked = false,
) => {
  const enclosingFrame =
    suggestedBinding.element.frameId &&
    elementsMap.get(suggestedBinding.element.frameId);
  if (enclosingFrame && isFrameLikeElement(enclosingFrame)) {
    context.translate(enclosingFrame.x, enclosingFrame.y);

    context.beginPath();

    if (FRAME_STYLE.radius && context.roundRect) {
      context.roundRect(
        -1,
        -1,
        enclosingFrame.width + 1,
        enclosingFrame.height + 1,
        FRAME_STYLE.radius / appState.zoom.value,
      );
    } else {
      context.rect(-1, -1, enclosingFrame.width + 1, enclosingFrame.height + 1);
    }

    context.clip();

    context.translate(-enclosingFrame.x, -enclosingFrame.y);
  }

  switch (suggestedBinding.element.type) {
    case "frame":
      context.save();

      context.translate(suggestedBinding.element.x, suggestedBinding.element.y);

      context.lineWidth = FRAME_STYLE.strokeWidth / appState.zoom.value;
      context.strokeStyle = `rgba(${BINDING_HIGHLIGHT_RGB[appState.theme]}, 1)`;

      if (FRAME_STYLE.radius && context.roundRect) {
        context.beginPath();
        context.roundRect(
          0,
          0,
          suggestedBinding.element.width,
          suggestedBinding.element.height,
          FRAME_STYLE.radius / appState.zoom.value,
        );
        context.stroke();
        context.closePath();
      } else {
        context.strokeRect(
          0,
          0,
          suggestedBinding.element.width,
          suggestedBinding.element.height,
        );
      }

      context.restore();
      break;
    default:
      context.save();

      const center = elementCenterPoint(suggestedBinding.element, elementsMap);

      context.translate(center[0], center[1]);
      context.rotate(suggestedBinding.element.angle as Radians);
      context.translate(-center[0], -center[1]);

      context.translate(suggestedBinding.element.x, suggestedBinding.element.y);

      context.lineWidth =
        clamp(1.75, suggestedBinding.element.strokeWidth, 4) /
        Math.max(0.25, appState.zoom.value);
      context.strokeStyle = `rgba(${BINDING_HIGHLIGHT_RGB[appState.theme]}, 1)`;

      switch (suggestedBinding.element.type) {
        case "ellipse":
          context.beginPath();
          context.ellipse(
            suggestedBinding.element.width / 2,
            suggestedBinding.element.height / 2,
            suggestedBinding.element.width / 2,
            suggestedBinding.element.height / 2,
            0,
            0,
            2 * Math.PI,
          );
          context.closePath();
          context.stroke();
          break;
        case "diamond":
          {
            const [segments, curves] = deconstructDiamondElement(
              suggestedBinding.element,
            );

            // Draw each line segment individually
            segments.forEach((segment) => {
              context.beginPath();
              context.moveTo(
                segment[0][0] - suggestedBinding.element.x,
                segment[0][1] - suggestedBinding.element.y,
              );
              context.lineTo(
                segment[1][0] - suggestedBinding.element.x,
                segment[1][1] - suggestedBinding.element.y,
              );
              context.stroke();
            });

            // Draw each curve individually (for rounded corners)
            curves.forEach((curve) => {
              const [start, control1, control2, end] = curve;
              context.beginPath();
              context.moveTo(
                start[0] - suggestedBinding.element.x,
                start[1] - suggestedBinding.element.y,
              );
              context.bezierCurveTo(
                control1[0] - suggestedBinding.element.x,
                control1[1] - suggestedBinding.element.y,
                control2[0] - suggestedBinding.element.x,
                control2[1] - suggestedBinding.element.y,
                end[0] - suggestedBinding.element.x,
                end[1] - suggestedBinding.element.y,
              );
              context.stroke();
            });
          }

          break;
        default:
          {
            const [segments, curves] = deconstructRectanguloidElement(
              suggestedBinding.element,
            );

            // Draw each line segment individually
            segments.forEach((segment) => {
              context.beginPath();
              context.moveTo(
                segment[0][0] - suggestedBinding.element.x,
                segment[0][1] - suggestedBinding.element.y,
              );
              context.lineTo(
                segment[1][0] - suggestedBinding.element.x,
                segment[1][1] - suggestedBinding.element.y,
              );
              context.stroke();
            });

            // Draw each curve individually (for rounded corners)
            curves.forEach((curve) => {
              const [start, control1, control2, end] = curve;
              context.beginPath();
              context.moveTo(
                start[0] - suggestedBinding.element.x,
                start[1] - suggestedBinding.element.y,
              );
              context.bezierCurveTo(
                control1[0] - suggestedBinding.element.x,
                control1[1] - suggestedBinding.element.y,
                control2[0] - suggestedBinding.element.x,
                control2[1] - suggestedBinding.element.y,
                end[0] - suggestedBinding.element.x,
                end[1] - suggestedBinding.element.y,
              );
              context.stroke();
            });
          }

          break;
      }

      context.restore();

      break;
  }

  // Draw midpoint indicators
  if (
    appState.isMidpointSnappingEnabled &&
    !appState.gridModeEnabled &&
    !angleLocked &&
    !suggestedBinding.inside &&
    (isFrameLikeElement(suggestedBinding.element) ||
      isBindableElement(suggestedBinding.element))
  ) {
    const linearElement = appState.selectedLinearElement;
    const arrow =
      linearElement?.elementId &&
      LinearElementEditor.getElement(linearElement.elementId, elementsMap);
    const isElbow =
      (arrow && isElbowArrow(arrow)) ||
      (appState.activeTool.type === "arrow" &&
        appState.currentItemArrowType === "elbow");
    const cursorIsInsideBindable =
      pointerCoords &&
      hitElementItself({
        point: pointerCoords,
        element: suggestedBinding.element,
        elementsMap,
        threshold: 0,
        overrideShouldTestInside: true,
      });

    // Simple arrows only snap to midpoints from outside the element
    if (!cursorIsInsideBindable || isElbow) {
      context.save();

      const midpointRadius = 4 / appState.zoom.value;
      const highlightedMidpoint = suggestedBinding.midPoint;
      const midpoints = getAllMidpoints(suggestedBinding.element, elementsMap);

      // Elbow arrows show all midpoints, simple arrows only the one closest to
      // the pointer, once the pointer gets near it
      let shownMidpoints = midpoints;
      if (!isElbow) {
        const threshold =
          maxBindingDistance_simple(appState.zoom) +
          suggestedBinding.element.strokeWidth / 2;
        const closest =
          pointerCoords &&
          midpoints.reduce((a, b) =>
            pointDistance(a, pointerCoords) <= pointDistance(b, pointerCoords)
              ? a
              : b,
          );
        shownMidpoints =
          closest && pointDistance(closest, pointerCoords) <= threshold * 2
            ? [closest]
            : [];
      }

      context.fillStyle = BINDING_MIDPOINT_COLOR[appState.theme];
      for (const midpoint of shownMidpoints) {
        if (highlightedMidpoint && pointsEqual(midpoint, highlightedMidpoint)) {
          continue;
        }
        context.beginPath();
        context.arc(midpoint[0], midpoint[1], midpointRadius, 0, 2 * Math.PI);
        context.fill();
      }

      if (highlightedMidpoint) {
        context.fillStyle = `rgba(${BINDING_HIGHLIGHT_RGB[appState.theme]}, 1)`;
        context.beginPath();
        context.arc(
          highlightedMidpoint[0],
          highlightedMidpoint[1],
          midpointRadius,
          0,
          2 * Math.PI,
        );
        context.fill();
      }

      context.restore();
    }
  }
};

const renderBindingHighlightForBindableElement_complex = (
  app: AppClassProperties,
  context: CanvasRenderingContext2D,
  element: ExcalidrawBindableElement,
  allElementsMap: NonDeletedSceneElementsMap,
  appState: InteractiveCanvasAppState,
  deltaTime: number,
  state?: { runtime: number },
) => {
  const countdownInProgress =
    app.state.bindMode === "orbit" && app.bindModeHandler !== null;

  const remainingTime =
    BIND_MODE_TIMEOUT -
    (state?.runtime ?? (countdownInProgress ? 0 : BIND_MODE_TIMEOUT));
  const opacity = clamp((1 / BIND_MODE_TIMEOUT) * remainingTime, 0.0001, 1);
  const offset = element.strokeWidth / 2;

  const enclosingFrame = element.frameId && allElementsMap.get(element.frameId);
  if (enclosingFrame && isFrameLikeElement(enclosingFrame)) {
    context.translate(enclosingFrame.x, enclosingFrame.y);

    context.beginPath();

    if (FRAME_STYLE.radius && context.roundRect) {
      context.roundRect(
        -1,
        -1,
        enclosingFrame.width + 1,
        enclosingFrame.height + 1,
        FRAME_STYLE.radius / appState.zoom.value,
      );
    } else {
      context.rect(-1, -1, enclosingFrame.width + 1, enclosingFrame.height + 1);
    }

    context.clip();

    context.translate(-enclosingFrame.x, -enclosingFrame.y);
  }

  switch (element.type) {
    case "frame":
      context.save();

      context.translate(element.x, element.y);

      context.lineWidth = FRAME_STYLE.strokeWidth / appState.zoom.value;
      context.strokeStyle = `rgba(${
        BINDING_HIGHLIGHT_RGB[appState.theme]
      }, ${opacity})`;

      if (FRAME_STYLE.radius && context.roundRect) {
        context.beginPath();
        context.roundRect(
          0,
          0,
          element.width,
          element.height,
          FRAME_STYLE.radius / appState.zoom.value,
        );
        context.stroke();
        context.closePath();
      } else {
        context.strokeRect(0, 0, element.width, element.height);
      }

      context.restore();
      break;
    default:
      context.save();

      const center = elementCenterPoint(element, allElementsMap);
      const cx = center[0] + appState.scrollX;
      const cy = center[1] + appState.scrollY;

      context.translate(cx, cy);
      context.rotate(element.angle as Radians);
      context.translate(-cx, -cy);

      context.translate(
        element.x + appState.scrollX - offset,
        element.y + appState.scrollY - offset,
      );

      context.lineWidth =
        clamp(2.5, element.strokeWidth * 1.75, 4) /
        Math.max(0.25, appState.zoom.value);
      context.strokeStyle = `rgba(${BINDING_HIGHLIGHT_RGB[appState.theme]}, ${
        opacity / 2
      })`;

      switch (element.type) {
        case "ellipse":
          context.beginPath();
          context.ellipse(
            (element.width + offset * 2) / 2,
            (element.height + offset * 2) / 2,
            (element.width + offset * 2) / 2,
            (element.height + offset * 2) / 2,
            0,
            0,
            2 * Math.PI,
          );
          context.closePath();
          context.stroke();
          break;
        case "diamond":
          {
            const [segments, curves] = deconstructDiamondElement(
              element,
              offset,
            );

            // Draw each line segment individually
            segments.forEach((segment) => {
              context.beginPath();
              context.moveTo(
                segment[0][0] - element.x + offset,
                segment[0][1] - element.y + offset,
              );
              context.lineTo(
                segment[1][0] - element.x + offset,
                segment[1][1] - element.y + offset,
              );
              context.stroke();
            });

            // Draw each curve individually (for rounded corners)
            curves.forEach((curve) => {
              const [start, control1, control2, end] = curve;
              context.beginPath();
              context.moveTo(
                start[0] - element.x + offset,
                start[1] - element.y + offset,
              );
              context.bezierCurveTo(
                control1[0] - element.x + offset,
                control1[1] - element.y + offset,
                control2[0] - element.x + offset,
                control2[1] - element.y + offset,
                end[0] - element.x + offset,
                end[1] - element.y + offset,
              );
              context.stroke();
            });
          }

          break;
        default:
          {
            const [segments, curves] = deconstructRectanguloidElement(
              element,
              offset,
            );

            // Draw each line segment individually
            segments.forEach((segment) => {
              context.beginPath();
              context.moveTo(
                segment[0][0] - element.x + offset,
                segment[0][1] - element.y + offset,
              );
              context.lineTo(
                segment[1][0] - element.x + offset,
                segment[1][1] - element.y + offset,
              );
              context.stroke();
            });

            // Draw each curve individually (for rounded corners)
            curves.forEach((curve) => {
              const [start, control1, control2, end] = curve;
              context.beginPath();
              context.moveTo(
                start[0] - element.x + offset,
                start[1] - element.y + offset,
              );
              context.bezierCurveTo(
                control1[0] - element.x + offset,
                control1[1] - element.y + offset,
                control2[0] - element.x + offset,
                control2[1] - element.y + offset,
                end[0] - element.x + offset,
                end[1] - element.y + offset,
              );
              context.stroke();
            });
          }

          break;
      }

      context.restore();

      break;
  }

  // Middle indicator is not rendered after it expired
  if (!countdownInProgress || (state?.runtime ?? 0) > BIND_MODE_TIMEOUT) {
    return;
  }

  const radius = 0.5 * (Math.min(element.width, element.height) / 2);

  // Draw center snap area
  if (!isFrameLikeElement(element)) {
    context.save();
    context.translate(
      element.x + appState.scrollX,
      element.y + appState.scrollY,
    );

    const PROGRESS_RATIO = (1 / BIND_MODE_TIMEOUT) * remainingTime;

    context.strokeStyle = getThemedColor("rgba(0, 0, 0, 0.2)", appState.theme);
    context.lineWidth = 1 / appState.zoom.value;
    context.setLineDash([4 / appState.zoom.value, 4 / appState.zoom.value]);
    context.lineDashOffset = (-PROGRESS_RATIO * 10) / appState.zoom.value;

    context.beginPath();
    context.ellipse(
      element.width / 2,
      element.height / 2,
      radius,
      radius,
      0,
      0,
      2 * Math.PI,
    );
    context.stroke();

    // context.strokeStyle = "transparent";
    context.fillStyle = getThemedColor("rgba(0, 0, 0, 0.04)", appState.theme);
    context.beginPath();
    context.ellipse(
      element.width / 2,
      element.height / 2,
      radius * (1 - opacity),
      radius * (1 - opacity),
      0,
      0,
      2 * Math.PI,
    );

    context.fill();

    context.restore();

    if (
      appState.isMidpointSnappingEnabled &&
      !appState.gridModeEnabled &&
      (!app.lastPointerMoveEvent ||
        !shouldRotateWithDiscreteAngle(app.lastPointerMoveEvent))
    ) {
      // Draw midpoint indicators
      context.save();
      context.translate(
        element.x + appState.scrollX,
        element.y + appState.scrollY,
      );

      const midpointRadius = 5 / appState.zoom.value;
      const cutoutPadding = 5 / appState.zoom.value;
      const cutoutRadius = midpointRadius + cutoutPadding;

      let midpoints;
      if (element.type === "diamond") {
        const [, curves] = deconstructDiamondElement(element);
        const center = elementCenterPoint(element, allElementsMap);

        midpoints = curves.map((curve) => {
          const point = bezierEquation(curve, 0.5);
          const rotatedPoint = pointRotateRads(point, center, element.angle);
          return {
            x: rotatedPoint[0] - element.x,
            y: rotatedPoint[1] - element.y,
          };
        });
      } else {
        const center = elementCenterPoint(element, allElementsMap);
        const basePoints = [
          { x: element.width / 2, y: 0 }, // TOP
          { x: element.width, y: element.height / 2 }, // RIGHT
          { x: element.width / 2, y: element.height }, // BOTTOM
          { x: 0, y: element.height / 2 }, // LEFT
        ];
        midpoints = basePoints.map((point) => {
          const globalPoint = pointFrom<GlobalPoint>(
            point.x + element.x,
            point.y + element.y,
          );
          const rotatedPoint = pointRotateRads(
            globalPoint,
            center,
            element.angle,
          );
          return {
            x: rotatedPoint[0] - element.x,
            y: rotatedPoint[1] - element.y,
          };
        });
      }

      // Clear cutouts around midpoints
      midpoints.forEach((midpoint) => {
        context.clearRect(
          midpoint.x - cutoutRadius,
          midpoint.y - cutoutRadius,
          cutoutRadius * 2,
          cutoutRadius * 2,
        );
      });

      context.fillStyle = `rgba(${
        BINDING_HIGHLIGHT_RGB[appState.theme]
      }, ${opacity})`;

      midpoints.forEach((midpoint) => {
        context.beginPath();
        context.arc(midpoint.x, midpoint.y, midpointRadius, 0, 2 * Math.PI);
        context.fill();
      });

      context.restore();
    }
  }

  return {
    runtime: (state?.runtime ?? 0) + deltaTime,
  };
};

const renderBindingHighlightForBindableElement = (
  app: AppClassProperties,
  context: CanvasRenderingContext2D,
  suggestedBinding: AppState["suggestedBinding"],
  allElementsMap: NonDeletedSceneElementsMap,
  appState: InteractiveCanvasAppState,
  deltaTime: number,
  state?: { runtime: number },
) => {
  if (suggestedBinding === null) {
    return;
  }

  if (getFeatureFlag("COMPLEX_BINDINGS")) {
    return renderBindingHighlightForBindableElement_complex(
      app,
      context,
      suggestedBinding.element,
      allElementsMap,
      appState,
      deltaTime,
      state,
    );
  }

  context.save();
  context.translate(appState.scrollX, appState.scrollY);
  const pointerCoords = app.lastPointerMoveCoords
    ? pointFrom<GlobalPoint>(
        app.lastPointerMoveCoords.x,
        app.lastPointerMoveCoords.y,
      )
    : null;
  const angleLocked =
    !!app.lastPointerMoveEvent &&
    shouldRotateWithDiscreteAngle(app.lastPointerMoveEvent);
  renderBindingHighlightForBindableElement_simple(
    context,
    suggestedBinding,
    allElementsMap,
    appState,
    pointerCoords,
    angleLocked,
  );
  context.restore();
};

type ElementSelectionBorder = {
  angle: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  selectionColors: string[];
  dashed?: boolean;
  cx: number;
  cy: number;
  activeEmbeddable: boolean;
  padding?: number;
  /** MyOC: this client's solid border of an element that is not active
   * (embeddable) or cropped: it takes the selection style */
  styled?: boolean;
};

const renderSelectionBorder = (
  context: CanvasRenderingContext2D,
  appState: InteractiveCanvasAppState,
  elementProperties: ElementSelectionBorder,
  selectionStyle?: SelectionStyle,
) => {
  const {
    angle,
    x1,
    y1,
    x2,
    y2,
    selectionColors,
    cx,
    cy,
    dashed,
    activeEmbeddable,
    styled,
  } = elementProperties;
  const elementWidth = x2 - x1;
  const elementHeight = y2 - y1;

  const padding =
    elementProperties.padding ?? DEFAULT_TRANSFORM_HANDLE_SPACING * 2;

  // MyOC: a set offset puts the outline's inner edge `offset` px from the
  // box; with no offset the outline stays centred on the padding as before
  const style = styled ? selectionStyle : undefined;
  const outlineWidth = activeEmbeddable ? 4 : style?.width ?? 1;
  const linePadding =
    (style?.offset !== undefined ? style.offset + outlineWidth / 2 : padding) /
    appState.zoom.value;
  const lineWidth = 8 / appState.zoom.value;
  const spaceWidth = 4 / appState.zoom.value;

  context.save();
  context.translate(appState.scrollX, appState.scrollY);

  // MyOC: the ring fills the gap from the box outward, under the outline
  if (style?.ring) {
    const ringPadding = style.ring.width / 2 / appState.zoom.value;
    context.lineWidth = style.ring.width / appState.zoom.value;
    context.strokeStyle = style.ring.color;
    strokeRectWithRotation_simple(
      context,
      x1 - ringPadding,
      y1 - ringPadding,
      elementWidth + ringPadding * 2,
      elementHeight + ringPadding * 2,
      cx,
      cy,
      angle,
    );
  }

  context.lineWidth = outlineWidth / appState.zoom.value;

  const count = selectionColors.length;
  for (let index = 0; index < count; ++index) {
    context.strokeStyle = selectionColors[index];
    if (dashed) {
      context.setLineDash([
        lineWidth,
        spaceWidth + (lineWidth + spaceWidth) * (count - 1),
      ]);
    }
    context.lineDashOffset = (lineWidth + spaceWidth) * index;
    strokeRectWithRotation_simple(
      context,
      x1 - linePadding,
      y1 - linePadding,
      elementWidth + linePadding * 2,
      elementHeight + linePadding * 2,
      cx,
      cy,
      angle,
    );
  }
  context.restore();
};

const renderFrameHighlight = (
  context: CanvasRenderingContext2D,
  appState: InteractiveCanvasAppState,
  frame: NonDeleted<ExcalidrawFrameLikeElement>,
  elementsMap: ElementsMap,
) => {
  const [x1, y1, x2, y2] = getElementAbsoluteCoords(frame, elementsMap);
  const width = x2 - x1;
  const height = y2 - y1;

  context.strokeStyle = getThemedColor("rgb(0,118,255)", appState.theme);
  context.lineWidth = FRAME_STYLE.strokeWidth / appState.zoom.value;

  context.save();
  context.translate(appState.scrollX, appState.scrollY);
  strokeRectWithRotation_simple(
    context,
    x1,
    y1,
    width,
    height,
    x1 + width / 2,
    y1 + height / 2,
    frame.angle,
    false,
    FRAME_STYLE.radius / appState.zoom.value,
  );
  context.restore();
};

const renderElementsBoxHighlight = (
  context: CanvasRenderingContext2D,
  appState: InteractiveCanvasAppState,
  elements: readonly NonDeletedExcalidrawElement[],
  config?: { colors?: string[]; dashed?: boolean },
) => {
  const {
    colors = [getThemedColor("rgb(0,118,255)", appState.theme)],
    dashed = false,
  } = config || {};
  const individualElements = elements.filter(
    (element) => element.groupIds.length === 0,
  );

  const elementsInGroups = elements.filter(
    (element) => element.groupIds.length > 0,
  );

  const getSelectionFromElements = (elements: ExcalidrawElement[]) => {
    const [x1, y1, x2, y2] = getCommonBounds(elements);
    return {
      angle: 0,
      x1,
      x2,
      y1,
      y2,
      selectionColors: colors,
      dashed,
      cx: x1 + (x2 - x1) / 2,
      cy: y1 + (y2 - y1) / 2,
      activeEmbeddable: false,
    };
  };

  const getSelectionForGroupId = (groupId: GroupId) => {
    const groupElements = getElementsInGroup(elements, groupId);
    return getSelectionFromElements(groupElements);
  };

  Object.entries(selectGroupsFromGivenElements(elementsInGroups, appState))
    .filter(([id, isSelected]) => isSelected)
    .map(([id, isSelected]) => id)
    .map((groupId) => getSelectionForGroupId(groupId))
    .concat(
      individualElements.map((element) => getSelectionFromElements([element])),
    )
    .forEach((selection) =>
      renderSelectionBorder(context, appState, selection),
    );
};

const renderLinearPointHandles = (
  context: CanvasRenderingContext2D,
  appState: InteractiveCanvasAppState,
  element: NonDeleted<ExcalidrawLinearElement>,
  elementsMap: RenderableElementsMap,
) => {
  if (!appState.selectedLinearElement) {
    return;
  }
  context.save();
  context.translate(appState.scrollX, appState.scrollY);
  context.lineWidth = 1 / appState.zoom.value;
  const points: GlobalPoint[] = LinearElementEditor.getPointsGlobalCoordinates(
    element,
    elementsMap,
  );

  const { POINT_HANDLE_SIZE } = LinearElementEditor;
  const radius = appState.selectedLinearElement?.isEditing
    ? POINT_HANDLE_SIZE
    : POINT_HANDLE_SIZE / 2;

  const _isElbowArrow = isElbowArrow(element);
  const _isLineElement = isLineElement(element);

  points.forEach((point, idx) => {
    if (_isElbowArrow && idx !== 0 && idx !== points.length - 1) {
      return;
    }

    const isOverlappingPoint =
      idx > 0 &&
      (idx !== points.length - 1 || !_isLineElement || !element.polygon) &&
      pointsEqual(
        point,
        idx === points.length - 1 ? points[0] : points[idx - 1],
        2 / appState.zoom.value,
      );

    let isSelected =
      !!appState.selectedLinearElement?.isEditing &&
      !!appState.selectedLinearElement?.selectedPointsIndices?.includes(idx);
    // when element is a polygon, highlight the last point as well if first
    // point is selected since they overlap and the last point tends to be
    // rendered on top
    if (
      _isLineElement &&
      element.polygon &&
      !isSelected &&
      idx === element.points.length - 1 &&
      !!appState.selectedLinearElement?.isEditing &&
      !!appState.selectedLinearElement?.selectedPointsIndices?.includes(0)
    ) {
      isSelected = true;
    }

    renderSingleLinearPoint(
      context,
      appState,
      point,
      radius,
      isSelected,
      false,
      isOverlappingPoint,
    );
  });

  // Rendering segment mid points
  if (isElbowArrow(element)) {
    const fixedSegments =
      element.fixedSegments?.map((segment) => segment.index) || [];
    points.slice(0, -1).forEach((p, idx) => {
      if (
        !LinearElementEditor.isSegmentTooShort(
          element,
          points[idx + 1],
          points[idx],
          idx,
          appState.zoom,
          elementsMap,
        )
      ) {
        renderSingleLinearPoint(
          context,
          appState,
          pointFrom<GlobalPoint>(
            (p[0] + points[idx + 1][0]) / 2,
            (p[1] + points[idx + 1][1]) / 2,
          ),
          POINT_HANDLE_SIZE / 2,
          false,
          !fixedSegments.includes(idx + 1),
          false,
        );
      }
    });
  } else {
    const midPoints = LinearElementEditor.getEditorMidPoints(
      element,
      elementsMap,
      appState,
    ).filter(
      (midPoint, idx, midPoints): midPoint is GlobalPoint =>
        midPoint !== null &&
        !(isElbowArrow(element) && (idx === 0 || idx === midPoints.length - 1)),
    );

    midPoints.forEach((segmentMidPoint) => {
      if (appState.selectedLinearElement?.isEditing || points.length === 2) {
        renderSingleLinearPoint(
          context,
          appState,
          segmentMidPoint,
          POINT_HANDLE_SIZE / 2,
          false,
          true,
          false,
        );
      }
    });
  }

  context.restore();
};

const renderFocusPointConnectionLine = (
  context: CanvasRenderingContext2D,
  appState: InteractiveCanvasAppState,
  fromPoint: GlobalPoint,
  toPoint: GlobalPoint,
) => {
  context.save();
  context.translate(appState.scrollX, appState.scrollY);

  context.strokeStyle = getThemedColor(
    "rgba(134, 131, 226, 0.6)",
    appState.theme,
  );
  context.lineWidth = 1 / appState.zoom.value;
  context.setLineDash([4 / appState.zoom.value, 4 / appState.zoom.value]);

  context.beginPath();
  context.moveTo(fromPoint[0], fromPoint[1]);
  context.lineTo(toPoint[0], toPoint[1]);
  context.stroke();

  context.restore();
};

const renderFocusPointCicle = (
  context: CanvasRenderingContext2D,
  appState: InteractiveCanvasAppState,
  point: GlobalPoint,
  radius: number,
  isHovered: boolean,
) => {
  context.save();
  context.translate(appState.scrollX, appState.scrollY);
  context.strokeStyle = getThemedColor(
    "rgba(134, 131, 226, 0.6)",
    appState.theme,
  );
  context.lineWidth = 1 / appState.zoom.value;
  context.setLineDash([]);
  context.fillStyle = getThemedColor(
    isHovered ? "rgba(134, 131, 226, 0.9)" : "rgba(255, 255, 255, 0.9)",
    appState.theme,
  );

  fillCircle(
    context,
    point[0],
    point[1],
    radius / appState.zoom.value,
    true,
    true,
  );
  context.restore();
};

const renderFocusPointIndicator = ({
  arrow,
  appState,
  type,
  context,
  elementsMap,
}: {
  arrow: NonDeleted<ExcalidrawArrowElement>;
  appState: InteractiveCanvasAppState;
  context: CanvasRenderingContext2D;
  elementsMap: NonDeletedSceneElementsMap;
  type: "start" | "end";
}) => {
  const binding = type === "start" ? arrow.startBinding : arrow.endBinding;
  const bindableElement =
    binding?.elementId && elementsMap.get(binding.elementId);

  if (
    !bindableElement ||
    !isBindableElement(bindableElement) ||
    bindableElement.isDeleted
  ) {
    return;
  }

  const focusPoint = getGlobalFixedPointForBindableElement(
    binding.fixedPoint,
    bindableElement,
    elementsMap,
  );

  // Only render if focus point is within the bindable element
  if (
    !isFocusPointVisible(
      focusPoint,
      arrow,
      bindableElement,
      elementsMap,
      appState,
      type,
    )
  ) {
    return;
  }

  const linearState = appState.selectedLinearElement;
  const isDragging = !!linearState?.isDragging;
  const pointIndex = type === "start" ? 0 : arrow.points.length - 1;
  const pointSelected =
    !!linearState?.selectedPointsIndices?.includes(pointIndex);

  // render focus point highlight
  // ----------------------------

  if (
    linearState?.hoveredFocusPointBinding === type &&
    !linearState.draggedFocusPointBinding
  ) {
    highlightPoint(focusPoint, context, appState);
  }

  // render focus point
  // ----------------------------

  if (!(pointSelected && isDragging)) {
    const focusPoint = getGlobalFixedPointForBindableElement(
      binding.fixedPoint,
      bindableElement,
      elementsMap,
    );

    const isHovered = linearState?.hoveredFocusPointBinding === type;

    // Render dashed line from arrow start point to focus point
    const arrowPoint = LinearElementEditor.getPointAtIndexGlobalCoordinates(
      arrow,
      pointIndex,
      elementsMap,
    );

    renderFocusPointConnectionLine(context, appState, arrowPoint, focusPoint);

    renderFocusPointCicle(
      context,
      appState,
      focusPoint,
      FOCUS_POINT_SIZE / 1.5,
      isHovered,
    );
  }
};

const renderTransformHandles = (
  context: CanvasRenderingContext2D,
  renderConfig: InteractiveCanvasRenderConfig,
  appState: InteractiveCanvasAppState,
  transformHandles: TransformHandles,
  angle: number,
): void => {
  Object.keys(transformHandles).forEach((key) => {
    const transformHandle = transformHandles[key as TransformHandleType];
    if (transformHandle !== undefined) {
      const [x, y, width, height] = transformHandle;

      context.save();
      context.lineWidth = 1 / appState.zoom.value;
      if (renderConfig.selectionColor) {
        context.strokeStyle = renderConfig.selectionColor;
      }
      if (key === "rotation") {
        fillCircle(context, x + width / 2, y + height / 2, width / 2, true);
        // prefer round corners if roundRect API is available
      } else if (context.roundRect) {
        context.beginPath();
        context.roundRect(x, y, width, height, 2 / appState.zoom.value);
        context.fill();
        context.stroke();
      } else {
        strokeRectWithRotation_simple(
          context,
          x,
          y,
          width,
          height,
          x + width / 2,
          y + height / 2,
          angle,
          true, // fill before stroke
        );
      }
      context.restore();
    }
  });
};

const renderCropHandles = (
  context: CanvasRenderingContext2D,
  renderConfig: InteractiveCanvasRenderConfig,
  appState: InteractiveCanvasAppState,
  croppingElement: ExcalidrawImageElement,
  elementsMap: ElementsMap,
): void => {
  const [x1, y1, , , cx, cy] = getElementAbsoluteCoords(
    croppingElement,
    elementsMap,
  );

  const LINE_WIDTH = 3;
  const LINE_LENGTH = 20;

  const ZOOMED_LINE_WIDTH = LINE_WIDTH / appState.zoom.value;
  const ZOOMED_HALF_LINE_WIDTH = ZOOMED_LINE_WIDTH / 2;

  const HALF_WIDTH = cx - x1 + ZOOMED_LINE_WIDTH;
  const HALF_HEIGHT = cy - y1 + ZOOMED_LINE_WIDTH;

  const HORIZONTAL_LINE_LENGTH = Math.min(
    LINE_LENGTH / appState.zoom.value,
    HALF_WIDTH,
  );
  const VERTICAL_LINE_LENGTH = Math.min(
    LINE_LENGTH / appState.zoom.value,
    HALF_HEIGHT,
  );

  context.save();
  context.fillStyle = renderConfig.selectionColor;
  context.strokeStyle = renderConfig.selectionColor;
  context.lineWidth = ZOOMED_LINE_WIDTH;

  const handles: Array<
    [
      [number, number],
      [number, number],
      [number, number],
      [number, number],
      [number, number],
    ]
  > = [
    [
      // x, y
      [-HALF_WIDTH, -HALF_HEIGHT],
      // horizontal line: first start and to
      [0, ZOOMED_HALF_LINE_WIDTH],
      [HORIZONTAL_LINE_LENGTH, ZOOMED_HALF_LINE_WIDTH],
      // vertical line: second  start and to
      [ZOOMED_HALF_LINE_WIDTH, 0],
      [ZOOMED_HALF_LINE_WIDTH, VERTICAL_LINE_LENGTH],
    ],
    [
      [HALF_WIDTH - ZOOMED_HALF_LINE_WIDTH, -HALF_HEIGHT],
      [ZOOMED_HALF_LINE_WIDTH, ZOOMED_HALF_LINE_WIDTH],
      [
        -HORIZONTAL_LINE_LENGTH + ZOOMED_HALF_LINE_WIDTH,
        ZOOMED_HALF_LINE_WIDTH,
      ],
      [0, 0],
      [0, VERTICAL_LINE_LENGTH],
    ],
    [
      [-HALF_WIDTH, HALF_HEIGHT],
      [0, -ZOOMED_HALF_LINE_WIDTH],
      [HORIZONTAL_LINE_LENGTH, -ZOOMED_HALF_LINE_WIDTH],
      [ZOOMED_HALF_LINE_WIDTH, 0],
      [ZOOMED_HALF_LINE_WIDTH, -VERTICAL_LINE_LENGTH],
    ],
    [
      [HALF_WIDTH - ZOOMED_HALF_LINE_WIDTH, HALF_HEIGHT],
      [ZOOMED_HALF_LINE_WIDTH, -ZOOMED_HALF_LINE_WIDTH],
      [
        -HORIZONTAL_LINE_LENGTH + ZOOMED_HALF_LINE_WIDTH,
        -ZOOMED_HALF_LINE_WIDTH,
      ],
      [0, 0],
      [0, -VERTICAL_LINE_LENGTH],
    ],
  ];

  handles.forEach((handle) => {
    const [[x, y], [x1s, y1s], [x1t, y1t], [x2s, y2s], [x2t, y2t]] = handle;

    context.save();
    context.translate(cx, cy);
    context.rotate(croppingElement.angle);

    context.beginPath();
    context.moveTo(x + x1s, y + y1s);
    context.lineTo(x + x1t, y + y1t);
    context.stroke();

    context.beginPath();
    context.moveTo(x + x2s, y + y2s);
    context.lineTo(x + x2t, y + y2t);
    context.stroke();
    context.restore();
  });

  context.restore();
};

const renderTextBox = (
  text: ExcalidrawTextElement,
  context: CanvasRenderingContext2D,
  appState: InteractiveCanvasAppState,
  selectionColor: InteractiveCanvasRenderConfig["selectionColor"],
) => {
  context.save();
  const padding = getTextBoxPadding(appState.zoom.value);
  const width = text.width + padding * 2;
  const height = text.height + padding * 2;
  const cx = text.x + text.width / 2;
  const cy = text.y + text.height / 2;
  const shiftX = -(text.width / 2 + padding);
  const shiftY = -(text.height / 2 + padding);
  context.translate(cx + appState.scrollX, cy + appState.scrollY);
  context.rotate(text.angle);
  context.lineWidth = 1 / appState.zoom.value;
  context.strokeStyle = selectionColor;
  context.globalAlpha = 0.5;
  context.setLineDash([6 / appState.zoom.value, 4 / appState.zoom.value]);
  context.strokeRect(shiftX, shiftY, width, height);
  context.restore();
};

/**
 * The text tool's hover affordance — what a click would act on (see
 * `AppTextTool`): a dashed box around the text it would edit, the binding
 * outline around the empty container it would label, or a point on the arrow
 * anchor (free endpoint / midpoint label) it would attach text to.
 *
 * Purely presentational: `AppTextTool` keeps the state current at every event
 * that can change it. The element lookup only guards against the element
 * vanishing through channels no local event covers, e.g. a collaborator
 * deleting it.
 */
const renderTextToolHover = (
  app: AppClassProperties,
  context: CanvasRenderingContext2D,
  appState: InteractiveCanvasAppState,
  elementsMap: NonDeletedSceneElementsMap,
  selectionColor: InteractiveCanvasRenderConfig["selectionColor"],
) => {
  const hover = appState.textToolHover!;
  const element = elementsMap.get(hover.elementId);
  if (!element || element.isDeleted) {
    return;
  }
  switch (hover.type) {
    case "text": {
      if (isTextElement(element)) {
        // the same subtle box as around a wrapped text being edited; a
        // label's stored coords can be stale, so derive them
        renderTextBox(
          getTextElementWithAccuratePosition(element, elementsMap),
          context,
          appState,
          selectionColor,
        );
      }
      return;
    }
    case "container": {
      if (isBindableElement(element)) {
        // the outline arrow binding shows, minus its animation and its
        // `isBindingEnabled` gate: the resolved target already accounts for
        // the modifier, independently of the arrow-binding preference
        context.save();
        context.translate(appState.scrollX, appState.scrollY);
        renderBindingHighlightForBindableElement_simple(
          context,
          { element },
          elementsMap,
          appState,
          app.lastPointerMoveCoords
            ? pointFrom<GlobalPoint>(
                app.lastPointerMoveCoords.x,
                app.lastPointerMoveCoords.y,
              )
            : null,
        );
        context.restore();
      }
      return;
    }
    case "arrow": {
      if (isArrowElement(element)) {
        const point =
          hover.anchor === "label"
            ? LinearElementEditor.getBoundTextElementCenter(
                element,
                elementsMap,
              )
            : LinearElementEditor.getPointAtIndexGlobalCoordinates(
                element,
                hover.anchor === "start" ? 0 : -1,
                elementsMap,
              );
        highlightPoint(point, context, appState);
      }
    }
  }
};

const renderResetAutoResizeHandle = (
  text: ExcalidrawTextElement,
  context: CanvasRenderingContext2D,
  appState: InteractiveCanvasAppState,
  selectionColor: InteractiveCanvasRenderConfig["selectionColor"],
  formFactor: EditorInterface["formFactor"],
) => {
  const autoResizeHandle = getTextAutoResizeHandle(
    text,
    appState.zoom.value,
    formFactor,
  );

  if (!autoResizeHandle) {
    return;
  }

  context.save();
  context.globalAlpha = 0.5;
  context.lineWidth = 1.5 / appState.zoom.value;
  context.lineCap = "round";
  context.strokeStyle = selectionColor;
  context.beginPath();
  context.moveTo(
    autoResizeHandle.start[0] + appState.scrollX,
    autoResizeHandle.start[1] + appState.scrollY,
  );
  context.lineTo(
    autoResizeHandle.end[0] + appState.scrollX,
    autoResizeHandle.end[1] + appState.scrollY,
  );
  context.stroke();
  context.restore();
};

const renderImageStatusOverlays = (
  context: CanvasRenderingContext2D,
  visibleElements: readonly NonDeletedExcalidrawElement[],
  elementsMap: RenderableElementsMap,
  app: AppClassProperties,
  appState: InteractiveCanvasAppState,
  selectionColor: InteractiveCanvasRenderConfig["selectionColor"],
) => {
  // the overlays are drawn on the interactive canvas, above every element,
  // so each one is clipped against the opaque elements stacked above its
  // image (lazily collected, only once an image actually has an overlay)
  let occluders: ImageOverlayOccluder[] | null = null;

  for (let index = 0; index < visibleElements.length; index++) {
    const element = visibleElements[index];
    if (!isImageElement(element) || !element.fileId) {
      continue;
    }

    const imageStatus = app.imageStatus.get(element.fileId);
    const hasError = !!imageStatus?.downloadError;
    const progress = hasError
      ? undefined
      : app.imageLoadingProgress.get(element.fileId);
    const uploadProgress = imageStatus?.uploadProgress;

    if (!hasError && progress === undefined && !uploadProgress) {
      continue;
    }

    occluders ??= getImageOverlayOccluders(visibleElements, elementsMap);

    context.save();
    clipOutOccludersAbove(
      context,
      element,
      index,
      occluders,
      elementsMap,
      appState,
    );

    if (hasError) {
      const icon = getImageStatusOverlayPosition(
        element,
        elementsMap,
        appState,
        "center",
      );
      if (icon) {
        renderImageErrorIcon(
          context,
          icon.centerX + appState.scrollX,
          icon.centerY + appState.scrollY,
          icon.radius,
          appState,
          imageStatus?.downloadError ?? undefined,
        );
      }
    } else if (progress !== undefined) {
      const icon = getImageStatusOverlayPosition(
        element,
        elementsMap,
        appState,
        "center",
      );
      if (icon) {
        renderImageProgressCircle(
          context,
          icon.centerX + appState.scrollX,
          icon.centerY + appState.scrollY,
          icon.radius,
          icon.lineWidth,
          progress,
          appState,
          selectionColor,
        );
      }
    }

    if (uploadProgress) {
      const icon = getImageStatusOverlayPosition(
        element,
        elementsMap,
        appState,
        "top-right",
      );
      if (icon) {
        renderImageUploadStatusIcon(
          context,
          icon.centerX + appState.scrollX,
          icon.centerY + appState.scrollY,
          icon.radius,
          icon.lineWidth,
          uploadProgress,
          appState,
          selectionColor,
        );
      }
    }

    context.restore();
  }
};

type ImageOverlayOccluder = {
  element: NonDeletedExcalidrawElement;
  /** z-index within the visible elements */
  index: number;
  bounds: readonly [number, number, number, number];
};

/** Elements that hide what lies below them: opaque images and solid shapes. */
const isImageOverlayOccluder = (element: NonDeletedExcalidrawElement) => {
  if (element.opacity < 100) {
    return false;
  }
  if (isImageElement(element)) {
    return true;
  }
  return (
    (element.type === "rectangle" ||
      element.type === "diamond" ||
      element.type === "ellipse") &&
    element.fillStyle === "solid" &&
    !isTransparent(element.backgroundColor)
  );
};

/**
 * Whether the element hides the status overlays of the images below it at the
 * scene point. Same shapes as `traceOccluderOutline`, so that an overlay takes
 * clicks only where it is visible.
 */
export const isImageOverlayOccludedAtPoint = (
  element: NonDeletedExcalidrawElement,
  elementsMap: ElementsMap,
  scenePointer: { x: number; y: number },
) => {
  if (!isImageOverlayOccluder(element)) {
    return false;
  }
  const [x1, y1, x2, y2, cx, cy] = getElementAbsoluteCoords(
    element,
    elementsMap,
  );
  const [x, y] = pointRotateRads(
    pointFrom<GlobalPoint>(scenePointer.x, scenePointer.y),
    pointFrom<GlobalPoint>(cx, cy),
    -element.angle as Radians,
  );
  // distance from the center, where 1 is the edge of the bounding box
  const dx = Math.abs(x - cx) / ((x2 - x1) / 2);
  const dy = Math.abs(y - cy) / ((y2 - y1) / 2);

  switch (element.type) {
    case "ellipse":
      return dx * dx + dy * dy <= 1;
    case "diamond":
      return dx + dy <= 1;
    default:
      return dx <= 1 && dy <= 1;
  }
};

export const getImageOverlayOccluders = (
  visibleElements: readonly NonDeletedExcalidrawElement[],
  elementsMap: ElementsMap,
): ImageOverlayOccluder[] => {
  const occluders: ImageOverlayOccluder[] = [];
  visibleElements.forEach((element, index) => {
    if (isImageOverlayOccluder(element)) {
      occluders.push({
        element,
        index,
        bounds: getElementBounds(element, elementsMap),
      });
    }
  });
  return occluders;
};

/** Traces the element's outline (with scroll applied) as a closed subpath. */
const traceOccluderOutline = (
  context: CanvasRenderingContext2D,
  element: NonDeletedExcalidrawElement,
  elementsMap: ElementsMap,
  appState: InteractiveCanvasAppState,
) => {
  const [x1, y1, x2, y2, cx, cy] = getElementAbsoluteCoords(
    element,
    elementsMap,
  );
  const center = pointFrom<GlobalPoint>(cx, cy);

  if (element.type === "ellipse") {
    context.moveTo(
      cx + appState.scrollX + ((x2 - x1) / 2) * Math.cos(element.angle),
      cy + appState.scrollY + ((x2 - x1) / 2) * Math.sin(element.angle),
    );
    context.ellipse(
      cx + appState.scrollX,
      cy + appState.scrollY,
      (x2 - x1) / 2,
      (y2 - y1) / 2,
      element.angle,
      0,
      Math.PI * 2,
    );
    context.closePath();
    return;
  }

  const corners =
    element.type === "diamond"
      ? [
          pointFrom<GlobalPoint>(cx, y1),
          pointFrom<GlobalPoint>(x2, cy),
          pointFrom<GlobalPoint>(cx, y2),
          pointFrom<GlobalPoint>(x1, cy),
        ]
      : [
          pointFrom<GlobalPoint>(x1, y1),
          pointFrom<GlobalPoint>(x2, y1),
          pointFrom<GlobalPoint>(x2, y2),
          pointFrom<GlobalPoint>(x1, y2),
        ];

  corners.forEach((corner, i) => {
    const [x, y] = pointRotateRads(corner, center, element.angle);
    if (i === 0) {
      context.moveTo(x + appState.scrollX, y + appState.scrollY);
    } else {
      context.lineTo(x + appState.scrollX, y + appState.scrollY);
    }
  });
  context.closePath();
};

/**
 * Restricts drawing to what is not covered by the occluders stacked above
 * the image at `index`, so its status overlay does not show through them.
 */
export const clipOutOccludersAbove = (
  context: CanvasRenderingContext2D,
  image: NonDeletedExcalidrawElement,
  index: number,
  occluders: readonly ImageOverlayOccluder[],
  elementsMap: ElementsMap,
  appState: InteractiveCanvasAppState,
) => {
  const [ix1, iy1, ix2, iy2] = getElementBounds(image, elementsMap);

  for (const occluder of occluders) {
    if (occluder.index <= index) {
      continue;
    }
    const [ox1, oy1, ox2, oy2] = occluder.bounds;
    if (ox2 < ix1 || ox1 > ix2 || oy2 < iy1 || oy1 > iy2) {
      continue;
    }

    // a rectangle around both, minus the occluder (even-odd)
    const margin = Math.max(ix2 - ix1, iy2 - iy1, 1000 / appState.zoom.value);
    const left = Math.min(ix1, ox1) - margin + appState.scrollX;
    const top = Math.min(iy1, oy1) - margin + appState.scrollY;
    const right = Math.max(ix2, ox2) + margin + appState.scrollX;
    const bottom = Math.max(iy2, oy2) + margin + appState.scrollY;

    context.beginPath();
    context.rect(left, top, right - left, bottom - top);
    traceOccluderOutline(context, occluder.element, elementsMap, appState);
    context.clip("evenodd");
  }
};

type ImageStatusOverlayPlacement = "center" | "top-right";

export const getImageStatusOverlayPosition = (
  element: NonDeletedExcalidrawElement,
  elementsMap: ElementsMap,
  appState: InteractiveCanvasAppState,
  placement: ImageStatusOverlayPlacement,
) => {
  if (!isImageElement(element)) {
    return null;
  }

  const [x1, y1, x2, y2] = getElementAbsoluteCoords(element, elementsMap);
  const zoom = appState.zoom.value;
  const minScreenSize = Math.min(x2 - x1, y2 - y1) * zoom;
  const radius =
    Math.min(
      placement === "center" ? 14 : 11.7,
      minScreenSize / (placement === "center" ? 4 : 4.62),
    ) / zoom;
  const lineWidth = Math.min(
    (placement === "center" ? 3 : 2.6) / zoom,
    radius / 2,
  );

  if (radius <= 0 || lineWidth <= 0) {
    return null;
  }

  if (placement === "top-right") {
    const margin = 6 / zoom;
    return {
      centerX: x2 - margin - radius,
      centerY: y1 + margin + radius,
      radius,
      lineWidth,
    };
  }

  return {
    centerX: (x1 + x2) / 2,
    centerY: (y1 + y2) / 2,
    radius,
    lineWidth,
  };
};

const renderImageProgressCircle = (
  context: CanvasRenderingContext2D,
  centerX: number,
  centerY: number,
  radius: number,
  lineWidth: number,
  progress: number,
  appState: InteractiveCanvasAppState,
  selectionColor: InteractiveCanvasRenderConfig["selectionColor"],
  style?: {
    color?: string;
    trackColor?: string;
  } | null,
) => {
  context.save();
  context.lineWidth = lineWidth;
  context.lineCap = "round";
  context.strokeStyle =
    style?.trackColor ??
    (appState.theme === THEME.DARK
      ? "rgba(255, 255, 255, 0.35)"
      : "rgba(0, 0, 0, 0.25)");
  context.beginPath();
  context.arc(centerX, centerY, radius, 0, Math.PI * 2);
  context.stroke();

  if (progress > 0) {
    context.strokeStyle = style?.color ?? selectionColor;
    context.beginPath();
    context.arc(
      centerX,
      centerY,
      radius,
      -Math.PI / 2,
      -Math.PI / 2 + Math.PI * 2 * clamp(progress, 0, 1),
    );
    context.stroke();
  }

  context.restore();
};

const getCanvasThemeColor = (cssVariable: string, fallback: string) => {
  if (typeof window === "undefined") {
    return fallback;
  }
  return (
    window
      .getComputedStyle(document.documentElement)
      .getPropertyValue(cssVariable)
      .trim() || fallback
  );
};

const renderCloudGlyph = (
  context: CanvasRenderingContext2D,
  centerX: number,
  centerY: number,
  size: number,
  style: {
    color: string;
    lineWidth: number;
  },
) => {
  context.save();
  context.strokeStyle = style.color;
  context.lineWidth = style.lineWidth;
  context.lineCap = "round";
  context.lineJoin = "round";
  context.beginPath();
  context.moveTo(centerX - size * 0.48, centerY + size * 0.26);
  context.bezierCurveTo(
    centerX - size * 0.68,
    centerY + size * 0.14,
    centerX - size * 0.58,
    centerY - size * 0.22,
    centerX - size * 0.34,
    centerY - size * 0.22,
  );
  context.bezierCurveTo(
    centerX - size * 0.14,
    centerY - size * 0.48,
    centerX + size * 0.26,
    centerY - size * 0.48,
    centerX + size * 0.34,
    centerY - size * 0.18,
  );
  context.bezierCurveTo(
    centerX + size * 0.58,
    centerY - size * 0.2,
    centerX + size * 0.7,
    centerY + size * 0.26,
    centerX + size * 0.42,
    centerY + size * 0.26,
  );
  context.lineTo(centerX - size * 0.48, centerY + size * 0.26);
  context.stroke();
  context.restore();
};

const renderImageUploadStatusIcon = (
  context: CanvasRenderingContext2D,
  centerX: number,
  centerY: number,
  radius: number,
  lineWidth: number,
  status: {
    state?: "pending" | "uploading" | "error" | "failed";
    progress?: number;
    color?: string;
    trackColor?: string;
  },
  appState: InteractiveCanvasAppState,
  selectionColor: InteractiveCanvasRenderConfig["selectionColor"],
) => {
  const state = status.state ?? "uploading";
  const primaryColor =
    status.color ?? getCanvasThemeColor("--color-primary", selectionColor);
  const warningColor =
    status.color ?? getCanvasThemeColor("--color-warning-darkest", "#ec8b14");

  if (state === "failed") {
    renderImageErrorIcon(context, centerX, centerY, radius, appState, {
      color: status.color ?? getCanvasThemeColor("--color-danger", "#e03131"),
    });
    return;
  }

  if (state === "uploading") {
    renderImageProgressCircle(
      context,
      centerX,
      centerY,
      radius,
      lineWidth,
      status.progress ?? 0,
      appState,
      selectionColor,
      {
        color: primaryColor,
        trackColor: status.trackColor,
      },
    );
  }

  renderCloudGlyph(context, centerX, centerY - radius * 0.02, radius * 1.125, {
    color: state === "error" ? warningColor : primaryColor,
    lineWidth: Math.max(lineWidth * 0.75, 1 / appState.zoom.value),
  });

  if (state === "error") {
    context.save();
    context.strokeStyle = warningColor;
    context.fillStyle = warningColor;
    context.lineWidth = Math.max(lineWidth * 0.75, 1 / appState.zoom.value);
    context.lineCap = "round";
    context.beginPath();
    const size = radius * 0.18;
    const markCenterY = centerY - radius * 0.09;
    context.moveTo(centerX - size, markCenterY - size);
    context.lineTo(centerX + size, markCenterY + size);
    context.moveTo(centerX + size, markCenterY - size);
    context.lineTo(centerX - size, markCenterY + size);
    context.stroke();
    context.restore();
  } else if (state === "pending") {
    context.save();
    context.strokeStyle = primaryColor;
    context.lineWidth = Math.max(lineWidth * 0.65, 1 / appState.zoom.value);
    context.lineCap = "round";
    context.beginPath();
    context.moveTo(centerX, centerY + radius * 0.072);
    context.lineTo(centerX, centerY - radius * 0.18);
    context.moveTo(centerX - radius * 0.144, centerY - radius * 0.036);
    context.lineTo(centerX, centerY - radius * 0.18);
    context.lineTo(centerX + radius * 0.144, centerY - radius * 0.036);
    context.stroke();
    context.restore();
  }
};

export const renderImageErrorIcon = (
  context: CanvasRenderingContext2D,
  centerX: number,
  centerY: number,
  radius: number,
  appState: InteractiveCanvasAppState,
  style?: {
    backgroundColor?: string;
    color?: string;
    text?: string;
  } | null,
) => {
  context.save();
  const color = style?.color ?? "#e03131";
  const lineWidth = Math.max(radius * 0.16, 1.5 / appState.zoom.value);

  // dark halo so the icon and label read on any image, also a red one
  context.shadowColor = "rgba(0, 0, 0, 0.85)";
  // shadowBlur is in device pixels and ignores the zoom transform
  context.shadowBlur = 8 * (window.devicePixelRatio || 1);
  context.shadowOffsetX = 0;
  context.shadowOffsetY = 0;

  // two passes stack the shadow into a stronger halo
  for (let pass = 0; pass < 2; pass++) {
    if (pass === 0 && style?.backgroundColor) {
      context.fillStyle = style.backgroundColor;
      context.beginPath();
      context.arc(centerX, centerY, radius, 0, Math.PI * 2);
      context.fill();
    }

    context.strokeStyle = color;
    context.lineWidth = lineWidth;
    context.beginPath();
    context.arc(centerX, centerY, radius, 0, Math.PI * 2);
    context.stroke();

    context.strokeStyle = color;
    context.fillStyle = color;
    context.lineCap = "round";
    context.beginPath();
    context.moveTo(centerX, centerY - radius * 0.45);
    context.lineTo(centerX, centerY + radius * 0.12);
    context.stroke();
    context.beginPath();
    context.arc(
      centerX,
      centerY + radius * 0.48,
      radius * 0.11,
      0,
      Math.PI * 2,
    );
    context.fill();

    if (style?.text) {
      context.font = `600 ${Math.max(
        11 / appState.zoom.value,
        radius * 0.65,
      )}px Assistant, system-ui, BlinkMacSystemFont, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif`;
      context.textAlign = "center";
      context.textBaseline = "top";
      context.fillText(
        style.text,
        centerX,
        centerY + radius + 6 / appState.zoom.value,
      );
    }
  }

  context.restore();
};

/** ms with nothing drawn until the interactive canvas gives its memory back, so
 * that a quick deselect and select does not ask for it again each time */
export const FREE_INTERACTIVE_CANVAS_DELAY = 2000;

type Ink = {
  /** whether something was drawn since the last clear */
  hasInk: boolean;
  /** stops the timer that frees the canvas */
  cancelFree: (() => void) | null;
  /** the selection of the last draw, when it drew nothing */
  emptySelection: InteractiveSceneRenderConfig["selectedElements"] | null;
};

const isSameSelection = (
  a: Ink["emptySelection"],
  b: NonNullable<Ink["emptySelection"]>,
) =>
  a === b ||
  (a?.length === b.length && a.every((it, index) => it === b[index]));

/** MyOC: A canvas of the size of the view that is cleared on each step of a pan
 * goes to the screen again, also when it was empty and stays so. And it takes
 * memory, also when it is empty (see `renderInteractiveScene`). */
const inkOf = new WeakMap<CanvasRenderingContext2D, Ink>();

const watchInk = (context: CanvasRenderingContext2D) => {
  let ink = inkOf.get(context);
  if (!ink) {
    // `InteractiveCanvas` makes it small and empty
    const watched: Ink = (ink = {
      hasInk: false,
      cancelFree: null,
      emptySelection: null,
    });
    inkOf.set(context, watched);
    for (const name of [
      "fill",
      "stroke",
      "fillRect",
      "strokeRect",
      "fillText",
      "strokeText",
      "drawImage",
      "putImageData",
    ] as const) {
      const draw = context[name] as (...args: unknown[]) => void;
      (context as any)[name] = (...args: unknown[]) => {
        watched.hasInk = true;
        draw.apply(context, args);
      };
    }
  }
  return ink;
};

/** px of the interactive canvas while it shows something */
const getFullSize = (
  appState: InteractiveCanvasAppState,
  scale: number,
): [width: number, height: number] => [
  Math.floor(appState.width * scale),
  Math.floor(appState.height * scale),
];

const cancelFree = (ink: Ink) => {
  ink.cancelFree?.();
  ink.cancelFree = null;
};

/** for an unmount: a host can hold on to a closed editor, and so to its canvas */
export const freeInteractiveCanvas = (canvas: HTMLCanvasElement) => {
  const context = canvas.getContext("2d");
  const ink = context && inkOf.get(context);
  if (ink) {
    cancelFree(ink);
    ink.hasInk = false;
  }
  canvas.width = 0;
  canvas.height = 0;
};

const _renderInteractiveScene = ({
  app,
  canvas,
  elementsMap,
  visibleElements,
  selectedElements,
  allElementsMap,
  scale,
  appState: unsnappedAppState,
  renderConfig,
  editorInterface,
  animationState,
  deltaTime,
}: InteractiveSceneRenderConfig): {
  scrollBars?: ReturnType<typeof getScrollBars>;
  animationState?: typeof animationState;
} => {
  if (canvas === null) {
    return {};
  }

  // the same whole-device-pixel scroll the static scene draws at, so the
  // overlays sit exactly on the content
  const appState = snapScrollToDevicePixels(unsnappedAppState, scale);

  // not from the canvas, which is small while it is empty
  const [width, height] = getFullSize(appState, scale);
  const normalizedWidth = width / scale;
  const normalizedHeight = height / scale;
  let nextAnimationState = animationState;

  const ink = watchInk(canvas.getContext("2d")!);
  const context = bootstrapCanvas({
    canvas,
    scale,
    normalizedWidth,
    normalizedHeight,
    isEmpty: !ink.hasInk,
  });
  ink.hasInk = false;

  // Apply zoom and the non-persisted viewpoint transform.
  context.save();
  applyViewTransform(context, appState);

  let editingLinearElement: NonDeleted<ExcalidrawLinearElement> | undefined =
    undefined;

  visibleElements.forEach((element) => {
    // Getting the element using LinearElementEditor during collab mismatches version - being one head of visible elements due to
    // ShapeCache returns empty hence making sure that we get the
    // correct element from visible elements
    if (
      appState.selectedLinearElement?.isEditing &&
      appState.selectedLinearElement.elementId === element.id
    ) {
      if (element) {
        editingLinearElement = element as NonDeleted<ExcalidrawLinearElement>;
      }
    }
  });

  if (editingLinearElement) {
    renderLinearPointHandles(
      context,
      appState,
      editingLinearElement,
      elementsMap,
    );
  }

  // Paint selection element
  if (appState.selectionElement && !appState.isCropping) {
    try {
      renderSelectionElement(
        appState.selectionElement,
        context,
        appState,
        renderConfig.selectionColor,
        renderConfig.selectionStyle?.boxFill,
      );
    } catch (error: any) {
      console.error(error);
    }
  }

  const activeTextElement = getActiveTextElement(
    selectedElements,
    appState,
    allElementsMap,
  );

  if (activeTextElement && !activeTextElement.autoResize) {
    renderResetAutoResizeHandle(
      activeTextElement,
      context,
      appState,
      renderConfig.selectionColor,
      editorInterface.formFactor,
    );
  }

  if (appState.editingTextElement) {
    const textElement = allElementsMap.get(appState.editingTextElement.id) as
      | ExcalidrawTextElement
      | undefined;
    if (textElement && !textElement.autoResize) {
      renderTextBox(
        textElement,
        context,
        appState,
        renderConfig.selectionColor,
      );
    }
  }

  if (appState.isBindingEnabled && appState.suggestedBinding) {
    nextAnimationState = {
      ...animationState,
      bindingHighlight: renderBindingHighlightForBindableElement(
        app,
        context,
        appState.suggestedBinding,
        allElementsMap,
        appState,
        deltaTime,
        animationState?.bindingHighlight,
      ),
    };
  } else {
    nextAnimationState = {
      ...animationState,
      bindingHighlight: undefined,
    };
  }

  if (appState.textToolHover) {
    renderTextToolHover(
      app,
      context,
      appState,
      allElementsMap,
      renderConfig.selectionColor,
    );
  }

  if (appState.frameToHighlight) {
    renderFrameHighlight(
      context,
      appState,
      appState.frameToHighlight,
      elementsMap,
    );
  }

  if (appState.elementsToHighlight) {
    renderElementsBoxHighlight(context, appState, appState.elementsToHighlight);
  }

  if (appState.activeLockedId) {
    const element = allElementsMap.get(appState.activeLockedId);
    const elements = element
      ? [element]
      : getElementsInGroup(allElementsMap, appState.activeLockedId);
    renderElementsBoxHighlight(
      context,
      appState,
      elements as NonDeletedExcalidrawElement[], // We don't typecheck runtime because of performance
      {
        colors: [getThemedColor("#ced4da", appState.theme)],
        dashed: true,
      },
    );
  }

  const isFrameSelected = selectedElements.some((element) =>
    isFrameLikeElement(element),
  );

  // Getting the element using LinearElementEditor during collab mismatches version - being one head of visible elements due to
  // ShapeCache returns empty hence making sure that we get the
  // correct element from visible elements
  if (
    selectedElements.length === 1 &&
    appState.selectedLinearElement?.isEditing &&
    appState.selectedLinearElement.elementId === selectedElements[0].id
  ) {
    renderLinearPointHandles(
      context,
      appState,
      selectedElements[0] as NonDeleted<ExcalidrawLinearElement>,
      elementsMap,
    );
  }

  const linearState = appState.selectedLinearElement;
  const selectedLinearElement =
    linearState &&
    LinearElementEditor.getElement(linearState.elementId, allElementsMap);
  // Arrows have a different highlight behavior when
  // they are the only selected element
  if (selectedLinearElement) {
    if (!appState.selectedLinearElement.isDragging) {
      if (linearState.segmentMidPointHoveredCoords) {
        renderElbowArrowMidPointHighlight(context, appState);
      } else if (
        isElbowArrow(selectedLinearElement)
          ? linearState.hoverPointIndex === 0 ||
            linearState.hoverPointIndex ===
              selectedLinearElement.points.length - 1
          : linearState.hoverPointIndex >= 0
      ) {
        renderLinearElementPointHighlight(context, appState, elementsMap);
      }
    }

    if (isArrowElement(selectedLinearElement)) {
      renderFocusPointIndicator({
        arrow: selectedLinearElement,
        elementsMap: allElementsMap,
        appState,
        context,
        type: "start",
      });

      renderFocusPointIndicator({
        arrow: selectedLinearElement,
        elementsMap: allElementsMap,
        appState,
        context,
        type: "end",
      });
    }
  }

  // Paint selected elements
  if (
    !appState.multiElement &&
    !appState.newElement &&
    !appState.selectedLinearElement?.isEditing
  ) {
    const showBoundingBox = hasBoundingBox(
      selectedElements,
      appState,
      editorInterface,
    );

    const isSingleLinearElementSelected =
      selectedElements.length === 1 && isLinearElement(selectedElements[0]);
    // render selected linear element points
    if (
      isSingleLinearElementSelected &&
      appState.selectedLinearElement?.elementId === selectedElements[0].id &&
      !selectedElements[0].locked
    ) {
      renderLinearPointHandles(
        context,
        appState,
        selectedElements[0] as NonDeleted<ExcalidrawLinearElement>,
        elementsMap,
      );
    }
    const selectionColor =
      renderConfig.selectionColor || getThemedColor("#000", appState.theme);
    const lockedSelectionColor = getThemedColor("#ced4da", appState.theme);
    const groupSelectionColor = getThemedColor("#000", appState.theme);

    if (showBoundingBox) {
      // Optimisation for finding quickly relevant element ids
      const locallySelectedIds = arrayToMap(selectedElements);

      const selections: ElementSelectionBorder[] = [];

      for (const element of elementsMap.values()) {
        const selectionColors = [];
        const remoteClients = renderConfig.remoteSelectedElementIds.get(
          element.id,
        );
        if (
          !(
            // Elbow arrow elements cannot be selected when bound on either end
            (
              isSingleLinearElementSelected &&
              isElbowArrow(element) &&
              (element.startBinding || element.endBinding)
            )
          )
        ) {
          // local user
          if (
            locallySelectedIds.has(element.id) &&
            !isSelectedViaGroup(appState, element)
          ) {
            selectionColors.push(selectionColor);
          }
          // remote users
          if (remoteClients) {
            selectionColors.push(
              ...remoteClients.map((socketId) => {
                const background = getClientColor(
                  socketId,
                  appState.collaborators.get(socketId),
                );
                return background;
              }),
            );
          }
        }

        if (selectionColors.length) {
          const [x1, y1, x2, y2, cx, cy] = getElementAbsoluteCoords(
            element,
            elementsMap,
            true,
          );
          const dashed = !!remoteClients || element.locked;
          const activeEmbeddable =
            appState.activeEmbeddable?.element === element &&
            appState.activeEmbeddable.state === "active";
          const isCroppingElement = element.id === appState.croppingElementId;
          selections.push({
            angle: element.angle,
            x1,
            y1,
            x2,
            y2,
            selectionColors: element.locked
              ? [lockedSelectionColor]
              : selectionColors,
            dashed,
            cx,
            cy,
            activeEmbeddable,
            padding:
              isCroppingElement || isImageElement(element) ? 0 : undefined,
            styled: !dashed && !activeEmbeddable && !isCroppingElement,
          });
        }
      }

      const addSelectionForGroupId = (groupId: GroupId) => {
        const groupElements = getElementsInGroup(elementsMap, groupId);
        const [x1, y1, x2, y2] = getCommonBounds(groupElements);
        selections.push({
          angle: 0,
          x1,
          x2,
          y1,
          y2,
          selectionColors: groupElements.some((el) => el.locked)
            ? [lockedSelectionColor]
            : [groupSelectionColor],
          dashed: true,
          cx: x1 + (x2 - x1) / 2,
          cy: y1 + (y2 - y1) / 2,
          activeEmbeddable: false,
        });
      };

      for (const groupId of getSelectedGroupIds(appState)) {
        // TODO: support multiplayer selected group IDs
        addSelectionForGroupId(groupId);
      }

      if (appState.editingGroupId) {
        addSelectionForGroupId(appState.editingGroupId);
      }

      selections.forEach((selection) =>
        renderSelectionBorder(
          context,
          appState,
          selection,
          renderConfig.selectionStyle,
        ),
      );
    }
    // Paint resize transformHandles
    context.save();
    context.translate(appState.scrollX, appState.scrollY);

    if (selectedElements.length === 1) {
      context.fillStyle = getThemedColor("#fff", appState.theme);
      const transformHandles = getTransformHandles(
        selectedElements[0],
        appState.zoom,
        elementsMap,
        "mouse", // when we render we don't know which pointer type so use mouse,
        getOmitSidesForEditorInterface(editorInterface),
      );
      if (
        !appState.viewModeEnabled &&
        showBoundingBox &&
        // do not show transform handles when text is being edited
        !isTextElement(appState.editingTextElement) &&
        // do not show transform handles when image is being cropped
        !appState.croppingElementId
      ) {
        renderTransformHandles(
          context,
          renderConfig,
          appState,
          transformHandles,
          selectedElements[0].angle,
        );
      }

      if (appState.croppingElementId && !appState.isCropping) {
        const croppingElement = elementsMap.get(appState.croppingElementId);

        if (croppingElement && isImageElement(croppingElement)) {
          renderCropHandles(
            context,
            renderConfig,
            appState,
            croppingElement,
            elementsMap,
          );
        }
      }
    } else if (
      selectedElements.length > 1 &&
      !appState.isRotating &&
      !selectedElements.some((el) => el.locked)
    ) {
      const dashedLinePadding =
        (DEFAULT_TRANSFORM_HANDLE_SPACING * 2) / appState.zoom.value;
      context.fillStyle = getThemedColor("#fff", appState.theme);
      const [x1, y1, x2, y2] = getCommonBounds(selectedElements, elementsMap);
      const initialLineDash = context.getLineDash();
      context.setLineDash([2 / appState.zoom.value]);
      const lineWidth = context.lineWidth;
      context.lineWidth = 1 / appState.zoom.value;
      context.strokeStyle = selectionColor;
      strokeRectWithRotation_simple(
        context,
        x1 - dashedLinePadding,
        y1 - dashedLinePadding,
        x2 - x1 + dashedLinePadding * 2,
        y2 - y1 + dashedLinePadding * 2,
        (x1 + x2) / 2,
        (y1 + y2) / 2,
        0,
      );
      context.lineWidth = lineWidth;
      context.setLineDash(initialLineDash);
      const transformHandles = getTransformHandlesFromCoords(
        [x1, y1, x2, y2, (x1 + x2) / 2, (y1 + y2) / 2],
        0 as Radians,
        appState.zoom,
        "mouse",
        isFrameSelected
          ? {
              ...getOmitSidesForEditorInterface(editorInterface),
              rotation: true,
            }
          : getOmitSidesForEditorInterface(editorInterface),
      );
      if (selectedElements.some((element) => !element.locked)) {
        renderTransformHandles(
          context,
          renderConfig,
          appState,
          transformHandles,
          0,
        );
      }
    }
    context.restore();
  }

  appState.searchMatches?.matches.forEach(({ id, focus, matchedLines }) => {
    const element = elementsMap.get(id);

    if (element) {
      const [elementX1, elementY1, , , cx, cy] = getElementAbsoluteCoords(
        element,
        elementsMap,
        true,
      );

      context.save();
      context.fillStyle =
        SEARCH_MATCH_COLOR[appState.theme][focus ? "focus" : "match"];

      const zoomFactor = isFrameLikeElement(element) ? appState.zoom.value : 1;

      context.translate(appState.scrollX, appState.scrollY);
      context.translate(cx, cy);
      context.rotate(element.angle);

      matchedLines.forEach((matchedLine) => {
        (matchedLine.showOnCanvas || focus) &&
          context.fillRect(
            elementX1 + matchedLine.offsetX / zoomFactor - cx,
            elementY1 + matchedLine.offsetY / zoomFactor - cy,
            matchedLine.width / zoomFactor,
            matchedLine.height / zoomFactor,
          );
      });

      context.restore();
    }
  });

  renderSnaps(context, appState);

  renderImageStatusOverlays(
    context,
    visibleElements,
    elementsMap,
    app,
    appState,
    renderConfig.selectionColor,
  );

  context.restore();

  renderRemoteCursors({
    context,
    renderConfig,
    appState,
    normalizedWidth,
    normalizedHeight,
  });

  // Paint scrollbars
  let scrollBars;
  if (renderConfig.renderScrollbars) {
    scrollBars = getScrollBars(
      elementsMap,
      normalizedWidth,
      normalizedHeight,
      appState,
    );

    context.save();
    context.fillStyle = getThemedColor(SCROLLBAR_COLOR, appState.theme);
    context.strokeStyle = getThemedColor(
      "rgba(255,255,255,0.8)",
      appState.theme,
    );
    [scrollBars.horizontal, scrollBars.vertical].forEach((scrollBar) => {
      if (scrollBar) {
        roundRect(
          context,
          scrollBar.x,
          scrollBar.y,
          scrollBar.width,
          scrollBar.height,
          SCROLLBAR_WIDTH / 2,
        );
      }
    });
    context.restore();
  }

  return {
    scrollBars,
    animationState: nextAnimationState,
  };
};

/**
 * MyOC: the browser keeps up to 3 copies of a canvas of the size of the view,
 * also of an empty one. So the interactive canvas has 1 x 1 px while it is
 * empty; its CSS size stays, for the pointer events. What will be drawn is only
 * known after a draw: one that leaves something on the small canvas runs again
 * at the full size, before the browser shows it.
 */
const renderAtNeededSize = (
  config: InteractiveSceneRenderConfig,
): ReturnType<typeof _renderInteractiveScene> => {
  const { app, canvas, appState, scale, selectedElements } = config;
  if (canvas === null) {
    return {};
  }
  const ink = watchInk(canvas.getContext("2d")!);
  const [width, height] = getFullSize(appState, scale);
  const hasSize = (w: number, h: number) =>
    canvas.width === w && canvas.height === h;
  // also clears it
  const setSize = (w: number, h: number) => {
    if (!hasSize(w, h)) {
      canvas.width = w;
      canvas.height = h;
      ink.hasInk = false;
    }
  };

  if (!hasSize(width, height)) {
    // a selection nearly always shows something: that saves the first draw,
    // which takes long with many elements. The other case is a resize.
    if (
      (selectedElements.length > 0 &&
        !isSameSelection(ink.emptySelection, selectedElements)) ||
      ink.hasInk
    ) {
      setSize(width, height);
    } else {
      setSize(1, 1);
    }
  }

  let result = _renderInteractiveScene(config);
  if (ink.hasInk && !hasSize(width, height)) {
    setSize(width, height);
    result = _renderInteractiveScene(config);
  }

  // one that draws nothing, e.g. a locked line with two points: else the canvas
  // gets its full size again and again while the view moves
  ink.emptySelection = ink.hasInk ? null : selectedElements;

  if (ink.hasInk) {
    cancelFree(ink);
  } else if (!ink.cancelFree && !hasSize(1, 1)) {
    const { ownerWindow } = app;
    const timer = ownerWindow.setTimeout(() => {
      ink.cancelFree = null;
      setSize(1, 1);
    }, FREE_INTERACTIVE_CANVAS_DELAY);
    ink.cancelFree = () => ownerWindow.clearTimeout(timer);
  }
  return result;
};

/**
 * Interactive scene is the ui-canvas where we render bounding boxes, selections
 * and other ui stuff.
 */
export const renderInteractiveScene = <
  U extends typeof _renderInteractiveScene,
>(
  renderConfig: InteractiveSceneRenderConfig,
): ReturnType<U> => {
  const ret = renderAtNeededSize(renderConfig);
  renderConfig.callback(ret);
  return ret as ReturnType<U>;
};
