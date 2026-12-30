/**
 * @param func handler taking at most single parameter (event).
 */

import { version as ReactVersion } from "react";
import { flushSync, unstable_batchedUpdates } from "react-dom";

import { throttleRAF } from "@excalidraw/common";

/**
 * MyOC: React puts off the update of a gesture until after the frame that the
 * browser is about to show, so each pan, zoom and drag is one frame late. While
 * an editor is in this set, the update of a gesture is in that frame. Only for a
 * renderer whose draw is cheap.
 */
export const promptEditors = new Set<object>();

/** frame of the last prompt update: a second one in it would be for nothing */
let promptFrame: unknown = null;

/** Runs the update of a gesture. For an editor in `promptEditors`, the next frame
 * on screen has it. */
export const updatePromptly = (
  editor: object | undefined,
  update: () => void,
) => {
  if (!editor || !promptEditors.has(editor)) {
    unstable_batchedUpdates(update);
    return;
  }
  const frame =
    typeof document === "undefined" ? null : document.timeline?.currentTime;
  if (!frame || frame !== promptFrame) {
    promptFrame = frame;
    flushSync(update);
  } else {
    unstable_batchedUpdates(update);
  }
};

export const withBatchedUpdates = <
  TFunction extends ((event: any) => void) | (() => void),
>(
  func: Parameters<TFunction>["length"] extends 0 | 1 ? TFunction : never,
) =>
  ((event) => {
    unstable_batchedUpdates(func as TFunction, event);
  }) as TFunction;

/**
 * barches React state updates and throttles the calls to a single call per
 * animation frame
 */
export const withBatchedUpdatesThrottled = <
  TFunction extends ((event: any) => void) | (() => void),
>(
  func: Parameters<TFunction>["length"] extends 0 | 1 ? TFunction : never,
  ownerWindow: Window = window,
  /** see `updatePromptly` */
  editor?: object,
) => {
  return throttleRAF<Parameters<TFunction>>(
    // @ts-ignore
    ((event) => {
      // @ts-ignore
      updatePromptly(editor, () => func(event));
    }) as TFunction,
    ownerWindow,
  );
};

export const isRenderThrottlingEnabled = (() => {
  // we don't want to throttle in react < 18 because of #5439 and it was
  // getting more complex to maintain the fix
  let IS_REACT_18_AND_UP: boolean;
  try {
    const version = ReactVersion.split(".");
    IS_REACT_18_AND_UP = Number(version[0]) > 17;
  } catch {
    IS_REACT_18_AND_UP = false;
  }

  let hasWarned = false;

  return () => {
    if (window.EXCALIDRAW_THROTTLE_RENDER === true) {
      if (!IS_REACT_18_AND_UP) {
        if (!hasWarned) {
          hasWarned = true;
          console.warn(
            "Excalidraw: render throttling is disabled on React versions < 18.",
          );
        }
        return false;
      }
      return true;
    }
    return false;
  };
})();
