import { getLineHeight, isGoogleFontFamily } from "@excalidraw/common";
import { isTextElement, redrawTextBoundingBox } from "@excalidraw/element";

import type {
  ExcalidrawTextElement,
  FontFamilyValues,
} from "@excalidraw/element/types";

import { Fonts } from "./Fonts";

import type { AppClassProperties } from "../types";

/** Whether a capture now would split the undo step of a gesture. */
export const isGestureActive = ({ state }: AppClassProperties) =>
  !!state.newElement ||
  !!state.multiElement ||
  !!state.resizingElement ||
  state.isResizing ||
  state.isRotating ||
  state.selectedElementsAreBeingDragged ||
  !!state.selectedLinearElement?.isDragging;

/** Whether a change now is no part of an edit or gesture that goes on. */
const isIdle = (app: AppClassProperties) =>
  !isGestureActive(app) &&
  !app.state.editingTextElement &&
  !app.state.currentHoveredFontFamily;

/**
 * Loads a font for texts that have it already, then lays them out again. A
 * Google font also gives them its line height, which is read from its file.
 */
export const redrawTextOnFontLoad = async (
  app: AppClassProperties,
  fontFamily: FontFamilyValues,
  textElements: readonly ExcalidrawTextElement[],
  {
    capture,
  }: {
    /** makes an undo step of a new line height, or a part of the edit or
     * gesture that goes on */
    capture: boolean;
  },
) => {
  try {
    await app.fonts.loadFontFamily(
      fontFamily,
      textElements.map((element) => element.originalText).join("") ||
        // a text that was just created is empty: any letters load the font
        Fonts.PREWARM_CHARACTERS,
    );

    for (const { id } of textElements) {
      // the latest state, as e.g. fonts may be switched rapidly
      const element = app.scene.getNonDeletedElement(id);
      if (!element || !isTextElement(element)) {
        continue;
      }
      const lineHeight = getLineHeight(fontFamily);
      if (
        isGoogleFontFamily(fontFamily) &&
        element.fontFamily === fontFamily &&
        element.lineHeight !== lineHeight
      ) {
        if (capture && isIdle(app)) {
          app.scheduleCapture();
        }
        app.scene.mutateElement(element, { lineHeight });
      }
      redrawTextBoundingBox(
        element,
        app.scene.getContainerElement(element),
        app.scene,
        app.renderEnvironment,
      );
    }
  } catch (error) {
    console.error(`Failed to redraw text in font "${fontFamily}"`, error);
  }
};

/**
 * For texts that were laid out before their Google font loaded: gives them the
 * line height of that font once it is known.
 */
export const updateLineHeightOnFontLoad = (
  app: AppClassProperties,
  textElements: readonly ExcalidrawTextElement[],
) => {
  const [{ fontFamily, lineHeight }] = textElements;
  if (
    !Fonts.hasMetrics(fontFamily) ||
    (isGoogleFontFamily(fontFamily) && lineHeight !== getLineHeight(fontFamily))
  ) {
    void redrawTextOnFontLoad(app, fontFamily, textElements, { capture: true });
  }
};
