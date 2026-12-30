import {
  CANVAS_SEARCH_TAB,
  DEFAULT_SIDEBAR,
  isSelectionLikeTool,
} from "@excalidraw/common";

import {
  isArrowElement,
  isFlowchartNodeElement,
  isImageElement,
  isLinearElement,
  isLineElement,
  isStickyNoteElement,
  isTextBindableContainer,
  isTextElement,
} from "@excalidraw/element";

import { isNodeInFlowchart } from "@excalidraw/element";

import { round } from "@excalidraw/math";

import type { EditorInterface } from "@excalidraw/common";

import {
  SMART_ZOOM_KEY_HINT,
  smartZoomKeyHeldAtom,
} from "../actions/actionSmartZoom";
import { useAtomValue } from "../editor-jotai";
import { formatCombo, resolveKeys } from "../keymap";
import { t } from "../i18n";
import { getShortcutKey } from "../shortcut";
import { isEraserActive, isRotateViewToolActive } from "../appState";
import { isGridModeEnabled } from "../snapping";

import { useKeymap } from "./App";
import { resolveViewRotationOptions } from "./App.rotate";

import "./HintViewer.scss";

import type { BindingId, Keymap } from "../keymap";
import type { AppClassProperties, UIAppState } from "../types";

interface HintViewerProps {
  appState: UIAppState;
  isMobile: boolean;
  editorInterface: EditorInterface;
  app: AppClassProperties;
}

const getTaggedShortcutKey = (key: string | string[]) =>
  Array.isArray(key)
    ? `<kbd>${key.map(getShortcutKey).join(" + ")}</kbd>`
    : `<kbd>${getShortcutKey(key)}</kbd>`;

/** the keys of a binding as one tag; `null` when the binding has no key */
const getBindingTaggedKey = (id: BindingId, keymap?: Keymap) => {
  const keys = resolveKeys(id, keymap)
    .map((combo) => formatCombo(combo).join(" + "))
    .filter(Boolean);
  return keys.length
    ? `<kbd>${keys.join(` ${t("helpDialog.or")} `)}</kbd>`
    : null;
};

/** MyOC: a touch device has no keyboard or mouse buttons, so its hints name
 * gestures. `isTouchScreen` is set only after the first touch, so the user agent
 * check covers the hints shown before it. */
export const isTouchEditor = (editorInterface: EditorInterface) =>
  editorInterface.isTouchScreen || editorInterface.userAgent.isMobileDevice;

/** MyOC: with the magnet on, the key turns the lock to 15 degrees off */
const getRotateViewHint = (
  appState: UIAppState,
  editorInterface: EditorInterface,
  app: AppClassProperties,
) =>
  isTouchEditor(editorInterface)
    ? t("hints.rotateViewTouch")
    : t(
        appState.objectsSnapModeEnabled
          ? "hints.rotateViewLocked"
          : "hints.rotateView",
        {
          shortcut: getTaggedShortcutKey("CtrlOrCmd"),
          degrees: round(
            resolveViewRotationOptions(app.props.viewRotationOptions).lockStep,
            2,
          ),
        },
      );

