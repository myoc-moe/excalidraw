import React from "react";

import { MIME_TYPES, sceneBoundsToViewportBox } from "@excalidraw/common";
import {
  getCommonBounds,
  isInitializedImageElement,
} from "@excalidraw/element";

import type {
  ExcalidrawImageElement,
  InitializedExcalidrawImageElement,
  NonDeleted,
} from "@excalidraw/element/types";

import { useExcalidrawAppState } from "./App";
import {
  IMAGE_BUTTON_SIZE,
  TOOLBAR_STRIPS,
  getImageButtonMaxWidth,
  layoutImageButtons,
} from "./imageButtonsLayout";

import "./ImageButtons.scss";

import type { AppClassProperties, BinaryFiles } from "../types";
import type { ImageButtonStack } from "./imageButtonsLayout";

const downloadIcon = (
  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path d="M7 18a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18 9.5a4.2 4.2 0 0 1 .3 8.4M12 11v8.5M9 16.5l3 3 3-3" />
  </svg>
);

const gifIcon = (
  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path d="M8 5v14l11-7z" />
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
  const status = app.imageStatus.get(fileId);
  const offer = status?.downloadOffer;
  // a running or failed download shows in the centre of the image
  if (offer && !status.downloadError && !app.imageLoadingProgress.has(fileId)) {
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
      icon: gifIcon,
      label: "Load Large GIF",
      name: "Load Large GIF",
      onClick: () => app.loadDeferredGif(fileId),
    });
  }
  return buttons;
};

export const ImageButtons = ({
  app,
  files,
}: {
  app: AppClassProperties;
  files: BinaryFiles;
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

  const buttonsById = new Map<ExcalidrawImageElement["id"], ImageButton[]>();
  const stacks: ImageButtonStack[] = [];
  for (const element of app.scene.getNonDeletedElements()) {
    if (!isInitializedImageElement(element)) {
      continue;
    }
    const buttons = getImageButtons(element, app, files);
    if (buttons.length === 0) {
      continue;
    }
    const box = sceneBoundsToViewportBox(getCommonBounds([element]), appState);
    buttonsById.set(element.id, buttons);
    stacks.push({
      id: element.id,
      left: box.left - appState.offsetLeft,
      top: box.top - appState.offsetTop,
      right: box.right - appState.offsetLeft,
      bottom: box.bottom - appState.offsetTop,
      labels: buttons.map(({ label }) => label),
    });
  }

  const strips =
    TOOLBAR_STRIPS[
      app.editorInterface.formFactor === "phone" ? "phone" : "desktop"
    ];

  return layoutImageButtons(stacks, appState, strips).map(
    ({ id, right, bottom, compact }) => (
      <div
        key={id}
        className="image-buttons"
        style={{ left: right, top: bottom }}
        onPointerDown={(event) => event.stopPropagation()}
      >
        {buttonsById.get(id)!.map(({ type, icon, label, name, onClick }) => (
          <button
            key={type}
            type="button"
            className="image-buttons__button"
            data-testid={`image-button-${type}`}
            aria-label={name}
            title={name}
            style={{
              height: IMAGE_BUTTON_SIZE,
              maxWidth: getImageButtonMaxWidth(label, compact),
            }}
            onClick={onClick}
          >
            {icon}
            {!compact && <span>{label}</span>}
          </button>
        ))}
      </div>
    ),
  );
};
