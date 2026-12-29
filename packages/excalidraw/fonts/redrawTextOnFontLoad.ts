import { getLineHeight, isGoogleFontFamily } from "@excalidraw/common";
import {
  CaptureUpdateAction,
  isTextElement,
  redrawTextBoundingBox,
} from "@excalidraw/element";

import type {
  ExcalidrawTextElement,
  FontFamilyValues,
} from "@excalidraw/element/types";

import type { AppClassProperties } from "../types";

/**
 * Loads a font for texts that already use it, then lays them out again. A
 * Google font also gives them its line height: it is read from the font file,
 * so until then they have the one of the default font.
 */
export const redrawTextOnFontLoad = async (
  app: AppClassProperties,
  fontFamily: FontFamilyValues,
  textElements: readonly ExcalidrawTextElement[],
  {
    capture,
  }: {
    /** makes one undo step of the redraw and the changes not captured yet */
    capture: boolean;
  },
) => {
  // a text that was just created is still empty: any letters load the font
  const characters =
    textElements.map((element) => element.originalText).join("") ||
    "Excalidraw";

  try {
    await app.fonts.loadFontFamily(fontFamily, characters);
  } catch (error) {
    console.error(`Failed to load font "${fontFamily}"`, error);
  }

  for (const { id } of textElements) {
    // the latest state: the text may have changed while the font loaded, e.g.
    // when switching fonts rapidly
    const element = app.scene.getNonDeletedElement(id);
    if (!element || !isTextElement(element)) {
      continue;
    }

    if (isGoogleFontFamily(fontFamily) && element.fontFamily === fontFamily) {
      app.scene.mutateElement(element, {
        lineHeight: getLineHeight(fontFamily),
      });
    }

    redrawTextBoundingBox(
      element,
      app.scene.getContainerElement(element),
      app.scene,
      app.renderEnvironment,
    );
  }

  // a text that is still being created or edited is captured on submit
  if (capture && !app.state.editingTextElement && !app.state.newElement) {
    app.syncActionResult({ captureUpdate: CaptureUpdateAction.IMMEDIATELY });
  }
};
