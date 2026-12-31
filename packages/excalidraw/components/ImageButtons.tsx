import React from "react";

import { MIME_TYPES, sceneBoundsToViewportBox } from "@excalidraw/common";
import {
  getCommonBounds,
  getContainingFrame,
  isInitializedImageElement,
} from "@excalidraw/element";

import type { Bounds } from "@excalidraw/common";
import type {
  InitializedExcalidrawImageElement,
  NonDeleted,
  NonDeletedExcalidrawElement,
} from "@excalidraw/element/types";

import { useExcalidrawAppState } from "./App";
import { RIGHT_SIDEBAR_WIDTH } from "./App.viewport";
import { isTouchEditor } from "./HintViewer";
import { gifPlayIcon } from "./icons";
import {
  IMAGE_BUTTON_METRICS,
  IMAGE_BUTTON_PILL_SIZE,
  getImageButtonMaxWidth,
  getToolbarStrips,
  layoutImageButtons,
} from "./imageButtonsLayout";

import "./ImageButtons.scss";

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

/** The box on screen of the part of an image that is drawn, in the coords of
 * the editor container. Null when its frame cuts all of it off. */
const getVisibleBox = (
  element: NonDeletedExcalidrawElement,
  app: AppClassProperties,
  appState: AppState,
) => {
  const boxOf = (bounds: Bounds) => {
    const box = sceneBoundsToViewportBox(bounds, appState);
    return {
      left: box.left - appState.offsetLeft,
      top: box.top - appState.offsetTop,
      right: box.right - appState.offsetLeft,
      bottom: box.bottom - appState.offsetTop,
    };
  };
  const { enabled, clip } = appState.frameRendering;
  const frame =
    enabled && clip
      ? getContainingFrame(element, app.scene.getNonDeletedElementsMap())
      : null;
  const bounds = getCommonBounds([element]);
  if (!frame) {
    return boxOf(bounds);
  }
  const frameBounds = getCommonBounds([frame]);
  const minX = Math.max(bounds[0], frameBounds[0]);
  const minY = Math.max(bounds[1], frameBounds[1]);
  const maxX = Math.min(bounds[2], frameBounds[2]);
  const maxY = Math.min(bounds[3], frameBounds[3]);
  return minX < maxX && minY < maxY ? boxOf([minX, minY, maxX, maxY]) : null;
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

  const stacks = app.scene.getNonDeletedElements().flatMap((element) => {
    if (!isInitializedImageElement(element)) {
      return [];
    }
    const buttons = getImageButtons(element, app, files);
    const box =
      buttons.length > 0 ? getVisibleBox(element, app, appState) : null;
    return box
      ? [
          {
            ...box,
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
  });

  return layoutImageButtons(stacks, appState, strips, metrics).map(
    ({ stack: { id, buttons }, right, bottom, compact }) => (
      <div
        key={id}
        className="image-buttons"
        style={{ left: right, top: bottom, gap: metrics.gap }}
        onPointerDown={(event) => event.stopPropagation()}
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
            onClick={onClick}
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
