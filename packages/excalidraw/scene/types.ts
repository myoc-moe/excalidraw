import type {
  UserIdleState,
  EditorInterface,
  ViewpointFlip,
} from "@excalidraw/common";
import type {
  ExcalidrawElement,
  ExcalidrawImageElement,
  FileId,
  ExcalidrawFrameLikeElement,
  NonDeletedElementsMap,
  NonDeletedExcalidrawElement,
  NonDeletedSceneElementsMap,
} from "@excalidraw/element/types";

import type { MakeBrand } from "@excalidraw/common/utility-types";
import type { RenderEnvironment } from "@excalidraw/element/renderEnvironment";
import type { Radians } from "@excalidraw/math";

import type { SelectionStyle } from "../renderer/helpers";
import type { SceneRenderer } from "../renderer/sceneRenderer";
import type { Matrix } from "../renderer/viewMatrix";
import type {
  AppClassProperties,
  AppState,
  EmbedsValidationStatus,
  ElementRenderOverrides,
  ElementsPendingErasure,
  InteractiveCanvasAppState,
  StaticCanvasAppState,
  SocketId,
  PendingExcalidrawElements,
} from "../types";
import type { RoughCanvas } from "roughjs/bin/canvas";
import type { Drawable } from "roughjs/bin/core";

export type RenderableElementsMap = NonDeletedElementsMap &
  MakeBrand<"RenderableElementsMap">;

/** MyOC: the spoiler input that the canvas and the SVG render share. A
 * predicate, not a set of ids: the App reads its live map through it, so the
 * render config keeps one identity and has no copy to keep in sync. */
export type SpoilerRenderConfig = {
  /** images of a hidden file draw only the cover (the ThumbHash blur or the
   grey box), never the image */
  isFileHidden: (fileId: FileId) => boolean;
};

export type StaticCanvasSpoilerConfig = SpoilerRenderConfig & {
  /** the "Show spoiler" button of the screen render. Null for an export and
   when the editor takes no input, which draw no button. */
  overlay: {
    /** the localized label of the button */
    label: string;
    /** the id of the image whose button is under the pointer. A getter, so
     that a hover change repaints with no App render. */
    getHoveredElementId: () => ExcalidrawElement["id"] | null;
    /** true while a centre status (download progress or error) of the
     interactive canvas owns the centre of the images of this file. Those
     images draw no icon and no button, only the cover. */
    hasCenterStatus: (fileId: FileId) => boolean;
    /** the orientation of the view, which the overlay cancels so that it
     stays level and unmirrored on screen */
    viewpointFlip: ViewpointFlip;
    viewpointRotation: Radians;
  } | null;
};

/** MyOC: see `ZoomRedraw` */
export interface ZoomRedrawRenderConfig {
  /** Called before each draw of the scene, and with `isDrawn` off when its
   last drawing is only moved. */
  prepare: (
    scene: Pick<
      StaticSceneRenderConfig,
      | "visibleElements"
      | "elementsMap"
      | "allElementsMap"
      | "renderConfig"
      | "appState"
    >,
    step: {
      isDrawn: boolean;
      isPanning: boolean;
      /** see `CanvasLayersRenderConfig` */
      isMissing: (element: NonDeletedExcalidrawElement) => boolean;
    },
  ) => void;
  /** whether the scene shows only the placeholder of the image now, because it
   was never drawn */
  isNewImage: (
    element: ExcalidrawElement,
    renderConfig: StaticCanvasRenderConfig,
    zoom: number,
  ) => boolean;
  /** whether to draw the element from its bitmap of another zoom level, or
   the placeholder when it has none */
  isPending: (element: ExcalidrawElement) => boolean;
  hasPending: () => boolean;
  /** Called for each bitmap that is drawn. Gives a smaller copy of the image
   with enough pixels for the zoom level, if there is one. */
  getReducedImage: (
    element: ExcalidrawElement,
    renderConfig: StaticCanvasRenderConfig,
    zoom: number,
  ) => ImageBitmap | HTMLCanvasElement | undefined;
}

/** MyOC: see `CanvasLayers` */
export interface CanvasLayersRenderConfig {
  /** Called before each draw of the scene. Gives what to draw, or null when
   the scene needs no draw. */
  update: (scene: LayeredSceneRenderConfig) => SceneDrawing | null;
  /** MyOC spike: draws only what lies under the elements */
  updateGround: (scene: LayeredSceneRenderConfig) => void;
  /** whether the user moves the view by hand now, without a zoom */
  isPanning: () => boolean;
  /** whether neither the last drawing nor the overview shows the element, or
   only a placeholder of it */
  isMissing: (element: NonDeletedExcalidrawElement) => boolean;
  /** Call it when a draw failed. Frees the memory and tries again. */
  recover: () => void;
}

