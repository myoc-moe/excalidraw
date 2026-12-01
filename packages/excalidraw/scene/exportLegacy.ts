/**
 * MyOC: the object-style export functions of `@excalidraw/utils`
 * (`exportToCanvas`, `exportToBlob`, `exportToSvg`), kept for hosts written
 * against them. Upstream replaced them with `exportScene` (#12347); these
 * translate their options to `exportScene`.
 *
 * Differences to the old functions:
 * - `getDimensions` only sets the scale: the size it returns is ignored.
 * - `maxWidthOrHeight` follows `exportScene` (the content fits the size).
 *
 * @deprecated use `exportScene`
 */

import { MIME_TYPES } from "@excalidraw/common";

import type {
  ExcalidrawFrameLikeElement,
  FileId,
  NonDeleted,
  NonDeletedExcalidrawElement,
} from "@excalidraw/element/types";

import { cleanAppStateForExport } from "../appState";
import { restoreAppState } from "../data/restore";

import { exportScene, getExportConfigFromAppState } from "./export";

import type { ExportSceneConfig, ExportSceneData } from "./export";
import type { AppState, BinaryFiles } from "../types";

type LegacyExportOpts = {
  elements: readonly NonDeletedExcalidrawElement[];
  appState?: Partial<Omit<AppState, "offsetTop" | "offsetLeft">>;
  files: BinaryFiles | null;
  maxWidthOrHeight?: number;
  exportingFrame?: NonDeleted<ExcalidrawFrameLikeElement> | null;
  /** images of these files draw the ThumbHash blur (or a grey box) in place
   * of the image. No button or icon. The option changes only the drawn
   * image: the real image data stays in the embedded scene when
   * `exportEmbedScene` is on. */
  spoileredFileIds?: readonly FileId[];
  /** only the returned `scale` is used */
  getDimensions?: (
    width: number,
    height: number,
  ) => { width: number; height: number; scale?: number };
  exportPadding?: number;
};

const toExportScene = ({
  elements,
  appState: inputAppState,
  files,
  maxWidthOrHeight,
  exportingFrame,
  spoileredFileIds,
  getDimensions,
  exportPadding,
}: LegacyExportOpts) => {
  const appState = restoreAppState(inputAppState ?? {}, null);
  const data: ExportSceneData = {
    elements,
    appState: cleanAppStateForExport(appState),
    files,
  };
  const { scale, ...appStateConfig } = getExportConfigFromAppState(appState);
  const config: ExportSceneConfig = maxWidthOrHeight
    ? {
        ...appStateConfig,
        maxWidthOrHeight,
        padding: exportPadding,
        exportingFrame,
        spoileredFileIds,
      }
    : {
        ...appStateConfig,
        scale: getDimensions
          ? (width, height) => getDimensions(width, height).scale ?? 1
          : scale,
        padding: exportPadding,
        exportingFrame,
        spoileredFileIds,
      };
  return { data, config, embedScene: appState.exportEmbedScene };
};

/** @deprecated use `exportScene({ type: "canvas" })` */
export const exportToCanvas = (opts: LegacyExportOpts) => {
  const { data, config } = toExportScene(opts);
  return exportScene({ type: "canvas", data, config });
};

/** @deprecated use `exportScene({ type: "png" | "jpeg" })` */
export const exportToBlob = (
  opts: LegacyExportOpts & {
    mimeType?: string;
    quality?: number;
  },
) => {
  const { data, config, embedScene } = toExportScene(opts);
  const mimeType =
    // typo in MIME type (should be "jpeg")
    opts.mimeType === "image/jpg" ? MIME_TYPES.jpg : opts.mimeType;
  if (mimeType === MIME_TYPES.jpg) {
    return exportScene({
      type: "jpeg",
      data,
      config: { ...config, quality: opts.quality },
    });
  }
  return exportScene({
    type: "png",
    data,
    config: {
      ...config,
      embedScene,
    },
  });
};

/** @deprecated use `exportScene({ type: "svg" })` */
export const exportToSvg = (
  opts: Omit<LegacyExportOpts, "getDimensions"> & {
    renderEmbeddables?: boolean;
    skipInliningFonts?: true;
    reuseImages?: boolean;
  },
) => {
  const { data, config, embedScene } = toExportScene(opts);
  return exportScene({
    type: "svg",
    data,
    config: {
      ...config,
      embedScene,
      renderEmbeddables: opts.renderEmbeddables,
      skipInliningFonts: opts.skipInliningFonts,
      reuseImages: opts.reuseImages,
    },
  });
};
