import {
  applyDarkModeFilter,
  COLOR_WHITE,
  FRAME_STYLE,
  IMAGE_PLACEHOLDER_COLOR,
  MIME_TYPES,
  THEME,
} from "@excalidraw/common";
import {
  getContainerElement,
  getCornerRadius,
  getElementAbsoluteCoords,
  getElementBounds,
  getGifRenderFrame,
  getImageCropSourceRect,
  getRenderEnvironment,
  getUncroppedImageElement,
  isElementLink,
  isFrameLikeElement,
  isIframeLikeElement,
  isImageSpoilerHidden,
  isInitializedImageElement,
  isTextElement,
  resolveElementRenderState,
} from "@excalidraw/element";
import { isRightAngleRads } from "@excalidraw/math";

import type { Bounds } from "@excalidraw/common";
import type {
  GifFrame,
  ExcalidrawElement,
  ExcalidrawImageElement,
  FileId,
  NonDeletedExcalidrawElement,
} from "@excalidraw/element/types";

import {
  getElementLinkImg,
  getExternalLinkImg,
  getLinkHandleFromCoords,
} from "../../components/hyperlink/helpers";
import { snapScrollToDevicePixels } from "../helpers";
import { createFrameClipTest } from "../staticScene";
import { registerSceneBackend } from "../sceneBackend";
import {
  createGrownViewTest,
  getViewBounds,
  getViewMatrix,
} from "../viewMatrix";

import { Atlas } from "./atlas";
import { ElementCells, GUTTER } from "./elementCells";
import { ImageTextures } from "./imageTextures";
import { FLOATS_PER_QUAD, QUAD, QuadProgram, TEXTURE_SLOTS } from "./program";

import type { SceneBackend, SceneBackendStats } from "../sceneBackend";
import type { LayeredSceneRenderConfig } from "../../scene/types";
import type { AppClassProperties } from "../../types";

import type { Cell } from "./atlas";
import type { ImageNeed } from "./imageTextures";
import type { Batch } from "./program";

/** The list of quads holds what shows in a view that is this many times larger,
 * so that a pan only changes the matrix. */
const LIST_GROWTH = 1.6;
/** The list is made again when a zoom goes further than this: the link icons
 * keep their size on screen, and other resolutions fit better. */
const LIST_ZOOM = 1.35;
/** ms to draw elements to the atlas in one frame */
const CELL_BUDGET = 6;
/** ms without a change of the view until all may be made sharp */
const STILL_DELAY = 100;
/** ms that a lost context may take to come back */
const RESTORE_TIMEOUT = 4000;

type GifTexture = {
  texture: WebGLTexture;
  frame: unknown;
  bytes: number;
  lastUse: number;
};

/** parsed by the browser */
type RGBA = [number, number, number, number];

class WebGLBackend implements SceneBackend {
  readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;
  private readonly window: Window & typeof globalThis;
  private program!: QuadProgram;
  private images!: ImageTextures;
  private atlas!: Atlas;
  private cells!: ElementCells;
  private gifs = new Map<ExcalidrawElement["id"], GifTexture>();
  private icons = new Map<string, Cell>();
  private iconCanvas: HTMLCanvasElement;

  private scene: LayeredSceneRenderConfig | null = null;
  private frameVersion = -1;
  /** the view that the list was made for */
  private list: {
    batches: Batch[];
    origin: { x: number; y: number };
    zoom: number;
    /** the bounds in the scene that the list covers */
    bounds: Bounds;
    isExact: boolean;
    /** what is not sharp yet, also outside of the view */
    unready: { bounds: Bounds; isMissing: boolean }[];
  } | null = null;
  private isListOld = true;
  /** counts the lists */
  private now = 0;
  private quads = new Float32Array(FLOATS_PER_QUAD * 512);
  private missing = 0;

  private frameId: number | null = null;
  private lastDrawFrame: unknown = null;
  private needsDraw = false;
  private lastMove = -Infinity;
  private lastView = "";
  private stillTimer: number | null = null;
  private baseTimer: number | null = null;
  private isLost = false;
  private restoreTimer: number | null = null;
  private isDestroyed = false;

