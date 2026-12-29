import { getLineHeight, isGoogleFontFamily } from "@excalidraw/common";
import { isTextElement, redrawTextBoundingBox } from "@excalidraw/element";

import type {
  ExcalidrawElement,
  ExcalidrawTextElement,
  FontFamilyValues,
  OrderedExcalidrawElement,
} from "@excalidraw/element/types";

import type { AppClassProperties } from "../types";

/**
 * Loads a font for texts that already use it, then lays them out again. A
 * Google font also gives them its line height: it is read from the font file,
 * so until then they have the one of the default font.
 *
 * The late layout belongs to the change that gave the texts their font, so it
 * is no undo step of its own.
 */
export const redrawTextOnFontLoad = async (
  app: AppClassProperties,
  fontFamily: FontFamilyValues,
  textElements: readonly ExcalidrawTextElement[],
) => {
  // a text that was just created is still empty: any letters load the font
  const characters =
    textElements.map((element) => element.originalText).join("") ||
    "Excalidraw";

  try {
    await app.fonts.loadFontFamily(fontFamily, characters);

    for (const { id } of textElements) {
      redrawText(app, fontFamily, id);
    }
  } catch (error) {
    console.error(`Failed to redraw text in font "${fontFamily}"`, error);
  }
};

const redrawText = (
  app: AppClassProperties,
  fontFamily: FontFamilyValues,
  id: ExcalidrawTextElement["id"],
) => {
  // the latest state: the text may have changed while the font loaded, e.g.
  // when switching fonts rapidly
  const element = app.scene.getNonDeletedElement(id);
  if (!element || !isTextElement(element)) {
    return;
  }
  const container = app.scene.getContainerElement(element);

  if (!isGoogleFontFamily(fontFamily) || element.fontFamily !== fontFamily) {
    redrawTextBoundingBox(element, container, app.scene, app.renderEnvironment);
    return;
  }

  const captured = app.store.snapshot.elements.get(id);
  const isCaptured = (target: ExcalidrawElement) =>
    app.store.snapshot.elements.get(target.id)?.version === target.version;
  // elements without other changes, e.g. of a drag that still goes on
  const capturedTargets = [element, container].filter(
    (target): target is NonNullable<typeof target> =>
      target !== null && isCaptured(target),
  );

  app.scene.mutateElement(element, { lineHeight: getLineHeight(fontFamily) });
  redrawTextBoundingBox(element, container, app.scene, app.renderEnvironment);

  const updates = capturedTargets.map(
    (target) => app.scene.getElement(target.id) as OrderedExcalidrawElement,
  );
  if (
    captured &&
    isTextElement(captured) &&
    captured.fontFamily === fontFamily &&
    !capturedTargets.includes(element)
  ) {
    // it keeps its version, so its other changes are still to be captured
    updates.push({
      ...captured,
      lineHeight: element.lineHeight,
      height: captured.height * (element.lineHeight / captured.lineHeight),
    });
  }
  if (updates.length) {
    app.store.scheduleElementsUpdate(updates);
  }
};
