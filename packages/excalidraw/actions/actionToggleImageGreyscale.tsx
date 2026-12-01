import {
  CaptureUpdateAction,
  isImageElement,
  newElementWith,
} from "@excalidraw/element";

import type {
  ExcalidrawElement,
  ExcalidrawImageElement,
} from "@excalidraw/element/types";

import { useKeymap } from "../components/App";
import { IconButton } from "../components/IconButton";
import { ImageGreyscaleIcon } from "../components/icons";
import { t } from "../i18n";

import { register } from "./register";
import { getTitleWithShortcut } from "./shortcuts";

import type { AppClassProperties, AppState, UIAppState } from "../types";

/** MyOC: the selection when it is images only, else null */
const getSelectedImages = (
  appState: Readonly<AppState | UIAppState>,
  app: AppClassProperties,
): ExcalidrawImageElement[] | null => {
  const selectedElements = app.scene.getSelectedElements(appState);
  return selectedElements.length > 0 && selectedElements.every(isImageElement)
    ? (selectedElements as ExcalidrawImageElement[])
    : null;
};

/**
 * MyOC: what the toggle does for `images`. Any greyscale image (all greyscale,
 * or a mix) turns greyscale off for all of them; all colour turns it on.
 */
export const getImageGreyscaleTarget = (
  images: readonly ExcalidrawImageElement[],
): boolean => !images.some((image) => image.greyscale);

const getLabel = (
  appState: Readonly<AppState | UIAppState>,
  app: AppClassProperties,
) => {
  const images = getSelectedImages(appState, app);
  if (!images) {
    return "labels.toggleImageGreyscale";
  }
  return getImageGreyscaleTarget(images)
    ? "labels.imageGreyscaleOn"
    : "labels.imageGreyscaleOff";
};

/**
 * MyOC: turns greyscale on or off for the selected images (image-only
 * selections). Greyscale is per element and covers the image, its progressive
 * thumbnail, ThumbHash placeholders and the spoiler cover.
 */
export const actionToggleImageGreyscale = register({
  name: "toggleImageGreyscale",
  label: (_elements, appState, app) => getLabel(appState, app),
  keywords: ["greyscale", "grayscale", "grey", "gray", "monochrome", "image"],
  icon: ImageGreyscaleIcon,
  trackEvent: { category: "element" },
  viewMode: false,
  predicate: (_elements, appState, _appProps, app) =>
    getSelectedImages(appState, app) !== null,
  perform: (elements, appState, _value, app) => {
    const images = getSelectedImages(appState, app);
    if (!images) {
      return false;
    }
    const greyscale = getImageGreyscaleTarget(images);
    const ids = new Set(images.map((image) => image.id));
    return {
      appState,
      elements: elements.map(
        (element): ExcalidrawElement =>
          ids.has(element.id) &&
          isImageElement(element) &&
          element.greyscale !== greyscale
            ? newElementWith(element, { greyscale })
            : element,
      ),
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    };
  },
  PanelComponent: ({ appState, updateData, app }) => {
    const keymap = useKeymap();
    const images = getSelectedImages(appState, app);
    const allGreyscale =
      !!images && images.every((image) => image.greyscale === true);
    const label = t(getLabel(appState, app));
    const title = getTitleWithShortcut(
      label,
      "action:toggleImageGreyscale",
      keymap,
    );
    return (
      <IconButton
        type="toggle"
        icon={ImageGreyscaleIcon}
        checked={allGreyscale}
        title={title}
        aria-label={label}
        data-testid="toggleImageGreyscale"
        onSelect={() => updateData(null)}
      />
    );
  },
});