  private draws = 0;
  /** how many times the resolution in the atlas is halved, so that what is in
   * the view has room */
  private coarse = 0;
  private coarseZoom = 0;
  private retries = 0;
  /** Pages can be full of cells that nothing uses, between some that are in
   * use. Then all go at once, and one frame draws the view again. */
  private compaction: "no" | "next" | "done" = "no";
  private lists = 0;
  private losses = 0;
  private listMs = 0;
  private drawMs = 0;
  private colors = new Map<string, RGBA>();

  constructor(
    private readonly app: AppClassProperties,
    private readonly fallBack: () => void,
  ) {
    const { ownerDocument, ownerWindow } = app;
    this.window = ownerWindow;
    this.canvas = ownerDocument.createElement("canvas");
    this.canvas.className = "excalidraw__canvas static";
    this.iconCanvas = ownerDocument.createElement("canvas");
    const gl = this.canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      // edges are smooth in the shader
      antialias: false,
      depth: false,
      stencil: false,
    });
    if (!gl) {
      throw new Error("no WebGL2");
    }
    this.gl = gl;
    this.start();
    this.canvas.addEventListener("webglcontextlost", this.onLost);
    this.canvas.addEventListener("webglcontextrestored", this.onRestored);
    ownerDocument.fonts?.addEventListener("loadingdone", this.onFonts);
  }

  private start() {
    const { gl, app } = this;
    this.program = new QuadProgram(gl);
    this.images = new ImageTextures(gl, app, {
      onChange: () => this.schedule(),
      onNoWorker: () => {
        console.warn("Excalidraw: no worker for the WebGL renderer");
        this.window.setTimeout(this.fallBack);
      },
    });
    this.atlas = new Atlas(gl);
    this.cells = new ElementCells(this.atlas, app.ownerDocument);
    this.isListOld = true;
    this.list = null;
  }

  private onLost = (event: Event) => {
    // else it never comes back
    event.preventDefault();
    this.isLost = true;
    this.losses++;
    this.images.destroy();
    this.cells.destroy();
    this.gifs.clear();
    this.icons.clear();
    this.restoreTimer = this.window.setTimeout(this.fallBack, RESTORE_TIMEOUT);
  };

  private onRestored = () => {
    if (this.restoreTimer !== null) {
      this.window.clearTimeout(this.restoreTimer);
    }
    this.isLost = false;
    this.start();
    this.needsDraw = true;
    this.schedule();
  };

  private onFonts = () => {
    this.cells.invalidate();
    this.isListOld = true;
    this.schedule();
  };

  render(scene: LayeredSceneRenderConfig) {
    const appState = snapScrollToDevicePixels(scene.appState, scene.scale);
    this.scene = { ...scene, appState };
    const { layers } = scene;
    if (layers.frame !== this.frameVersion) {
      this.frameVersion = layers.frame;
      this.isListOld = true;
      this.needsDraw = true;
    }
    const view = [
      getViewMatrix(appState).join(),
      appState.width,
      appState.height,
      scene.scale,
    ].join();
    if (view !== this.lastView) {
      this.lastView = view;
      this.lastMove = performance.now();
      this.needsDraw = true;
      this.startStillTimer();
    }
    // the first call of a frame draws at once, so that the scene moves in the
    // same frame as the interactive canvas
    const frame = this.app.ownerDocument.timeline?.currentTime;
    if (this.needsDraw && (!frame || frame !== this.lastDrawFrame)) {
      this.lastDrawFrame = frame;
      this.update();
    } else {
      this.schedule();
    }
  }

  private startStillTimer() {
    if (this.stillTimer !== null) {
      this.window.clearTimeout(this.stillTimer);
    }
    this.stillTimer = this.window.setTimeout(() => {
      this.stillTimer = null;
      this.isListOld = true;
      this.schedule();
    }, STILL_DELAY);
  }

  private schedule() {
    if (this.frameId === null && !this.isDestroyed) {
      this.frameId = this.window.requestAnimationFrame(() => {
        this.frameId = null;
        this.lastDrawFrame = this.app.ownerDocument.timeline?.currentTime;
        this.update();
      });
    }
  }

  private isZooming() {
    return (
      !!this.scene?.appState.shouldCacheIgnoreZoom ||
      (this.stillTimer !== null &&
        !!this.list &&
        this.list.zoom !== this.scene?.appState.zoom.value)
    );
  }

  /** One frame of work, and a draw when the picture changes. */
  private update() {
    const { scene } = this;
    if (!scene || this.isLost || this.isDestroyed) {
      return;
    }
    try {
      if (this.images.work(this.isZooming())) {
        this.isListOld = true;
      }
      const hadMissingCells = this.updateList(scene);
      if (this.needsDraw) {
        this.draw(scene);
      }
      if (hadMissingCells || this.images.hasWork()) {
        this.schedule();
      } else {
        this.scheduleBase();
      }
    } catch (error) {
      console.error(error);
      this.window.setTimeout(this.fallBack);
    }
  }

  /** Small textures of the images that are not near the view, when there is
   * nothing else to do. Draws nothing. */
  private scheduleBase() {
    if (this.baseTimer !== null) {
      return;
    }
    this.baseTimer = this.window.setTimeout(() => {
      this.baseTimer = null;
      if (this.isLost || this.isDestroyed || !this.scene) {
        return;
      }
      const ids = new Set<FileId>();
      for (const element of this.scene.elementsMap.values()) {
        if (isInitializedImageElement(element)) {
          ids.add(element.fileId);
        }
      }
      if (this.images.prepareBase(ids)) {
        this.scheduleBase();
      }
    }, 30);
  }

  private updateList(scene: LayeredSceneRenderConfig) {
    const { appState } = scene;
    const zoom = appState.zoom.value;
    const { list } = this;
    const view = getViewBounds(appState);
    const isExact = !this.isZooming();
    if (
      list &&
      !this.isListOld &&
      zoom / list.zoom < LIST_ZOOM &&
      list.zoom / zoom < LIST_ZOOM &&
      view[0] >= list.bounds[0] &&
      view[1] >= list.bounds[1] &&
      view[2] <= list.bounds[2] &&
      view[3] <= list.bounds[3]
    ) {
      return false;
    }
    const start = performance.now();
    const hasMore = this.makeList(scene, view, isExact);
    this.listMs += performance.now() - start;
    this.isListOld = hasMore;
    this.needsDraw = true;
    return hasMore;
  }

  /** Puts all elements near the view into one list of quads, in their order. */
  private makeList(
    scene: LayeredSceneRenderConfig,
    [viewX1, viewY1, viewX2, viewY2]: Bounds,
    isExact: boolean,
  ) {
    const { appState, elementsMap, allElementsMap, renderConfig } = scene;
    const zoom = appState.zoom.value;
    const scale = zoom * scene.scale;
    const now = ++this.now;
    if (this.coarseZoom !== zoom) {
      this.coarseZoom = zoom;
      this.coarse = 0;
      this.retries = 0;
      this.compaction = "no";
    }
    const isCompacting = this.compaction === "next";
    if (isCompacting) {
      this.atlas.clear();
      this.compaction = "done";
    }
    const cellScale = scale / 2 ** this.coarse;
    this.cells.refused = 0;
    this.cells.isFull = false;
    const rastersBefore = this.cells.rasters;
    this.lists++;
    const isInView = createGrownViewTest(appState, 1);
    const isNear = createGrownViewTest(appState, LIST_GROWTH);
    const growX = ((viewX2 - viewX1) * (LIST_GROWTH - 1)) / 2;
    const growY = ((viewY2 - viewY1) * (LIST_GROWTH - 1)) / 2;
    const origin = { x: (viewX1 + viewX2) / 2, y: (viewY1 + viewY2) / 2 };
    const isDark = appState.theme === THEME.DARK;
    const snap = isRightAngleRads(appState.viewpointRotation);

    type Item = {
      element: NonDeletedExcalidrawElement;
      isInView: boolean;
      bounds: Bounds;
    };
    const items: Item[] = [];
    const onTop: Item[] = [];
    const needs: ImageNeed[] = [];
    for (const element of elementsMap.values()) {
      if (
        isTextElement(element) &&
        element.containerId &&
        elementsMap.has(element.containerId)
      ) {
        // comes with its container
        continue;
      }
      const offset = renderConfig.elementRenderOverrides?.get(
        (isTextElement(element) && getContainerElement(element, allElementsMap)
          ? element.containerId!
          : element.id) as string,
      )?.offset;
      const [x1, y1, x2, y2] = getElementBounds(element, allElementsMap);
      const { x, y } = offset ?? { x: 0, y: 0 };
      const bounds: Bounds = [x1 + x, y1 + y, x2 + x, y2 + y];
      if (!isNear(bounds)) {
        continue;
      }
      const item = { element, bounds, isInView: isInView(bounds) };
      (isIframeLikeElement(element) ? onTop : items).push(item);
      if (
        isInitializedImageElement(element) &&
        !isImageSpoilerHidden(element, renderConfig.spoiler)
      ) {
        needs.push({
          fileId: element.fileId,
          size: this.getImageSize(element, scale),
          isInView: item.isInView,
          distance: Math.hypot(
            (bounds[0] + bounds[2]) / 2 - origin.x,
            (bounds[1] + bounds[3]) / 2 - origin.y,
          ),
        });
      }
    }
    this.images.setNeeds(needs, now);

    const all = [...items, ...onTop];
    const getClipFrame = createFrameClipTest({
      ...scene,
      visibleElements: all.map(({ element }) => element),
    });

    let count = 0;
    const batches: Batch[] = [];
    let batch: Batch = { start: 0, count: 0, textures: [] };
    const push = (
      kind: number,
      texture: WebGLTexture | null,
      x: number,
      y: number,
      halfWidth: number,
      halfHeight: number,
      angle: number,
      radius: number,
      opacity: number,
      uv: readonly [number, number, number, number],
      clip: Bounds | null,
      color: RGBA | null,
      isInverted = false,
    ) => {
      let slot = 0;
      if (texture) {
        slot = batch.textures.indexOf(texture);
        if (slot < 0) {
          if (batch.textures.length === TEXTURE_SLOTS) {
            batches.push(batch);
            batch = { start: count, count: 0, textures: [] };
          }
          slot = batch.textures.push(texture) - 1;
        }
      }
      if ((count + 1) * FLOATS_PER_QUAD > this.quads.length) {
        const larger = new Float32Array(this.quads.length * 2);
        larger.set(this.quads);
        this.quads = larger;
      }
      const { quads } = this;
      let i = count * FLOATS_PER_QUAD;
      quads[i++] = x - origin.x;
      quads[i++] = y - origin.y;
      quads[i++] = halfWidth;
      quads[i++] = halfHeight;
      quads[i++] = Math.cos(angle);
      quads[i++] = Math.sin(angle);
      quads[i++] = radius;
      quads[i++] = opacity;
      quads[i++] = uv[0];
      quads[i++] = uv[1];
      quads[i++] = uv[2];
      quads[i++] = uv[3];
      quads[i++] = clip ? clip[0] - origin.x : 0;
      quads[i++] = clip ? clip[1] - origin.y : 0;
      quads[i++] = clip ? clip[2] - origin.x : 0;
      quads[i++] = clip ? clip[3] - origin.y : 0;
      quads[i++] = slot;
      quads[i++] = kind;
      quads[i++] = isInverted ? 1 : 0;
      quads[i++] = clip ? 1 : 0;
      quads[i++] = color?.[0] ?? 0;
      quads[i++] = color?.[1] ?? 0;
      quads[i++] = color?.[2] ?? 0;
      quads[i++] = color?.[3] ?? 0;
      count++;
      batch.count++;
    };

    const start = performance.now();
    let hasDrawn = false;
    let hasMore = false;
    let missing = 0;
    const unready: { bounds: Bounds; isMissing: boolean }[] = [];
    /** those in the view come first: a second round makes the others */
    const canDraw = (isInView: boolean) => () => {
      if (!isInView && (this.cells.isFull || this.retries || this.coarse)) {
        return false;
      }
      if (
        (hasDrawn &&
          performance.now() - start > CELL_BUDGET &&
          !(isCompacting && isInView)) ||
        (!isInView && this.missing > 0)
      ) {
        hasMore = true;
        return false;
      }
      hasDrawn = true;
      return true;
    };

    const pushImage = (
      element: ExcalidrawImageElement & { fileId: FileId },
      isInView: boolean,
      bounds: Bounds,
      opacity: number,
      offset: { x: number; y: number },
      clip: Bounds | null,
    ) => {
      const entry = renderConfig.imageCache.get(element.fileId);
      const gifFrame =
        entry?.gif &&
        getGifRenderFrame(
          element,
          entry,
          renderConfig.getGifFrameIndex?.(element),
        );
      const x = element.x + element.width / 2 + offset.x;
      const y = element.y + element.height / 2 + offset.y;
      const radius = element.roundness
        ? getCornerRadius(Math.min(element.width, element.height), element)
        : 0;
      let texture: WebGLTexture | null = null;
      if (gifFrame) {
        texture = this.getGifTexture(element.id, gifFrame);
      } else {
        const found = this.images.use(
          element.fileId,
          this.getImageSize(element, scale),
          isInView,
        );
        texture = found?.texture ?? null;
        if (!found?.isSharp && !this.images.hasFailed(element.fileId)) {
          unready.push({ bounds, isMissing: !found });
          missing += found || !isInView ? 0 : 1;
        }
      }
      if (!texture) {
        push(
          QUAD.solid,
          null,
          x,
          y,
          element.width / 2,
          element.height / 2,
          element.angle,
          radius,
          opacity,
          [0, 0, 1, 1],
          clip,
          this.getColor(IMAGE_PLACEHOLDER_COLOR[appState.theme]),
        );
        return;
      }
      const crop = getImageCropSourceRect(
        element.crop,
        element.crop?.naturalWidth ?? 1,
        element.crop?.naturalHeight ?? 1,
      );
      const { naturalWidth = 1, naturalHeight = 1 } = element.crop ?? {};
      let u1 = crop.x / naturalWidth;
      let v1 = crop.y / naturalHeight;
      let u2 = (crop.x + crop.width) / naturalWidth;
      let v2 = (crop.y + crop.height) / naturalHeight;
      if (element.scale[0] < 0) {
        [u1, u2] = [u2, u1];
      }
      if (element.scale[1] < 0) {
        [v1, v2] = [v2, v1];
      }
      push(
        QUAD.image,
        texture,
        x,
        y,
        element.width / 2,
        element.height / 2,
        element.angle,
        radius,
        opacity,
        [u1, v1, u2, v2],
        clip,
        null,
        isDark && entry?.mimeType === MIME_TYPES.svg,
      );
    };

    for (const { element, isInView, bounds } of all) {
      try {
        const state = resolveElementRenderState(
          element,
          elementsMap,
          renderConfig,
          allElementsMap,
        );
        if (isFrameLikeElement(element)) {
          const { enabled, outline } = appState.frameRendering;
          if (enabled && outline) {
            push(
              QUAD.frame,
              null,
              element.x + element.width / 2 + state.offset.x,
              element.y + element.height / 2 + state.offset.y,
              element.width / 2,
              element.height / 2,
              0,
              FRAME_STYLE.radius,
              state.opacity,
              [0, 0, 1, 1],
              null,
              this.getColor(
                applyDarkModeFilter(FRAME_STYLE.strokeColor, isDark),
              ),
            );
          }
          continue;
        }
        const frame = getClipFrame(element, state);
        const clip: Bounds | null = frame && [
          frame.x,
          frame.y,
          frame.x + frame.width,
          frame.y + frame.height,
        ];
        if (
          isInitializedImageElement(element) &&
          !isImageSpoilerHidden(element, renderConfig.spoiler) &&
          !this.images.hasFailed(element.fileId) &&
          element.status !== "error"
        ) {
          if (element.id === appState.croppingElementId && element.crop) {
            pushImage(
              getUncroppedImageElement(element, elementsMap) as typeof element,
              isInView,
              bounds,
              0.1,
              state.offset,
              clip,
            );
          }
          pushImage(
            element,
            isInView,
            bounds,
            state.opacity,
            state.offset,
            clip,
          );
        } else {
          const picture = this.cells.get(element, scene, state, {
            scale: cellScale,
            isExact,
            isNear,
            isInView,
            canDraw: canDraw(isInView),
            snap: snap && !this.coarse,
            now,
          });
          if (!picture.isSharp) {
            const isMissing = !picture.quads.length;
            unready.push({ bounds, isMissing });
            missing += isMissing && isInView ? 1 : 0;
          }
          for (const { cell, bounds } of picture.quads) {
            push(
              QUAD.cell,
              cell.page.texture,
              (bounds[0] + bounds[2]) / 2,
              (bounds[1] + bounds[3]) / 2,
              (bounds[2] - bounds[0]) / 2,
              (bounds[3] - bounds[1]) / 2,
              0,
              0,
              1,
              this.atlas.getUV(cell, GUTTER),
              clip,
              null,
            );
          }
        }
        if (
          element.link &&
          renderConfig.renderLinks !== false &&
          !appState.selectedElementIds[element.id]
        ) {
          const [x1, y1, x2, y2] = getElementAbsoluteCoords(
            element,
            allElementsMap,
          );
          const [x, y, width, height] = getLinkHandleFromCoords(
            [
              x1 + state.offset.x,
              y1 + state.offset.y,
              x2 + state.offset.x,
              y2 + state.offset.y,
            ],
            element.angle,
            appState,
          );
          const cell = this.getIcon(
            element.link,
            Math.max(1, Math.floor(width * scale)),
            scene,
          );
          if (cell) {
            this.atlas.use(cell, now, true);
            push(
              QUAD.cell,
              cell.page.texture,
              x + width / 2,
              y + height / 2,
              width / 2,
              height / 2,
              element.angle,
              0,
              state.opacity,
              this.atlas.getUV(cell, GUTTER),
              null,
              null,
            );
          }
        }
      } catch (error) {
        // the other elements still show
        console.error(error, element.id);
      }
    }
    // while a flowchart is made with the keyboard
    renderConfig.pendingFlowchartNodes?.forEach((node) => {
      const element = node as NonDeletedExcalidrawElement;
      const state = resolveElementRenderState(
        element,
        elementsMap,
        renderConfig,
        allElementsMap,
      );
      const { quads } = this.cells.get(element, scene, state, {
        scale: cellScale,
        isExact,
        isNear,
        isInView: true,
        canDraw: canDraw(true),
        snap: snap && !this.coarse,
        now,
      });
      for (const { cell, bounds } of quads) {
        push(
          QUAD.cell,
          cell.page.texture,
          (bounds[0] + bounds[2]) / 2,
          (bounds[1] + bounds[3]) / 2,
          (bounds[2] - bounds[0]) / 2,
          (bounds[3] - bounds[1]) / 2,
          0,
          0,
          1,
          this.atlas.getUV(cell, GUTTER),
          null,
          null,
        );
      }
    });
    if (this.cells.refused && this.coarse < 4) {
      // pages with pictures of another zoom are free after two more lists
      hasMore = true;
      this.retries = this.cells.rasters > rastersBefore ? 1 : this.retries + 1;
      if (this.retries > 4) {
        if (this.compaction === "no") {
          this.compaction = "next";
        } else {
          this.coarse++;
        }
        this.retries = 0;
      }
    }
    batches.push(batch);
    this.program.setQuads(this.quads.subarray(0, count * FLOATS_PER_QUAD));
    this.list = {
      batches: batches.filter(({ count }) => count > 0),
      origin,
      zoom,
      bounds: [viewX1 - growX, viewY1 - growY, viewX2 + growX, viewY2 + growY],
      isExact,
      unready,
    };
    // `hasMore` means that the rest waits for the ones in the view
    this.missing = missing;
    this.cells.keep(elementsMap);
    this.freeGifs(now);
    return hasMore;
  }

  private getImageSize(
    { width, height, crop }: ExcalidrawImageElement,
    scale: number,
  ) {
    return Math.max(
      width * scale * (crop ? crop.naturalWidth / crop.width : 1),
      height * scale * (crop ? crop.naturalHeight / crop.height : 1),
    );
  }

  private getGifTexture(id: string, frame: GifFrame) {
    const { gl } = this;
    let gif = this.gifs.get(id);
    if (!gif) {
      const texture = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      const levels =
        Math.floor(Math.log2(Math.max(frame.width, frame.height))) + 1;
      gl.texStorage2D(
        gl.TEXTURE_2D,
        levels,
        gl.RGBA8,
        frame.width,
        frame.height,
      );
      gl.texParameteri(
        gl.TEXTURE_2D,
        gl.TEXTURE_MIN_FILTER,
        gl.LINEAR_MIPMAP_LINEAR,
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gif = {
        texture,
        frame: null,
        bytes: Math.ceil((frame.width * frame.height * 16) / 3),
        lastUse: 0,
      };
      this.gifs.set(id, gif);
    }
    gif.lastUse = this.now;
    if (gif.frame !== frame) {
      gif.frame = frame;
      gl.bindTexture(gl.TEXTURE_2D, gif.texture);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        frame,
      );
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    return gif.texture;
  }

  private freeGifs(now: number) {
    for (const [id, gif] of this.gifs) {
      if (gif.lastUse < now - 60) {
        this.gl.deleteTexture(gif.texture);
        this.gifs.delete(id);
      }
    }
  }

  private getIcon(
    link: string,
    size: number,
    { renderConfig, appState }: LayeredSceneRenderConfig,
  ) {
    const environment = getRenderEnvironment(renderConfig.renderEnvironment);
    const isElement = isElementLink(link);
    const { status, img } = isElement
      ? getElementLinkImg(environment)
      : getExternalLinkImg(environment);
    if (status !== "decoded") {
      return null;
    }
    const color = appState.viewBackgroundColor || COLOR_WHITE;
    const key = `${isElement}:${size}:${color}`;
    const known = this.icons.get(key);
    if (known?.isAlive) {
      return known;
    }
    const { iconCanvas } = this;
    iconCanvas.width = iconCanvas.height = size + 2 * GUTTER;
    const context = iconCanvas.getContext("2d", { willReadFrequently: true })!;
    context.fillStyle = COLOR_WHITE;
    context.fillStyle = color;
    context.fillRect(0, 0, iconCanvas.width, iconCanvas.height);
    context.drawImage(img, GUTTER, GUTTER, size, size);
    const cell = this.atlas.reserve(
      iconCanvas.width,
      iconCanvas.height,
      this.now,
    );
    if (cell) {
      this.atlas.fill(cell, iconCanvas);
      this.icons.set(key, cell);
    }
    return cell;
  }

  private getColor(color: string): RGBA {
    let rgba = this.colors.get(color);
    if (!rgba) {
      this.iconCanvas.width = this.iconCanvas.height = 1;
      const context = this.iconCanvas.getContext("2d", {
        willReadFrequently: true,
      })!;
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
      const alpha = a / 255;
      rgba = [(r / 255) * alpha, (g / 255) * alpha, (b / 255) * alpha, alpha];
      this.colors.set(color, rgba);
    }
    return rgba;
  }

  private draw({ appState, scale }: LayeredSceneRenderConfig) {
    const { canvas, list } = this;
    if (!list) {
      return;
    }
    const start = performance.now();
    const width = Math.floor(appState.width * scale);
    const height = Math.floor(appState.height * scale);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    canvas.style.width = `${appState.width}px`;
    canvas.style.height = `${appState.height}px`;
    const [a, b, c, d, e, f] = getViewMatrix(appState);
    const { x, y } = list.origin;
    // CSS px to clip space
    const toX = (2 * scale) / width;
    const toY = (-2 * scale) / height;
    this.program.draw(
      list.batches,
      {
        linear: [a * toX, b * toY, c * toX, d * toY],
        offset: [(a * x + c * y + e) * toX - 1, (b * x + d * y + f) * toY + 1],
        pixel: 1 / (appState.zoom.value * scale),
        css: 1 / appState.zoom.value,
      },
      width,
      height,
    );
    this.needsDraw = false;
    this.draws++;
    this.drawMs += performance.now() - start;
  }

  flush() {
    if (this.scene && !this.isLost) {
      this.updateList(this.scene);
      this.draw(this.scene);
    }
  }

  getPictureSize(fileId: FileId) {
    return this.images.getSize(fileId);
  }

  getStats(): SceneBackendStats {
    let gifBytes = 0;
    for (const { bytes } of this.gifs.values()) {
      gifBytes += bytes;
    }
    const atlasBytes = this.isLost ? 0 : this.atlas.getBytes();
    const isWaiting =
      this.isListOld || this.needsDraw || this.stillTimer !== null;
    const isInView = this.scene && createGrownViewTest(this.scene.appState, 1);
    const unready =
      this.list?.unready.filter(({ bounds }) => isInView!(bounds)) ?? [];
    return {
      draws: this.draws,
      missing: unready.filter(({ isMissing }) => isMissing).length,
      pending: unready.length || (isWaiting && !this.isMoving() ? 1 : 0),
      textureBytes: this.images.getBytes() + atlasBytes + gifBytes,
      bitmapBytes: this.images.getWaitingBytes(),
      extra: {
        "image textures, MB": Math.round(this.images.getBytes() / 2 ** 20),
        "atlas, MB": Math.round(atlasBytes / 2 ** 20),
        "lists of quads made": this.lists,
        "ms for one list, mean": (this.listMs / this.lists).toFixed(2),
        "ms of JavaScript for one draw, mean": (
          this.drawMs / this.draws
        ).toFixed(2),
        "draw calls in the last draw": this.list?.batches.length ?? 0,
        "files decoded": this.images.decodes,
        "textures given up": this.images.evictions,
        "elements drawn to the atlas": this.cells.rasters,
        "resolution of the atlas halved, times": this.coarse,
        "lost contexts": this.losses,
      },
    };
  }

  private isMoving() {
    return performance.now() - this.lastMove < STILL_DELAY;
  }

  destroy() {
    if (this.isDestroyed) {
      return;
    }
    this.isDestroyed = true;
    for (const timer of [this.stillTimer, this.baseTimer, this.restoreTimer]) {
      if (timer !== null) {
        this.window.clearTimeout(timer);
      }
    }
    if (this.frameId !== null) {
      this.window.cancelAnimationFrame(this.frameId);
    }
    this.canvas.removeEventListener("webglcontextlost", this.onLost);
    this.canvas.removeEventListener("webglcontextrestored", this.onRestored);
    this.app.ownerDocument.fonts?.removeEventListener(
      "loadingdone",
      this.onFonts,
    );
    if (!this.isLost) {
      this.images.destroy();
      this.cells.destroy();
      this.atlas.destroy();
    }
    this.iconCanvas.width = 0;
    // Safari keeps the memory of a context until the garbage collector runs
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
    this.canvas.width = 0;
    this.canvas.height = 0;
    this.canvas.remove();
  }
}

export const registerWebGLBackend = () =>
  registerSceneBackend(
    "webgl",
    (app, fallBack) => new WebGLBackend(app, fallBack),
  );

/** false on an iPad older than iPadOS 15, for example */
export const hasWebGL2 = () => {
  const gl = document.createElement("canvas").getContext("webgl2");
  gl?.getExtension("WEBGL_lose_context")?.loseContext();
  return !!gl;
};