/** MyOC: a drawing on the scene canvas */
export type SceneDrawing = Readonly<{
  /** From the view to the canvas, when the canvas shows more than the view. It
   keeps its size, so the drawing is softer then. */
  shrink: Matrix | null;
  visibleElements: readonly NonDeletedExcalidrawElement[];
}>;

export type StaticSceneLayers = {
  canvasLayers: CanvasLayersRenderConfig;
  /** changes with everything that changes the picture of an element */
  content: number;
  /** changes with everything but the view that the scene canvas shows: with
   `content`, and also e.g. with each frame of a GIF or with the selection */
  frame: number;
};

export type LayeredSceneRenderConfig = StaticSceneRenderConfig & {
  layers: StaticSceneLayers;
};

export type StaticCanvasRenderConfig = {
  canvasBackgroundColor: AppState["viewBackgroundColor"];
  /**
   * Backing-store scale the target canvas was bootstrapped with -- the owner
   * window's devicePixelRatio when rendering into the editor, exportScale when
   * exporting. Element caches are built and blitted at this ratio, so it must
   * be the same value passed as `StaticSceneRenderConfig["scale"]`.
   */
  scale: number;
  /**
   * Host environment that creates the canvases and images this render
   * rasterizes (per-editor owner window in the app; the export's
   * `config.environment` when exporting). Defaults to the browser's.
   */
  renderEnvironment?: RenderEnvironment;
  /** export only: clips everything drawn to this frame (square corners) */
  clipToFrame?: ExcalidrawFrameLikeElement | null;
  // extra options passed to the renderer
  // ---------------------------------------------------------------------------
  imageCache: AppClassProperties["imageCache"];
  getGifFrameIndex?: (element: ExcalidrawImageElement) => number | undefined;
  imageTransitionDuration?: number;
  /** MyOC: hidden spoilered files. Not set for an export with no listed
   files (the App always sets it). */
  spoiler?: StaticCanvasSpoilerConfig;
  renderGrid: boolean;
  /** MyOC: canvas dots. @default false */
  renderDotGrid?: boolean;
  /** MyOC: multiplies the alpha of the dot colors, 0-1. @default 1 */
  dotGridStrength?: number;
  /** MyOC: the resolved `dotGrid.style` (flat, so the canvas memo compares it
   * by value). Unset fields use `DEFAULT_DOT_GRID_STYLE`. */
  dotGridSpacing?: number;
  dotGridBoldEvery?: number;
  dotGridRadius?: number;
  dotGridBoldRadius?: number;
  /** MyOC: dot colors (CSS colors with alpha): the style's, else the CSS vars
   * `--color-dot-grid` and `--color-dot-grid-bold` */
  dotGridColor?: string;
  dotGridBoldColor?: string;
  /** whether to render link icons on elements with links (never rendered
   when exporting). @default true */
  renderLinks?: boolean;
  /** when exporting the behavior is slightly different (e.g. we can't use
   CSS filters), and we disable render optimizations for best output */
  isExporting: boolean;
  embedsValidationStatus: EmbedsValidationStatus;
  elementsPendingErasure: ElementsPendingErasure;
  pendingFlowchartNodes: PendingExcalidrawElements | null;
  theme: AppState["theme"];
  gridColorBold?: string;
  gridColorRegular?: string;
  elementRenderOverrides?: ElementRenderOverrides;
  /** MyOC: spreads the redraw after a zoom over several frames. Only the
   static canvas of an editor sets it, an export never does. */
  zoomRedraw?: ZoomRedrawRenderConfig | null;
  /** MyOC: when set, no element bitmap is made. Called once for each element
   that has none:
   - `direct`: draw it without a bitmap, as for an export
   - `withhold`: leave it out, but show the placeholder of an image */
  getMissingBitmapMode?: (
    element: NonDeletedExcalidrawElement,
  ) => "direct" | "withhold";
};

