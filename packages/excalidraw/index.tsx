import React, {
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";

import {
  applyDarkModeFilter,
  DEFAULT_IMAGE_OPTIONS,
  getStrokeWidthByKey,
  isShallowEqual,
} from "@excalidraw/common";

import { resolveViewRotationOptions } from "./components/App.rotate";
import App, {
  ExcalidrawAPIContext,
  ExcalidrawAPISetContext,
} from "./components/App";
import { InitializeApp } from "./components/InitializeApp";
import Footer from "./components/footer/FooterCenter";
import MainMenu from "./components/main-menu/MainMenu";
import WelcomeScreen from "./components/welcome-screen/WelcomeScreen";
import { defaultLang } from "./i18n";
import {
  useAppStateValue as _useAppStateValue,
  useOnAppStateChange as _useOnAppStateChange,
} from "./hooks/useAppStateValue";
import { EditorJotaiProvider, editorJotaiStore } from "./editor-jotai";
import polyfill from "./polyfill";

import "./css/app.scss";
import "./css/styles.scss";
import "./fonts/fonts.css";

import type {
  AppProps,
  AppState,
  ExcalidrawImperativeAPI,
  ExcalidrawProps,
  UIConfig,
  UIOptions,
} from "./types";

polyfill();

/**
 * Stateless provider that allows `useExcalidrawAPI()` (and hooks built
 * on it, such as `useAppStateValue()` and `useOnAppStateChange()`) to work
 * outside the <Excalidraw> component tree.
 */
export const ExcalidrawAPIProvider = ({
  children,
}: {
  children: React.ReactNode;
}) => {
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  return (
    <ExcalidrawAPIContext.Provider value={api}>
      <ExcalidrawAPISetContext.Provider value={setApi}>
        {children}
      </ExcalidrawAPISetContext.Provider>
    </ExcalidrawAPIContext.Provider>
  );
};

const ExcalidrawBase = (props: ExcalidrawProps) => {
  const {
    className,
    ownerDocument = document,
    renderEnvironment,
    onChange,
    onIncrement,
    initialData,
    initialState,
    onExcalidrawAPI,
    onMount,
    onUnmount,
    onInitialize,
    isCollaborating = false,
    onPointerUpdate,
    renderTopLeftUI,
    renderTopRightUI,
    langCode = defaultLang.code,
    viewModeEnabled,
    viewModeOnly,
    interaction,
    ui,
    activeTool,
    gridModeEnabled,
    dotGrid,
    theme,
    renderCustomizations,
    name,
    editorPreferences,
    onEditorPreferencesChange,
    keymap,
    onOpenKeyboardShortcuts,
    onPaste,
    viewModeImageInsertBehavior,
    onViewModeImageInsertRejected,
    onBeforeInsertFiles,
    rereadFile,
    knownImageCopies,
    mediumImages,
    hostBottomInset,
    onPicturesLost,
    renderer,
    onRendererFallback,
    onError,
    detectScroll = true,
    handleKeyboardGlobally = false,
    autoFocus = false,
    compressImageFile,
    generateIdForFile,
    onLinkOpen,
    generateLinkForSelection,
    onPointerDown,
    onPointerUp,
    onScrollChange,
    onUserFollow,
    userToFollow,
    onDuplicate,
    imageContextMenuItems,
    onSpoileredFilesChange,
    children,
    validateEmbeddable,
    renderEmbeddable,
    googleFonts,
    showDeprecatedFonts,
    wheelZoomsOnDefault,
    viewRotationEnabled = true,
    viewRotationOptions,
    strokeColorTopPicks,
    backgroundColorTopPicks,
    renderScrollbars,
    viewportStatusFrame,
    imageOptions,
    showDropEventDebugAlert,
    uiLayout,
  } = props;

  // FIXME normalize/set defaults in parent component so that the memo resolver
  // compares the same values
  const UIOptions: AppProps["UIOptions"] = {
    ...props.UIOptions,
    tools: {
      image: props.UIOptions?.tools?.image ?? true,
    },
  };

  const normalizedImageOptions: AppProps["imageOptions"] = {
    maxFileSizeBytes:
      imageOptions?.maxFileSizeBytes ?? DEFAULT_IMAGE_OPTIONS.maxFileSizeBytes,
    maxWidthOrHeight:
      imageOptions?.maxWidthOrHeight ?? DEFAULT_IMAGE_OPTIONS.maxWidthOrHeight,
    gifAutoDecodeMaxFileSizeBytes:
      imageOptions?.gifAutoDecodeMaxFileSizeBytes ??
      DEFAULT_IMAGE_OPTIONS.gifAutoDecodeMaxFileSizeBytes,
    placeholderTransitionDuration:
      imageOptions?.placeholderTransitionDuration ??
      DEFAULT_IMAGE_OPTIONS.placeholderTransitionDuration,
    decodeOneByOne:
      imageOptions?.decodeOneByOne ?? DEFAULT_IMAGE_OPTIONS.decodeOneByOne,
  };

  const setExcalidrawAPI = useContext(ExcalidrawAPISetContext);

  const onExcalidrawAPIRef = useRef(onExcalidrawAPI);
  onExcalidrawAPIRef.current = onExcalidrawAPI;

  const handleExcalidrawAPI = useCallback(
    (api: ExcalidrawImperativeAPI | null) => {
      setExcalidrawAPI?.(api);
      onExcalidrawAPIRef.current?.(api);
    },
    [setExcalidrawAPI],
  );

  // whether the browser's own zoom is kept available while the editor is
  // non-interactive (with navigation allowed, pinch is consumed by the
  // editor instead, which relies on the pinch prevention below)
  const browserZoomAllowed =
    typeof interaction === "object" &&
    interaction !== null &&
    interaction.enabled?.browserZoom === true &&
    interaction.enabled?.navigation !== true;

  useEffect(() => {
    const importPolyfill = async () => {
      //@ts-ignore
      await import("canvas-roundrect-polyfill");
    };

    importPolyfill();

    if (browserZoomAllowed) {
      return;
    }

    // Block pinch-zooming on iOS outside of the content area
    const handleTouchMove = (event: TouchEvent) => {
      // @ts-ignore
      if (typeof event.scale === "number" && event.scale !== 1) {
        event.preventDefault();
      }
    };

    ownerDocument.addEventListener("touchmove", handleTouchMove, {
      passive: false,
    });

    return () => {
      ownerDocument.removeEventListener("touchmove", handleTouchMove);
    };
  }, [browserZoomAllowed, ownerDocument]);

  return (
    <EditorJotaiProvider store={editorJotaiStore}>
      <InitializeApp langCode={langCode} theme={theme}>
        <App
          className={className}
          ownerDocument={ownerDocument}
          renderEnvironment={renderEnvironment}
          onChange={onChange}
          onIncrement={onIncrement}
          initialData={initialData}
          initialState={initialState}
          onExcalidrawAPI={handleExcalidrawAPI}
          onMount={onMount}
          onUnmount={onUnmount}
          onInitialize={onInitialize}
          isCollaborating={isCollaborating}
          onPointerUpdate={onPointerUpdate}
          renderTopLeftUI={renderTopLeftUI}
          renderTopRightUI={renderTopRightUI}
          langCode={langCode}
          viewModeEnabled={viewModeEnabled}
          viewModeOnly={viewModeOnly}
          interaction={interaction}
          ui={ui}
          activeTool={activeTool}
          gridModeEnabled={gridModeEnabled}
          dotGrid={dotGrid}
          theme={theme}
          renderCustomizations={renderCustomizations}
          name={name}
          editorPreferences={editorPreferences}
          onEditorPreferencesChange={onEditorPreferencesChange}
          keymap={keymap}
          onOpenKeyboardShortcuts={onOpenKeyboardShortcuts}
          UIOptions={UIOptions}
          onPaste={onPaste}
          viewModeImageInsertBehavior={viewModeImageInsertBehavior}
          onViewModeImageInsertRejected={onViewModeImageInsertRejected}
          onBeforeInsertFiles={onBeforeInsertFiles}
          rereadFile={rereadFile}
          knownImageCopies={knownImageCopies}
          mediumImages={mediumImages}
          hostBottomInset={hostBottomInset}
          onPicturesLost={onPicturesLost}
          renderer={renderer}
          onRendererFallback={onRendererFallback}
          onError={onError}
          detectScroll={detectScroll}
          handleKeyboardGlobally={handleKeyboardGlobally}
          autoFocus={autoFocus}
          compressImageFile={compressImageFile}
          generateIdForFile={generateIdForFile}
          onLinkOpen={onLinkOpen}
          generateLinkForSelection={generateLinkForSelection}
          onPointerDown={onPointerDown}
          onPointerUp={onPointerUp}
          onScrollChange={onScrollChange}
          onUserFollow={onUserFollow}
          userToFollow={userToFollow}
          onDuplicate={onDuplicate}
          imageContextMenuItems={imageContextMenuItems}
          onSpoileredFilesChange={onSpoileredFilesChange}
          validateEmbeddable={validateEmbeddable}
          renderEmbeddable={renderEmbeddable}
          googleFonts={googleFonts}
          showDeprecatedFonts={showDeprecatedFonts}
          wheelZoomsOnDefault={wheelZoomsOnDefault}
          viewRotationEnabled={viewRotationEnabled}
          viewRotationOptions={viewRotationOptions}
          strokeColorTopPicks={strokeColorTopPicks}
          backgroundColorTopPicks={backgroundColorTopPicks}
          renderScrollbars={renderScrollbars}
          viewportStatusFrame={viewportStatusFrame}
          imageOptions={normalizedImageOptions}
          showDropEventDebugAlert={showDropEventDebugAlert}
          uiLayout={uiLayout}
        >
          {children}
        </App>
      </InitializeApp>
    </EditorJotaiProvider>
  );
};

/** The same controls enabled. */
const isUIConfigSame = (prev: UIConfig, next: UIConfig) => {
  const prevControls: Record<string, boolean | undefined> = prev.enabled;
  const nextControls: Record<string, boolean | undefined> = next.enabled;
  return [
    ...new Set([...Object.keys(prevControls), ...Object.keys(nextControls)]),
  ].every((control) => !!prevControls[control] === !!nextControls[control]);
};

const areEqual = (prevProps: ExcalidrawProps, nextProps: ExcalidrawProps) => {
  // short-circuit early
  if (prevProps.children !== nextProps.children) {
    return false;
  }

  const {
    initialData: prevInitialData,
    UIOptions: prevUIOptions = {},
    imageOptions: prevImageOptions,
    interaction: prevInteraction,
    ui: prevUI,
    activeTool: prevActiveTool,
    dotGrid: prevDotGrid,
    viewRotationOptions: prevViewRotationOptions,
    ...prev
  } = prevProps;
  const {
    initialData: nextInitialData,
    UIOptions: nextUIOptions = {},
    imageOptions: nextImageOptions,
    interaction: nextInteraction,
    ui: nextUI,
    activeTool: nextActiveTool,
    dotGrid: nextDotGrid,
    viewRotationOptions: nextViewRotationOptions,
    ...next
  } = nextProps;

  // compare `activeTool` semantically so that hosts inlining the object
  // (`activeTool={{ type: "laser" }}`) don't bust the memo every render
  const isActiveToolSame =
    prevActiveTool === nextActiveTool ||
    (prevActiveTool?.type === nextActiveTool?.type &&
      (prevActiveTool?.type === "custom" ? prevActiveTool.customType : null) ===
        (nextActiveTool?.type === "custom" ? nextActiveTool.customType : null));

  if (!isActiveToolSame) {
    return false;
  }

  // compare `dotGrid` by value so that hosts inlining the object
  // (`dotGrid={{ strength: 0.5 }}`) don't bust the memo every render. A
  // `style` function is compared by reference.
  const prevDotGridStyle = prevDotGrid?.style;
  const nextDotGridStyle = nextDotGrid?.style;
  const isDotGridSame =
    prevDotGrid === nextDotGrid ||
    ((prevDotGrid?.enabled ?? true) === (nextDotGrid?.enabled ?? true) &&
      prevDotGrid?.strength === nextDotGrid?.strength &&
      (prevDotGridStyle === nextDotGridStyle ||
        (typeof prevDotGridStyle === "object" &&
          typeof nextDotGridStyle === "object" &&
          isShallowEqual(prevDotGridStyle, nextDotGridStyle))));

  if (!isDotGridSame) {
    return false;
  }

  // by value too, for hosts that inline it
  if (
    !isShallowEqual(
      resolveViewRotationOptions(prevViewRotationOptions),
      resolveViewRotationOptions(nextViewRotationOptions),
    )
  ) {
    return false;
  }

  // compare `interaction` semantically so that hosts inlining the config
  // object (`interaction={{ enabled: { links: true } }}`) don't bust the
  // memo every render
  const isInteractionSame =
    prevInteraction === nextInteraction ||
    (typeof prevInteraction === "object" &&
      prevInteraction !== null &&
      typeof nextInteraction === "object" &&
      nextInteraction !== null &&
      !!prevInteraction.enabled?.links === !!nextInteraction.enabled?.links &&
      !!prevInteraction.enabled?.embeds === !!nextInteraction.enabled?.embeds &&
      !!prevInteraction.enabled?.interactiveContent ===
        !!nextInteraction.enabled?.interactiveContent &&
      !!prevInteraction.enabled?.navigation ===
        !!nextInteraction.enabled?.navigation &&
      !!prevInteraction.enabled?.browserZoom ===
        !!nextInteraction.enabled?.browserZoom &&
      !!prevInteraction.enabled?.tools?.laser ===
        !!nextInteraction.enabled?.tools?.laser &&
      !!prevInteraction.enabled?.tools?.custom ===
        !!nextInteraction.enabled?.tools?.custom);

  if (!isInteractionSame) {
    return false;
  }

  // compare `ui` semantically so that hosts inlining the config object don't
  // bust the memo every render
  const isUISame =
    prevUI === nextUI ||
    (typeof prevUI === "object" &&
      prevUI !== null &&
      typeof nextUI === "object" &&
      nextUI !== null &&
      isUIConfigSame(prevUI, nextUI));

  if (!isUISame) {
    return false;
  }

  // comparing UIOptions
  const prevUIOptionsKeys = Object.keys(prevUIOptions) as (keyof UIOptions)[];
  const nextUIOptionsKeys = Object.keys(nextUIOptions) as (keyof UIOptions)[];

  if (prevUIOptionsKeys.length !== nextUIOptionsKeys.length) {
    return false;
  }

  const isUIOptionsSame = prevUIOptionsKeys.every((key) => {
    if (key === "getFormFactor") {
      return true;
    }
    return prevUIOptions[key] === nextUIOptions[key];
  });

  const isImageOptionsSame =
    (prevImageOptions?.maxWidthOrHeight ??
      DEFAULT_IMAGE_OPTIONS.maxWidthOrHeight) ===
      (nextImageOptions?.maxWidthOrHeight ??
        DEFAULT_IMAGE_OPTIONS.maxWidthOrHeight) &&
    (prevImageOptions?.maxFileSizeBytes ??
      DEFAULT_IMAGE_OPTIONS.maxFileSizeBytes) ===
      (nextImageOptions?.maxFileSizeBytes ??
        DEFAULT_IMAGE_OPTIONS.maxFileSizeBytes) &&
    (prevImageOptions?.gifAutoDecodeMaxFileSizeBytes ??
      DEFAULT_IMAGE_OPTIONS.gifAutoDecodeMaxFileSizeBytes) ===
      (nextImageOptions?.gifAutoDecodeMaxFileSizeBytes ??
        DEFAULT_IMAGE_OPTIONS.gifAutoDecodeMaxFileSizeBytes) &&
    (prevImageOptions?.placeholderTransitionDuration ??
      DEFAULT_IMAGE_OPTIONS.placeholderTransitionDuration) ===
      (nextImageOptions?.placeholderTransitionDuration ??
        DEFAULT_IMAGE_OPTIONS.placeholderTransitionDuration) &&
    (prevImageOptions?.decodeOneByOne ??
      DEFAULT_IMAGE_OPTIONS.decodeOneByOne) ===
      (nextImageOptions?.decodeOneByOne ??
        DEFAULT_IMAGE_OPTIONS.decodeOneByOne);

  return isUIOptionsSame && isImageOptionsSame && isShallowEqual(prev, next);
};

export const Excalidraw = React.memo(ExcalidrawBase, areEqual);
Excalidraw.displayName = "Excalidraw";

export {
  configureGifWorkerUrl,
  getSceneVersion,
  hashElementsVersion,
  hashString,
  getNonDeletedElements,
} from "@excalidraw/element";

export { getTextFromElements } from "@excalidraw/element";
export { isInvisiblySmallElement } from "@excalidraw/element";

export { defaultLang, useI18n, languages } from "./i18n";
export {
  UnsupportedImageFileTypeError,
  type UnsupportedImageFileTypeErrorCode,
} from "./errors";
export {
  restoreAppState,
  restoreElement,
  restoreElements,
} from "./data/restore";

export { reconcileElements } from "./data/reconcile";

export { DEFAULT_VIEW_ROTATION_OPTIONS } from "./components/App.rotate";
export type { ViewRotationOptions } from "./components/App.rotate";

export {
  DEFAULT_DOT_GRID_STYLE,
  DEFAULT_DOT_GRID_COLORS,
} from "./renderer/dotGrid";

export { exportScene, exportToClipboard } from "./scene/export";
// MyOC: the object-style export functions, over `exportScene` (deprecated)
export {
  exportToBlob,
  exportToCanvas,
  exportToSvg,
} from "./scene/exportLegacy";

export type {
  ExportSceneData,
  ExportSceneConfig,
  ExportSceneOptions,
} from "./scene/export";

export { serializeAsJSON } from "./data/json";
export { loadFromBlob } from "./data/blob";
export {
  captureDragEventData,
  parseDataTransferEvent,
  parseDragImageMetadata,
} from "./clipboard";
export { isLinearElement } from "@excalidraw/element";

export {
  FONT_FAMILY,
  THEME,
  MIME_TYPES,
  ROUNDNESS,
  DEFAULT_LASER_COLOR,
  UserIdleState,
  normalizeLink,
  sceneCoordsToViewportCoords,
  viewportCoordsToSceneCoords,
  getFormFactor,
  throttleRAF,
} from "@excalidraw/common";

export {
  mutateElement,
  newElementWith,
  bumpVersion,
} from "@excalidraw/element";

export { CaptureUpdateAction } from "@excalidraw/element";

export { Sidebar } from "./components/Sidebar/Sidebar";
export { Button } from "./components/Button";
export {
  ExcalidrawToolbarHint,
  ExcalidrawToolbarItem,
} from "./components/ExcalidrawToolbarItem";
export type { ExcalidrawToolbarItemName } from "./components/ExcalidrawToolbarItem";
export type { ExcalidrawToolbarOverflowItemName } from "./components/Toolbar";
export * from "./components/icons";
export { Footer };
export { MainMenu };
export { Ellipsify } from "./components/Ellipsify";
export {
  useEditorInterface,
  useStylesPanelMode,
  useExcalidrawAPI,
  ExcalidrawAPIContext,
} from "./components/App";

export { WelcomeScreen };

export type {
  ViewportStatusFrame,
  ElementRenderOverride,
  ElementRenderOverrides,
} from "./types";

export { zoomToFitBounds, DEFAULT_OVERSCROLL } from "./viewport";

export {
  getCommonBounds,
  getVisibleSceneBounds,
  convertToExcalidrawElements,
} from "@excalidraw/element";

export { elementsOverlappingBBox } from "@excalidraw/element";

export { getDataURL } from "./data/blob";
export { getReadableFiles, toSerializableFile } from "@excalidraw/element";
export { isElementLink } from "@excalidraw/element";

export { Fonts } from "./fonts/Fonts";
export {
  formatGoogleFontId,
  parseGoogleFontFaceCss,
  parseGoogleFontId,
} from "./fonts/googleFonts";

export { setCustomTextMetricsProvider } from "@excalidraw/element";
export type { RenderEnvironment } from "@excalidraw/element";

export type { EditorInterface } from "@excalidraw/common";

export { getKeymapEntries, formatCombo } from "./keymap";
export type { BindingId, Keymap, KeymapEntry, KeymapGroup } from "./keymap";

export type {
  AlignPreferences,
  ArrangePreferences,
  BeforeInsertFilesRequest,
  BeforeInsertFilesSource,
  CompressImageFile,
  CompressImageFileOpts,
  ExcalidrawCommandCatalogEntry,
  ExcalidrawErrorCode,
  ExcalidrawErrorEvent,
  GoogleFontsConfig,
  EditorPreferences,
  ImageContextMenuItem,
  ImageDownloadErrorStatus,
  ImageDownloadOffer,
  ImageUploadProgressStatus,
  ImageStatus,
  ImageStatusStyle,
  NormalisePreferences,
  SmartZoomPreferences,
  ViewpointFlip,
  ExcalidrawImperativeAPI,
  UIAppState,
  ExcalidrawUICustomItem,
  ExcalidrawUIFormFactorLayout,
  ExcalidrawUIItem,
  ExcalidrawUIItemLayout,
  ExcalidrawUIOrientation,
  ExcalidrawUIRegion,
  ExcalidrawUILayout,
} from "./types";

export type {
  DragImageMetadata,
  ParsedDataTranferList,
  ParsedDataTransferFile,
  DragDataSnapshot,
  RawDragData,
} from "./clipboard";

export {
  renderSpreadsheet,
  tryParseSpreadsheet,
  isSpreadsheetValidForChartType,
} from "./charts";

// -----------------------------------------------------------------------------
// useExcalidrawStateValue() wrapper for host apps for the return type to reflect the
// the potentially `undefined` value for initial render before the excalidrawAPI
// is ready.
//
/**
 * hook that subscribes to specific appState prop(s)
 *
 * @param prop - appState prop(s) to subscribe to, or a selector function.
 * NOTE `prop/selector` is memoized and will not change after initial render
 */
export function useExcalidrawStateValue<K extends keyof AppState>(
  prop: K,
): AppState[K] | undefined;
export function useExcalidrawStateValue<T extends keyof AppState>(
  props: T[],
): AppState | undefined;
export function useExcalidrawStateValue<T>(
  selector: (appState: AppState) => T,
): T | undefined;
export function useExcalidrawStateValue(
  selector:
    | keyof AppState
    | (keyof AppState)[]
    | ((appState: AppState) => unknown),
) {
  return _useAppStateValue(selector as any, false);
}
// -----------------------------------------------------------------------------

export { _useOnAppStateChange as useOnExcalidrawStateChange };

export { applyDarkModeFilter, getStrokeWidthByKey };
