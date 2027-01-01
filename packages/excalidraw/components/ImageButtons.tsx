import React from "react";

import { MIME_TYPES, sceneCoordsToViewportCoords } from "@excalidraw/common";
import {
  getContainingFrame,
  isImageElement,
  isInitializedImageElement,
} from "@excalidraw/element";

import { pointFrom, pointRotateRads } from "@excalidraw/math";

import type { GlobalPoint } from "@excalidraw/math";
import type {
  ElementsMap,
  ExcalidrawElement,
  InitializedExcalidrawImageElement,
  NonDeleted,
  NonDeletedExcalidrawElement,
} from "@excalidraw/element/types";

import { getLanguage } from "../i18n";
import { isImageOverlayOccludedAtPoint } from "../renderer/interactiveScene";

import { useExcalidrawAppState } from "./App";
import { RIGHT_SIDEBAR_WIDTH } from "./App.viewport";
import { isTouchEditor } from "./HintViewer";
import { gifPlayIcon } from "./icons";
import {
  IMAGE_BUTTON_METRICS,
  IMAGE_BUTTON_PILL_SIZE,
  getImageButtonMaxWidth,
  getToolbarStrips,
  intersectOutlines,
  layoutImageButtons,
} from "./imageButtonsLayout";

import "./ImageButtons.scss";

import type { Outline } from "./imageButtonsLayout";
import type { AppClassProperties, AppState, BinaryFiles } from "../types";

const downloadIcon = (
  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path d="M7 18a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18 9.5a4.2 4.2 0 0 1 .3 8.4M12 11v8.5M9 16.5l3 3 3-3" />
  </svg>
);

type ImageButton = {
  type: "download" | "gif";
  icon: React.ReactNode;
  /** short, on the button */
  label: string;
  /** the full name of the button, also when it shows only its icon */
  name: string;
  onClick: () => void;
};

/** MyOC: every button that sits on an image. Add new ones here, so that they
 * look the same and stack instead of covering each other. */
const getImageButtons = (
  element: NonDeleted<InitializedExcalidrawImageElement>,
  app: AppClassProperties,
  files: BinaryFiles,
): ImageButton[] => {
  const { fileId } = element;
  if (app.spoilers.isImageSpoilerHidden(element)) {
    return [];
  }
  const buttons: ImageButton[] = [];
  const offer = app.imageStatus.get(fileId)?.downloadOffer;
  // a running or failed download shows in the centre of the image
  if (offer && !app.spoilers.hasCenterStatus(fileId)) {
    buttons.push({
      type: "download",
      icon: downloadIcon,
      label: offer.label,
      name: offer.name,
      onClick: () => offer.onClick(fileId),
    });
  }
  if (
    files[fileId]?.mimeType === MIME_TYPES.gif &&
    app.imageCache.get(fileId)?.gifDecodeStatus === "deferred"
  ) {
    buttons.push({
      type: "gif",
      icon: gifPlayIcon,
      label: "Load Large GIF",
      name: "Load Large GIF",
      onClick: () => app.loadDeferredGif(fileId),
    });
  }
  return buttons;
};

const getCorners = (element: ExcalidrawElement) => {
  const { x, y, width, height, angle } = element;
  const center = pointFrom<GlobalPoint>(x + width / 2, y + height / 2);
  return [
    [x, y],
    [x + width, y],
    [x + width, y + height],
    [x, y + height],
  ].map(([cornerX, cornerY]) =>
    pointRotateRads(pointFrom<GlobalPoint>(cornerX, cornerY), center, angle),
  );
};

/** The part of an image that is drawn, in the coords of the editor container.
 * Empty when its frame cuts all of it off. */
const getOutline = (
  element: NonDeletedExcalidrawElement,
  app: AppClassProperties,
  appState: AppState,
): Outline => {
  const toScreen = (corners: readonly GlobalPoint[]): Outline =>
    corners.map(([sceneX, sceneY]) => {
      const { x, y } = sceneCoordsToViewportCoords(
        { sceneX, sceneY },
        appState,
      );
      return [x - appState.offsetLeft, y - appState.offsetTop];
    });
  const { enabled, clip } = appState.frameRendering;
  const frame =
    enabled && clip
      ? getContainingFrame(element, app.scene.getNonDeletedElementsMap())
      : null;
  const outline = toScreen(getCorners(element));
  return frame
    ? intersectOutlines(outline, toScreen(getCorners(frame)))
    : outline;
};

const isInView = (outline: Outline, { width, height }: AppState) =>
  outline.some(([x]) => x > 0) &&
  outline.some(([x]) => x < width) &&
  outline.some(([, y]) => y > 0) &&
  outline.some(([, y]) => y < height);

/** Whether one opaque shape or photo in front hides all of an image. Only a JPEG
 * is known to be opaque. */