const getHints = ({
  appState,
  isMobile,
  editorInterface,
  app,
  keymap,
  altHeld,
}: HintViewerProps & {
  keymap: Keymap | undefined;
  altHeld: boolean;
}): null | string | string[] => {
  const { activeTool, isResizing, isRotating, lastPointerDownWith } = appState;
  const multiMode = appState.multiElement !== null;
  const isTouchDevice = isTouchEditor(editorInterface);

  if (
    appState.openSidebar?.name === DEFAULT_SIDEBAR.name &&
    appState.openSidebar.tab === CANVAS_SEARCH_TAB &&
    appState.searchMatches?.matches.length
  ) {
    return t("hints.dismissSearch", {
      shortcut: getTaggedShortcutKey("Escape"),
    });
  }

  if (appState.openSidebar && !editorInterface.canFitSidebar) {
    return null;
  }

  if (isEraserActive(appState)) {
    return t("hints.eraserRevert", {
      shortcut: getTaggedShortcutKey("Alt"),
    });
  }

  const selectedElements = app.scene.getSelectedElements(appState);

  // creating or dragging arrow point
  if (
    appState.selectedLinearElement?.isDragging &&
    selectedElements[0]?.type === "arrow"
  ) {
    return t("hints.arrowBindModifiers", {
      shortcut_1: getTaggedShortcutKey("Ctrl"),
      shortcut_2: getTaggedShortcutKey("Alt"),
    });
  }

  if (activeTool.type === "arrow" || activeTool.type === "line") {
    if (multiMode) {
      return t("hints.linearElementMulti", {
        shortcut_1: getTaggedShortcutKey("Escape"),
        shortcut_2: getTaggedShortcutKey("Enter"),
      });
    }
    if (activeTool.type === "arrow") {
      const arrowKey = getBindingTaggedKey("tool:arrow", keymap);
      return arrowKey
        ? t("hints.arrowTool", { shortcut: arrowKey })
        : t("hints.linearElement");
    }
    return t("hints.linearElement");
  }

  if (activeTool.type === "freedraw") {
    return t("hints.freeDraw");
  }

  if (activeTool.type === "text") {
    return t("hints.text");
  }

  if (activeTool.type === "embeddable") {
    return t("hints.embeddable");
  }

  if (activeTool.type === "stickynote") {
    return t("hints.stickynote");
  }

  if (activeTool.type === "autoshape") {
    return t("hints.autoshape");
  }

  if (
    isResizing &&
    lastPointerDownWith === "mouse" &&
    selectedElements.length === 1
  ) {
    const targetElement = selectedElements[0];
    if (isLinearElement(targetElement) && targetElement.points.length === 2) {
      return t("hints.lockAngle", {
        shortcut: getTaggedShortcutKey("Shift"),
      });
    }
    if (
      isStickyNoteElement(targetElement) &&
      // a note's corners are proportional by default (Shift frees them); its
      // edges are free by default, so they get the generic hint below
      app.activeResizeHandle?.length === 2
    ) {
      return t("hints.resizeStickyNote", {
        shortcut_1: getTaggedShortcutKey("Shift"),
        shortcut_2: getTaggedShortcutKey("Alt"),
      });
    }
    return isImageElement(targetElement)
      ? t("hints.resizeImage", {
          shortcut_1: getTaggedShortcutKey("Shift"),
          shortcut_2: getTaggedShortcutKey("Alt"),
        })
      : t("hints.resize", {
          shortcut_1: getTaggedShortcutKey("Shift"),
          shortcut_2: getTaggedShortcutKey("Alt"),
        });
  }

  if (isRotating && lastPointerDownWith === "mouse") {
    return t("hints.rotate", {
      shortcut: getTaggedShortcutKey("Shift"),
    });
  }

  if (
    // as the alt-click that cycles it (Shift and Ctrl/Cmd don't re-render
    // the hint, they're read as they are when Alt does)
    altHeld &&
    !app.modifiers.get().shift &&
    !app.modifiers.get().ctrlOrCmd &&
    !isMobile &&
    isSelectionLikeTool(activeTool.type) &&
    !appState.editingTextElement &&
    !appState.selectedElementsAreBeingDragged &&
    app.selectionTool.canCycleSelection()
  ) {
    return t("hints.cycleSelection", {
      shortcut: getTaggedShortcutKey("Alt"),
    });
  }

  const autoResizeKey = getBindingTaggedKey("action:autoResize", keymap);
  const toggleTextAutoResize = autoResizeKey
    ? t("hints.toggleTextAutoResize", { shortcut: autoResizeKey })
    : null;

  // (before the selected text: one just created is selected while edited)
  if (appState.editingTextElement) {
    const finishEditing = t("hints.text_editing", {
      shortcut_1: getTaggedShortcutKey("Escape"),
      shortcut_2: getTaggedShortcutKey(["CtrlOrCmd", "Enter"]),
    });
    // (a label follows its container)
    return appState.editingTextElement.containerId
      ? finishEditing
      : toggleTextAutoResize
      ? [finishEditing, toggleTextAutoResize]
      : finishEditing;
  }

  if (selectedElements.length === 1 && isTextElement(selectedElements[0])) {
    const editText = isTouchDevice
      ? t("hints.text_selected_touch")
      : t("hints.text_selected", {
          shortcut: getTaggedShortcutKey("Enter"),
        });
    // a wrapped text: its handle unwraps it too, but only on desktop
    return selectedElements[0].autoResize || !toggleTextAutoResize
      ? editText
      : [editText, toggleTextAutoResize];
  }

  if (appState.croppingElementId) {
    return t("hints.leaveCropEditor", {
      shortcut_1: getTaggedShortcutKey("Enter"),
      shortcut_2: getTaggedShortcutKey("Escape"),
    });
  }

  if (selectedElements.length === 1 && isImageElement(selectedElements[0])) {
    // MyOC: Keep Smart Zoom and image cropping as separate, explicit hints.
    if (isTouchDevice) {
      return t("hints.enterCropEditor_touch");
    }
    return t("hints.enterCropEditor", {
      shortcut_1: getTaggedShortcutKey("double click"),
      shortcut_2: getTaggedShortcutKey("Enter"),
    });
  }

  if (activeTool.type === "selection") {
    if (
      appState.selectionElement &&
      !selectedElements.length &&
      !appState.editingTextElement &&
      !appState.selectedLinearElement?.isEditing
    ) {
      return t("hints.deepBoxSelect", {
        shortcut: getTaggedShortcutKey("CtrlOrCmd"),
      });
    }

    if (isGridModeEnabled(app) && appState.selectedElementsAreBeingDragged) {
      return t("hints.disableSnapping", {
        shortcut: getTaggedShortcutKey("CtrlOrCmd"),
      });
    }

    // MyOC: The canvas-panning translation may contain a deliberate newline;
    // HintViewer.scss preserves it inside the hint badge.
    if (!selectedElements.length && !isMobile && !isTouchDevice) {
      return t("hints.canvasPanning", {
        shortcut_1: getTaggedShortcutKey(t("keys.mmb")),
        shortcut_2: getTaggedShortcutKey("Space"),
      });
    }

    if (selectedElements.length === 1) {
      if (isLinearElement(selectedElements[0])) {
        if (
          isArrowElement(selectedElements[0]) &&
          appState.selectedLinearElement?.elementId ===
            selectedElements[0].id &&
          (appState.selectedLinearElement.hoverPointIndex === 0 ||
            appState.selectedLinearElement.hoverPointIndex ===
              selectedElements[0].points.length - 1)
        ) {
          return t("hints.toggleArrowhead");
        }
        if (appState.selectedLinearElement?.isEditing) {
          const duplicateKey = getBindingTaggedKey(
            "action:duplicateSelection",
            keymap,
          );
          return appState.selectedLinearElement.selectedPointsIndices &&
            duplicateKey
            ? t("hints.lineEditor_pointSelected", {
                shortcut_1: getTaggedShortcutKey("Delete"),
                shortcut_2: duplicateKey,
              })
            : t("hints.lineEditor_nothingSelected", {
                shortcut_1: getTaggedShortcutKey("Shift"),
                shortcut_2: getTaggedShortcutKey("Alt"),
              });
        }
        return isLineElement(selectedElements[0])
          ? t("hints.lineEditor_line_info", {
              shortcut: getTaggedShortcutKey("Enter"),
            })
          : t("hints.lineEditor_info", {
              shortcut_1: getTaggedShortcutKey("CtrlOrCmd"),
              shortcut_2: getTaggedShortcutKey(["CtrlOrCmd", "Enter"]),
            });
      }
      if (
        !appState.newElement &&
        !appState.selectedElementsAreBeingDragged &&
        isTextBindableContainer(selectedElements[0])
      ) {
        const bindTextToElement = t("hints.bindTextToElement", {
          shortcut: getTaggedShortcutKey("Enter"),
        });
        const createFlowchart = t("hints.createFlowchart", {
          shortcut: getTaggedShortcutKey(["CtrlOrCmd", "↑↓"]),
        });
        if (isFlowchartNodeElement(selectedElements[0])) {
          if (
            isNodeInFlowchart(
              selectedElements[0],
              app.scene.getNonDeletedElementsMap(),
            )
          ) {
            return [bindTextToElement, createFlowchart];
          }

          return [bindTextToElement, createFlowchart];
        }

        return bindTextToElement;
      }
    }
  }

  return null;
};