export type SVGRenderConfig = {
  /**
   * Host environment used for the text measurements this render needs (the
   * SVG itself is built through `exportToSvg`'s owner document). Defaults to
   * the browser's.
   */
  renderEnvironment?: RenderEnvironment;
  offsetX: number;
  offsetY: number;
  isExporting: boolean;
  exportWithDarkMode: boolean;
  renderEmbeddables: boolean;
  frameRendering: AppState["frameRendering"];
  canvasBackgroundColor: AppState["viewBackgroundColor"];
  embedsValidationStatus: EmbedsValidationStatus;
  /**
   * whether to attempt to reuse images as much as possible through symbols
   * (reduces SVG size, but may be incompoatible with some SVG renderers)
   *
   * @default true
   */
  reuseImages: boolean;
  /** MyOC: hidden spoilered files. Not set for an export with no listed
   files (the App always sets it). */
  spoiler?: SpoilerRenderConfig;
  theme: AppState["theme"];
};

export type InteractiveCanvasRenderConfig = {
  // collab-related state
  // ---------------------------------------------------------------------------
  remoteSelectedElementIds: Map<ExcalidrawElement["id"], SocketId[]>;
  remotePointerViewportCoords: Map<SocketId, { x: number; y: number }>;
  remotePointerUserStates: Map<SocketId, UserIdleState>;
  remotePointerUsernames: Map<SocketId, string>;
  remotePointerButton: Map<SocketId, string | undefined>;
  selectionColor: string;
  /** MyOC: width, gap and ring of the local selection border, and the fill of
   * the drag selection box */
  selectionStyle: SelectionStyle;
  lastViewportPosition: { x: number; y: number };
  // extra options passed to the renderer
  // ---------------------------------------------------------------------------
  renderScrollbars?: boolean;
};

export type RenderInteractiveSceneCallback = {
  scrollBars?: ScrollBars;
};

export type StaticSceneRenderConfig = {
  canvas: HTMLCanvasElement;
  rc: RoughCanvas;
  elementsMap: RenderableElementsMap;
  allElementsMap: NonDeletedSceneElementsMap;
  visibleElements: readonly NonDeletedExcalidrawElement[];
  scale: number;
  appState: StaticCanvasAppState;
  renderConfig: StaticCanvasRenderConfig;
  /** MyOC: null when the canvas also shows the background and the grid, as
   for an export */
  layers?: StaticSceneLayers | null;
  /** MyOC spike: draws in place of Canvas 2D, when it can */
  gpu?: SceneRenderer | null;
};

export type InteractiveSceneRenderAnimationState = {
  bindingHighlight: { runtime: number } | undefined;
};

export type InteractiveSceneRenderConfig = {
  app: AppClassProperties;
  canvas: HTMLCanvasElement | null;
  elementsMap: RenderableElementsMap;
  visibleElements: readonly NonDeletedExcalidrawElement[];
  selectedElements: readonly NonDeletedExcalidrawElement[];
  allElementsMap: NonDeletedSceneElementsMap;
  scale: number;
  appState: InteractiveCanvasAppState;
  renderConfig: InteractiveCanvasRenderConfig;
  editorInterface: EditorInterface;
  callback: (data: RenderInteractiveSceneCallback) => void;
  animationState?: InteractiveSceneRenderAnimationState;
  deltaTime: number;
};

export type NewElementSceneRenderConfig = {
  canvas: HTMLCanvasElement | null;
  rc: RoughCanvas;
  newElement: NonDeletedExcalidrawElement | null;
  elementsMap: RenderableElementsMap;
  allElementsMap: NonDeletedSceneElementsMap;
  scale: number;
  appState: AppState;
  renderConfig: StaticCanvasRenderConfig;
};

export type SceneScroll = {
  scrollX: number;
  scrollY: number;
};

export type ScrollBars = {
  horizontal: {
    x: number;
    y: number;
    width: number;
    height: number;
    deltaMultiplier: number;
  } | null;
  vertical: {
    x: number;
    y: number;
    width: number;
    height: number;
    deltaMultiplier: number;
  } | null;
};

export type SVGPathString = string & { __brand: "SVGPathString" };

export type ElementShape =
  | Drawable
  | Drawable[]
  | Path2D
  | (Drawable | SVGPathString)[]
  | null;

export type ElementShapes = {
  rectangle: Drawable;
  ellipse: Drawable;
  diamond: Drawable;
  iframe: Drawable;
  embeddable: Drawable;
  freedraw: (Drawable | SVGPathString)[];
  arrow: Drawable[];
  line: Drawable[];
  text: null;
  stickynote: null;
  image: null;
  frame: null;
};