const isCovered = (
  element: NonDeletedExcalidrawElement,
  index: number,
  elements: readonly NonDeletedExcalidrawElement[],
  elementsMap: ElementsMap,
  files: BinaryFiles,
) => {
  const centerX = element.x + element.width / 2;
  const centerY = element.y + element.height / 2;
  // a copy on the same spot covers it too, also after rounding
  const corners = getCorners(element).map(([x, y]) => ({
    x: centerX + (x - centerX) * 0.999,
    y: centerY + (y - centerY) * 0.999,
  }));
  for (let front = index + 1; front < elements.length; front++) {
    const other = elements[front];
    if (
      // the frame of the other one can cut it off
      (!other.frameId || other.frameId === element.frameId) &&
      (!isImageElement(other) ||
        (other.fileId && files[other.fileId]?.mimeType === MIME_TYPES.jpg)) &&
      corners.every((corner) =>
        isImageOverlayOccludedAtPoint(other, elementsMap, corner),
      )
    ) {
      return true;
    }
  }
  return false;
};

export const ImageButtons = ({
  app,
  files,
  onContextMenu,
  hostBottomInset = 0,
}: {
  app: AppClassProperties;
  files: BinaryFiles;
  /** the one of the canvas: the menu for this spot opens on a button too */
  onContextMenu: (event: React.MouseEvent<HTMLElement>) => void;
  /** the height of the host's own UI at the bottom */
  hostBottomInset?: number;
}) => {
  const appState = useExcalidrawAppState();
  const [, rerender] = React.useReducer((version: number) => version + 1, 0);

  // these change without an App render
  React.useEffect(() => {
    const unsubscribes = [
      app.imageStatusEmitter.on(() => rerender()),
      app.imageLoadingProgressEmitter.on(() => rerender()),
      app.spoilers.emitter.on(() => rerender()),
    ];
    return () => unsubscribes.forEach((unsubscribe) => unsubscribe());
  }, [app]);

  const elements = app.scene.getNonDeletedElements();
  const elementsMap = app.scene.getNonDeletedElementsMap();
  const stacks = elements.flatMap((element, index) => {
    if (
      !isInitializedImageElement(element) ||
      // the crop handles are there
      element.id === appState.croppingElementId
    ) {
      return [];
    }
    const buttons = getImageButtons(element, app, files);
    if (!buttons.length) {
      return [];
    }
    const outline = getOutline(element, app, appState);
    // the cheap check first: a board can have many images with a button
    return isInView(outline, appState) &&
      !isCovered(element, index, elements, elementsMap, files)
      ? [
          {
            outline,
            id: element.id,
            buttons,
            labels: buttons.map(({ label }) => label),
          },
        ]
      : [];
  });

  // a phone counts before its first touch
  const metrics =
    IMAGE_BUTTON_METRICS[
      isTouchEditor(app.editorInterface) ? "touch" : "mouse"
    ];
  const strips = getToolbarStrips({
    isPhone: app.editorInterface.formFactor === "phone",
    height: appState.height,
    hostBottomInset,
    sidebarWidth: appState.openSidebar ? RIGHT_SIDEBAR_WIDTH : 0,
    isRTL: getLanguage().rtl,
  });

  return layoutImageButtons(stacks, appState, strips, metrics).map(
    ({ stack: { id, buttons }, right, bottom, compact }) => (
      <div
        key={id}
        className="image-buttons"
        style={{ left: right, top: bottom, gap: metrics.gap }}
        onContextMenu={onContextMenu}
      >
        {buttons.map(({ type, icon, label, name, onClick }) => (
          <button
            key={type}
            type="button"
            className="image-buttons__button"
            data-testid={`image-button-${type}`}
            aria-label={name}
            title={name}
            style={{
              height: metrics.size,
              minWidth: metrics.size,
              maxWidth: getImageButtonMaxWidth(label, compact, metrics),
              padding: (metrics.size - IMAGE_BUTTON_PILL_SIZE) / 2,
            }}
            // The editor gets each press: it can be the start of a pinch or a
            // pan. It runs the button when the press was only a tap.
            onPointerDown={(event) => app.pressImageButton(event, onClick)}
            onPointerMove={app.followImageButtonPress}
            onPointerUp={app.followImageButtonPress}
            onPointerCancel={app.followImageButtonPress}
            onTouchEnd={app.endImageButtonTouch}
            // the focus stays in the editor
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => app.clickImageButton(event, onClick)}
          >
            <span
              className="image-buttons__pill"
              style={{ height: IMAGE_BUTTON_PILL_SIZE }}
            >
              {icon}
              {!compact && (
                <span className="image-buttons__label">{label}</span>
              )}
            </span>
          </button>
        ))}
      </div>
    ),
  );
};