export const HintViewer = ({
  appState,
  isMobile,
  editorInterface,
  app,
}: HintViewerProps) => {
  const smartZoomKeyHeld = useAtomValue(smartZoomKeyHeldAtom);
  const keymap = useKeymap();
  const altHeld = app.modifiers.useHeld("alt");
  const { areKeysHeld: areRotateViewKeysHeld } = app.rotate.useStatus();
  // MyOC: Held-F guidance must remain available in view mode as well as edit
  // mode, where the regular contextual hints are intentionally hidden. It is
  // also shown when the user turned the regular toolbar hints off. The hint of
  // the rotate view tool shows in view mode, too, where the tool works.
  const hints = smartZoomKeyHeld
    ? SMART_ZOOM_KEY_HINT
    : !appState.showHints
    ? null
    : areRotateViewKeysHeld || isRotateViewToolActive(appState)
    ? getRotateViewHint(appState, editorInterface, app)
    : appState.viewModeEnabled
    ? null
    : getHints({
        appState,
        isMobile,
        editorInterface,
        app,
        keymap,
        altHeld,
      });

  if (!hints) {
    return null;
  }

  const hint = Array.isArray(hints)
    ? hints.map((hint) => hint.replace(/\. ?$/, "")).join(", ")
    : hints;

  const hintJSX = hint.split(/(<kbd>[^<]+<\/kbd>)/g).map((part, index) => {
    if (index % 2 === 1) {
      const shortcutMatch =
        part[0] === "<" && part.match(/^<kbd>([^<]+)<\/kbd>$/);
      return <kbd key={index}>{shortcutMatch ? shortcutMatch[1] : part}</kbd>;
    }
    return part;
  });

  return (
    <div className="HintViewer">
      <span>{hintJSX}</span>
    </div>
  );
};
