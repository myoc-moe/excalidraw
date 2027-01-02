import { KEYS, MIME_TYPES, isFirefox } from "@excalidraw/common";

import { CaptureUpdateAction } from "@excalidraw/element";

import {
  copyToClipboard,
  createPasteEvent,
  getPendingCopy,
  readSystemClipboard,
} from "../clipboard";
import { DuplicateIcon, cutIcon } from "../components/icons";
import { t } from "../i18n";

import { actionDeleteSelected } from "./actionDeleteSelected";
import { register } from "./register";

export const actionCopy = register<ClipboardEvent | null>({
  name: "copy",
  label: "labels.copy",
  icon: DuplicateIcon,
  perform: async (elements, appState, event, app) => {
    const elementsToCopy = app.scene.getSelectedElements({
      selectedElementIds: appState.selectedElementIds,
      includeBoundTextElement: true,
      includeElementsInFrames: true,
    });
    if (!elementsToCopy.length) {
      // keep what the user copied before
      return false;
    }

    try {
      await copyToClipboard(
        elementsToCopy,
        app.files,
        event,
        app.props.rereadFile,
        app.props.knownImageCopies?.createKey,
      );
    } catch (error: any) {
      app.reportError({ code: "copyFailed", message: error.message, error });
      return {
        captureUpdate: CaptureUpdateAction.EVENTUALLY,
      };
    }

    return {
      captureUpdate: CaptureUpdateAction.EVENTUALLY,
    };
  },
  // MyOC: Handle keyboard copy at keydown so async ClipboardItem writes use
  // the keyboard gesture instead of relying on the native copy-event fallback.
  keyTest: (event) => event[KEYS.CTRL_OR_CMD] && event.key === KEYS.C,
});

export const actionPaste = register({
  name: "paste",
  label: "labels.paste",
  perform: async (elements, appState, data, app) => {
    let types;
    try {
      const pendingCopy = getPendingCopy();
      // no `await` without a pending copy: Safari reads the clipboard only in
      // the gesture itself
      const pendingJSON = pendingCopy && (await pendingCopy.catch(() => null));
      types = pendingJSON
        ? { [MIME_TYPES.excalidrawClipboard]: pendingJSON }
        : await readSystemClipboard(app.clipboard.isKnownCopy);
    } catch (error: any) {
      if (error.name === "AbortError" || error.name === "NotAllowedError") {
        // user probably aborted the action. Though not 100% sure, it's best
        // to not annoy them with an error message.
        return false;
      }

      console.error(`actionPaste ${error.name}: ${error.message}`);

      app.reportError({
        code: "pasteReadFailed",
        message: isFirefox
          ? t("hints.firefox_clipboard_write")
          : t("errors.asyncPasteFailedOnRead"),
        error,
      });
      return {
        captureUpdate: CaptureUpdateAction.EVENTUALLY,
      };
    }

    try {
      app.clipboard.pasteFromClipboard(createPasteEvent({ types }));
    } catch (error: any) {
      console.error(error);
      app.reportError({
        code: "pasteParseFailed",
        message: t("errors.asyncPasteFailedOnParse"),
        error,
      });
      return {
        captureUpdate: CaptureUpdateAction.EVENTUALLY,
      };
    }

    return {
      captureUpdate: CaptureUpdateAction.EVENTUALLY,
    };
  },
  // don't supply a shortcut since we handle this conditionally via onCopy event
  keyTest: undefined,
});

export const actionCut = register<ClipboardEvent | null>({
  name: "cut",
  label: "labels.cut",
  icon: cutIcon,
  perform: (elements, appState, event, app) => {
    actionCopy.perform(elements, appState, event, app);
    // the cut frame's children are on the clipboard with it, so go with it
    return actionDeleteSelected.perform(
      elements,
      appState,
      { withFrameChildren: true },
      app,
    );
  },
  keyTest: (event) => event[KEYS.CTRL_OR_CMD] && event.key === KEYS.X,
});
