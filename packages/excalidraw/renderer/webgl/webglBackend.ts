import {
  applyDarkModeFilter,
  COLOR_WHITE,
  FRAME_STYLE,
  IMAGE_PLACEHOLDER_COLOR,
  isAndroid,
  isIOS,
  isShallowEqual,
  MIME_TYPES,
  THEME,
} from "@excalidraw/common";
import {
  drawSpoilerOverlay,
  getBoundTextElement,
  getSelectorAlpha,
  getCornerRadius,
  getElementAbsoluteCoords,
  getElementBounds,
  getGifRenderFrame,
  getImageCropSourceRect,
  getPlaceholderImg,
  getRenderEnvironment,
  getSpoilerOverlay,
  getSpoilerOverlayLayout,
  getUncroppedImageElement,
  gifFrames,
  IMAGE_PLACEHOLDER_SRC,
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
import type { ElementRenderState } from "@excalidraw/element";
import type { Radians } from "@excalidraw/math";
import type {
  ExcalidrawElement,
  ExcalidrawGifCache,
  ExcalidrawImageElement,
  FileId,
  NonDeletedExcalidrawElement,
} from "@excalidraw/element/types";

import {
  getElementLinkImg,
  getExternalLinkImg,
  getLinkHandleFromCoords,
} from "../../components/hyperlink/helpers";
import { GROUND_CONFIG_KEYS } from "../canvasLayers";
import { snapScrollToDevicePixels } from "../helpers";
import { createFrameClipTest } from "../staticScene";

import {
  createGrownViewTest,
  getViewBounds,
  getViewMatrix,
} from "../viewMatrix";

import { ViewMotion } from "./viewMotion";

import { Atlas, ATLAS_MAX_PAGES } from "./atlas";
import { getDots } from "./dots";
import { ElementCells, GUTTER } from "./elementCells";
import { FrameBudget } from "./frameBudget";
import { HashTextures } from "./hashTextures";
import { lossGuard } from "./lossGuard";
import { FADE, ImageStore } from "./imageStore";
import { FLOATS_PER_QUAD, QUAD, QuadProgram, TEXTURE_SLOTS } from "./program";

import type {
  LayeredSceneRenderConfig,
  StaticCanvasRenderConfig,
} from "../../scene/types";
import type { AppClassProperties } from "../../types";
import type { SceneBackend, SceneBackendStats } from "../sceneBackend";
import type { Cell } from "./atlas";
import type { Entry } from "./elementCells";
import type { ImageRecord } from "./imageStore";
import type { Batch } from "./program";

const isSmallDevice = isIOS || isAndroid;

/** The list has what shows in a view that is this many times larger. */
const LIST_GROWTH = 1.6;
/** It is made again when the view has moved by this part of its size, long
 * before the end of the list comes into view. */
const LIST_STEP = 0.12;
/** ms for uploads and new pictures in one frame, while the view moves */
const MOVE_BUDGET = isSmallDevice ? 4 : 5;
/** The same when nothing moves: nobody feels a longer frame then. */
const STILL_BUDGET = 10;
/** MB of uploads in one frame */
const MOVE_MEGABYTES = isSmallDevice ? 2 : 3;
const STILL_MEGABYTES = isSmallDevice ? 4 : 8;
/** draws that the graphics chip may still work on when the next upload comes */
const MAX_FRAMES_BEHIND = 3;
/** frames with uploads that it may still work on */
const MAX_UPLOADS_BEHIND = 2;
/** ms without an upload, at most */
const MAX_UPLOAD_PAUSE = 150;
/** ms in one frame for elements in the view that have no picture yet */
const NEW_CELLS_MS = 12;
/** ms without a change of the view until it counts as still */
const STILL_DELAY = 90;
/** ms of a still view until larger textures than it needs may go */
const TRIM_DELAY = 5000;
/** ms between two images whose smaller copies are made before they are needed,
 * so that a device does not get warm from it */
const PREPARE_PAUSE = isSmallDevice ? 400 : 100;
/** Images load for where the view will be in this many ms. */
const LOOK_AHEAD = 250;
/** The same for images that are not near the view yet. Most files take longer to
 * decode than a pan takes to reach them. */
const LOOK_FAR_AHEAD = 900;
/** How far around a still view images load, in parts of its size. */
const LOOK_AROUND = 0.6;
const MB = 1024 * 1024;
/** Frames of GIFs in normal memory. Canvas 2D can have more: there, no textures
 * come on top. */
const GIF_FRAMES_BYTES = isIOS ? 48 * MB : Infinity;
/** enough for one of 1920 x 1080 */
const MIN_GIF_FRAMES_BYTES = 32 * MB;
/** the same for their textures */
const GIF_TEXTURES_BYTES = (isIOS ? 20 : isAndroid ? 32 : 128) * MB;
/** MB of uploads in one frame, for some time after a loss of the context */
const CALM_MEGABYTES = 1;
/** those of all editors of the page */
const backends = new Set<object>();
const limitGifFrames = () =>
  gifFrames.limitTo(
    backends.size
      ? Math.max(MIN_GIF_FRAMES_BYTES, GIF_FRAMES_BYTES * lossGuard.share)
      : // after a loss, Canvas 2D has no more memory than we had at first
      lossGuard.share < 1
      ? GIF_FRAMES_BYTES
      : undefined,
  );
/** ms that a lost context may take to come back */
const RESTORE_TIMEOUT = 4000;

type RGBA = [number, number, number, number];
type InitializedImage = NonDeletedExcalidrawElement &
  ExcalidrawImageElement & { fileId: FileId };

/** What a list needs to know about an element. Stays until the element or
 * something around it changes. */
type Node = {
  /** what the last list knew of it */
  gif?: ExcalidrawGifCache;
  element: NonDeletedExcalidrawElement;
  version: number;
  /** the text in it, or null */
  text: NonDeletedExcalidrawElement | null;
  textVersion: number;
  /** false while it is edited: the editor shows it then */
  isTextShown: boolean;
  textOverride: unknown;
  isTextErased: boolean;
  /** of an embed */
  validation: boolean | undefined;
  epoch: number;
  override: unknown;
  isErased: boolean;
  /** a spoiler: only its cover may show */
  isHidden: boolean;
  isSelected: boolean;
  /** `cover`: a hidden image */
  kind: "image" | "cover" | "cells" | "frame";
  /** in the scene, with its offset */
  bounds: Bounds;
  state: ElementRenderState;
  clip: Bounds | null;
  /** of `cells` */
  entry: Entry | null;
  /** of an image: longest side of all of it in the scene, also what is cropped */
  span: number;
  uv: [number, number, number, number];
  radius: number;
  hasLink: boolean;
};

type GifTexture = {
  texture: WebGLTexture;
  width: number;
  height: number;
  /** how many times its frames are halved: no more px than the screen needs */
  halvings: number;
  frame: unknown;
  bytes: number;
  lastUse: number;
};

const getHalvings = (
  { width, height }: { width: number; height: number },
  need: number,
) =>
  Math.min(
    6,
    Math.max(0, Math.floor(Math.log2(Math.max(width, height) / need))),
  );

const getHalved = (
  { width, height }: { width: number; height: number },
  halvings: number,
) => ({
  width: Math.max(1, Math.round(width / 2 ** halvings)),
  height: Math.max(1, Math.round(height / 2 ** halvings)),
});

type List = {
  batches: Batch[];
  /** all that the batches use */
  textures: ReadonlySet<WebGLTexture>;
  origin: { x: number; y: number };
  zoom: number;
  view: Bounds;
  /** what is not sharp yet, also outside of the view */
  unready: { bounds: Bounds; isMissing: boolean }[];
  /** the GIFs in it */
  gifs: { element: InitializedImage; isInView: boolean }[];
  /** The rotation and the flip of the view, when hidden images are in it: their
   * buttons stay level. */
  orientation: string | null;
};

/** CSS px of the icon on a hidden image, and around it for its shadow */
const SPOILER_ICON_SIZE = 36;
const SPOILER_MARGIN = 3;

const getOrientation = ({ appState }: LayeredSceneRenderConfig) =>
  [
    appState.viewpointRotation,
    appState.viewpointFlip.horizontal,
    appState.viewpointFlip.vertical,
  ].join();

/** px of the icon in the atlas */
const PLACEHOLDER_ICON_SIZE = 200;

type PushQuad = (
  kind: number,
  texture: WebGLTexture | null,
  x: number,
  y: number,
  halfWidth: number,
  halfHeight: number,
  angle: number,
  radius: number,
  opacity: number,
  uv: readonly number[],
  clip: Bounds | null,
  color: RGBA | null,
) => void;

/** MyOC: draws the static scene with WebGL2. Elements are pictures in textures, and
 * a pan or a zoom only changes a matrix. */
export class WebGLBackend implements SceneBackend {
  readonly canvas: HTMLCanvasElement;
  readonly drawsDots = true;
  private readonly gl: WebGL2RenderingContext;
  private readonly window: Window & typeof globalThis;
  private program!: QuadProgram;
  private atlas!: Atlas;
  private cells!: ElementCells;
  private hashes!: HashTextures;
  private readonly images: ImageStore;
  private readonly budget = new FrameBudget();
  private gifs = new Map<ExcalidrawElement["id"], GifTexture>();
  private oldGifTextures: WebGLTexture[] = [];
  /** for all of them, on top of their own */
  private gifHalvings = 0;
  private icons = new Map<string, Cell>();
  private iconCanvas: HTMLCanvasElement;
  private colors = new Map<string, RGBA | null>();

  private scene: LayeredSceneRenderConfig | null = null;
  private frameVersion = -1;
  /** all elements in the order in which they are drawn */
  private nodes: Node[] = [];
  private nodeOf = new Map<ExcalidrawElement["id"], Node>();
  /** changes with everything that can change each element */
  private epoch = 0;
  private epochInputs: unknown[] = [];
  private mustSync = true;
  private spoiler: StaticCanvasRenderConfig["spoiler"];
  /** some image is hidden */
  private hasCovers = false;
  private background: string | null = null;
  /** what the dots depend on, besides the view */
  private ground: unknown[] = [];
  private isWaitingForIcon = false;

  private list: List | null = null;
  private isListOld = true;
  /** counts the lists */
  private now = 0;
  private quads = new Float32Array(FLOATS_PER_QUAD * 512);
  private missing = 0;
  /** how many times the resolution in the atlas is halved, so that what is in
   * the view has room */
  private coarse = 0;
  private coarseZoom = 0;
  private coarseView: Bounds = [0, 0, 0, 0];
  private retries = 0;
  /** Pages can be full of cells that nothing uses, between some that are in
   * use. Then all go at once, and one frame draws the view again. */
  private compaction: "no" | "next" | "done" = "no";

  private frameId: number | null = null;
  private lastDrawFrame: unknown = null;
  private needsDraw = false;
  private view: {
    key: string;
    bounds: Bounds;
    zoom: number;
    time: number;
  } | null = null;
  /** units of the scene for each ms, and the growth of the zoom for each ms */
  private velocity = { x: 0, y: 0, zoom: 0 };
  private motion = new ViewMotion();
  private stillTimer: number | null = null;
  private restTimer: number | null = null;
  /** ms between the last frames, and the time of the last one */
  private intervals: number[] = [];
  private lastFrame = 0;
  /** one for each draw that the graphics chip has not finished */
  private drawFences: WebGLSync[] = [];
  /** the same for each frame with uploads */
  private uploadFences: WebGLSync[] = [];
  private lastUploadTime = 0;
  private isLost = false;
  private restoreTimer: number | null = null;
  private isDestroyed = false;

  private draws = 0;
  private hasPlaceholder = false;
  private placeholderIcon: Cell | null = null;

  constructor(
    private readonly app: AppClassProperties,
    private readonly onFallBack: () => void,
  ) {
    const { ownerDocument, ownerWindow } = app;
    if (!("OffscreenCanvas" in ownerWindow)) {
      // Safari before 16.4: the workers draw on one
      throw new Error("no OffscreenCanvas");
    }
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
    this.images = new ImageStore(gl, app, {
      onWork: () => this.schedule(),
      onFreed: (texture) => {
        // before each draw, an old list is made again
        this.isListOld ||= !!this.list?.textures.has(texture);
      },
      onNoWorker: () => {
        console.warn("Excalidraw: no worker for the WebGL renderer");
        this.window.setTimeout(this.fallBack);
      },
      onPrepared: () => {
        if (this.frameId === null && !this.isMoving()) {
          this.scheduleRest(PREPARE_PAUSE);
        }
      },
    });
    try {
      this.start();
    } catch (error) {
      this.images.destroy();
      throw error;
    }
    this.canvas.addEventListener("webglcontextlost", this.onLost);
    this.canvas.addEventListener("webglcontextrestored", this.onRestored);
    ownerDocument.addEventListener("visibilitychange", this.onVisibility);
    ownerDocument.fonts?.addEventListener("loadingdone", this.onFonts);
  }

  private fallBack = () => {
    if (!this.isDestroyed) {
      this.onFallBack();
    }
  };

  private start() {
    this.program = new QuadProgram(this.gl);
    this.atlas = new Atlas(
      this.gl,
      // one has fewer px than the screen of a large iPad
      Math.max(2, Math.round(ATLAS_MAX_PAGES * lossGuard.share)),
    );
    backends.add(this);
    limitGifFrames();
    this.cells = new ElementCells(this.atlas, this.app.ownerDocument);
    this.hashes = new HashTextures(this.gl);
    this.list = null;
    this.isListOld = true;
    this.mustSync = true;
    this.epoch++;
  }

  private onLost = (event: Event) => {
    // else it never comes back
    event.preventDefault();
    this.isLost = true;
    if (lossGuard.onLost(performance.now(), this.app.ownerDocument.hidden)) {
      this.window.setTimeout(this.fallBack);
    }
    this.drawFences = [];
    this.uploadFences = [];
    this.images.lose();
    this.cells.destroy();
    this.gifs.clear();
    this.oldGifTextures = [];
    this.icons.clear();
    this.placeholderIcon = null;
    this.waitForContext();
  };

  /** Goes back to Canvas 2D when a lost context stays away. Only the time while
   * the page is visible counts: a browser can take the context of a page in the
   * background, and gives it back when the page shows again. */
  private waitForContext = () => {
    if (this.restoreTimer !== null) {
      this.window.clearTimeout(this.restoreTimer);
      this.restoreTimer = null;
    }
    if (this.isLost && !this.app.ownerDocument.hidden) {
      this.restoreTimer = this.window.setTimeout(
        this.fallBack,
        RESTORE_TIMEOUT,
      );
    }
  };

  private onVisibility = () => {
    if (!this.app.ownerDocument.hidden) {
      lossGuard.onShown(performance.now());
    }
    this.waitForContext();
    if (!this.app.ownerDocument.hidden) {
      // a file can be back, e.g. after a time offline
      this.images.retryFiles();
      this.schedule();
    }
  };

  goToBackground() {
    if (this.isLost) {
      return;
    }
    this.images.goToBackground();
    this.atlas.trim(this.now);
    this.gl.flush();
  }

  private onRestored = () => {
    this.isLost = false;
    lossGuard.onRestored(performance.now());
    this.waitForContext();
    try {
      this.start();
    } catch (error) {
      console.error(error);
      this.fallBack();
      return;
    }
    this.needsDraw = true;
    this.schedule();
  };

  private onFonts = () => {
    this.cells.invalidate();
    this.epoch++;
    this.mustSync = true;
    this.schedule();
  };

  // ---------------------------------------------------------------------------
  // when to work
  // ---------------------------------------------------------------------------

  render(scene: LayeredSceneRenderConfig) {
    const appState = snapScrollToDevicePixels(scene.appState, scene.scale);
    this.scene = { ...scene, appState };
    const { layers } = scene;
    if (
      this.isLost &&
      this.nodes.some(
        ({ element, isHidden }) =>
          !isHidden &&
          isImageSpoilerHidden(element, scene.renderConfig.spoiler),
      )
    ) {
      // A browser can keep the last frame on the screen, and there is no way to
      // draw the cover now. `draw` shows the canvas again.
      this.canvas.style.visibility = "hidden";
    }
    const isNewFrame = layers.frame !== this.frameVersion;
    if (isNewFrame) {
      this.frameVersion = layers.frame;
      this.mustSync = true;
      this.needsDraw = true;
    }
    this.moveView(appState, scene.scale);
    // neither changes the version of the frame
    const ground = GROUND_CONFIG_KEYS.map((key) => scene.renderConfig[key]);
    if (!isShallowEqual(ground, this.ground)) {
      this.ground = ground;
      this.needsDraw = true;
    }
    const { spoiler } = scene.renderConfig;
    if (spoiler !== this.spoiler) {
      // the language, or whether a button takes a click
      this.spoiler = spoiler;
      this.isListOld ||= this.hasCovers;
      this.needsDraw ||= this.hasCovers;
    }
    // the first call of a frame draws at once, so that the scene moves in the
    // same frame as the interactive canvas
    const frame = this.app.ownerDocument.timeline?.currentTime;
    if (
      this.needsDraw &&
      // an image that is a spoiler now may not show for one more frame
      (isNewFrame || !frame || frame !== this.lastDrawFrame)
    ) {
      this.update();
    } else {
      this.schedule();
    }
  }

  private moveView(
    appState: LayeredSceneRenderConfig["appState"],
    scale: number,
  ) {
    const key = [
      getViewMatrix(appState).join(),
      appState.width,
      appState.height,
      scale,
      // the end of a zoom
      appState.shouldCacheIgnoreZoom,
    ].join();
    const last = this.view;
    if (last?.key === key) {
      return;
    }
    const time = performance.now();
    const bounds = getViewBounds(appState);
    const zoom = appState.zoom.value;
    const ms = last ? Math.max(4, time - last.time) : Infinity;
    if (last && ms < 100) {
      const blend = (old: number, now: number) => old * 0.6 + now * 0.4;
      const move = (from: number, to: number) => (to - from) / ms;
      this.velocity = {
        x: blend(
          this.velocity.x,
          move(last.bounds[0] + last.bounds[2], bounds[0] + bounds[2]) / 2,
        ),
        y: blend(
          this.velocity.y,
          move(last.bounds[1] + last.bounds[3], bounds[1] + bounds[3]) / 2,
        ),
        zoom: blend(this.velocity.zoom, Math.log2(zoom / last.zoom) / ms),
      };
    } else {
      this.velocity = { x: 0, y: 0, zoom: 0 };
    }
    this.view = { key, bounds, zoom, time };
    this.motion.update(bounds, zoom, time);
    this.needsDraw = true;
    if (this.stillTimer !== null) {
      this.window.clearTimeout(this.stillTimer);
    }
    this.stillTimer = this.window.setTimeout(() => {
      this.stillTimer = null;
      this.motion.stop();
      this.velocity = { x: 0, y: 0, zoom: 0 };
      this.isListOld = true;
      this.schedule();
    }, STILL_DELAY);
  }

  private schedule() {
    if (this.frameId === null && !this.isDestroyed) {
      this.frameId = this.window.requestAnimationFrame((time) => {
        this.frameId = null;
        this.measureInterval(time);
        this.update();
      });
    }
  }

  /** Whether the graphics chip still works on earlier frames or uploads. The next
   * upload would block the page until it is done with them. */
  private isChipBehind() {
    const { gl } = this;
    for (const fences of [this.drawFences, this.uploadFences]) {
      while (
        fences.length &&
        gl.getSyncParameter(fences[0], gl.SYNC_STATUS) === gl.SIGNALED
      ) {
        gl.deleteSync(fences.shift()!);
      }
    }
    const isBehind =
      (this.drawFences.length >= MAX_FRAMES_BEHIND ||
        this.uploadFences.length >= MAX_UPLOADS_BEHIND) &&
      // else the images would never come
      performance.now() - this.lastUploadTime < MAX_UPLOAD_PAUSE;
    if (!isBehind) {
      this.lastUploadTime = performance.now();
    }
    return isBehind;
  }

  private addFence(fences: WebGLSync[]) {
    const { gl } = this;
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (sync) {
      fences.push(sync);
    }
    if (fences.length > 10) {
      gl.deleteSync(fences.shift()!);
    }
  }

  /** The shortest time between two frames of late is that of the screen. */
  private measureInterval(time: number) {
    const ms = time - this.lastFrame;
    this.lastFrame = time;
    if (ms > 3 && ms < 40) {
      this.intervals.push(ms);
      if (this.intervals.length > 30) {
        this.intervals.shift();
      }
    }
  }

  /** ms of work in a frame of a move. A screen with 165 frames in a second has 6
   * for all, and not 16. */
  private getMoveBudget() {
    return this.intervals.length < 10
      ? MOVE_BUDGET
      : Math.min(MOVE_BUDGET, Math.min(...this.intervals) * 0.4);
  }

  private isMoving() {
    return this.stillTimer !== null;
  }

  private isZooming() {
    return (
      !!this.scene?.appState.shouldCacheIgnoreZoom ||
      (this.isMoving() && Math.abs(this.velocity.zoom) > 1e-5)
    );
  }

  /** One frame of work, and a draw when the picture changes. */
  private update() {
    const { scene } = this;
    if (!scene || this.isLost || this.isDestroyed) {
      return;
    }
    try {
      this.budget.begin(
        this.isMoving() || this.app.state.cursorButton === "down"
          ? this.getMoveBudget()
          : STILL_BUDGET,
        this.isChipBehind()
          ? 0
          : lossGuard.getCalm(performance.now())
          ? CALM_MEGABYTES
          : this.isMoving()
          ? MOVE_MEGABYTES
          : STILL_MEGABYTES,
      );
      if (this.mustSync) {
        this.sync(scene);
      }
      const time = this.window.performance.now();
      const uploads = this.images.stats.uploads + this.images.stats.thumbnailMs;
      if (this.images.work(this.budget, time, this.isMoving())) {
        this.isListOld = true;
      }
      if (
        uploads !==
        this.images.stats.uploads + this.images.stats.thumbnailMs
      ) {
        this.addFence(this.uploadFences);
        // the browser would keep them until the next draw
        this.gl.flush();
      }
      const lastList = this.list;
      const hasMore = this.updateList(scene);
      // the workers got what the last list wants, and this one can want more
      const wantsMore = this.list !== lastList && !!this.list?.unready.length;
      if (this.updateGifs(scene) || this.images.isFading(time)) {
        this.needsDraw = true;
      }
      if (this.needsDraw) {
        this.draw(scene, time);
      }
      // the driver gives back what this frame deleted
      this.gl.flush();
      if (
        hasMore ||
        wantsMore ||
        this.images.hasWork() ||
        this.images.isFading(time)
      ) {
        this.schedule();
      } else {
        this.scheduleRest(0);
      }
    } catch (error) {
      console.error(error);
      this.window.setTimeout(this.fallBack);
    }
  }

  /** Work that draws nothing, when there is nothing else to do. */
  private scheduleRest(delay: number) {
    if (this.restTimer !== null) {
      this.window.clearTimeout(this.restTimer);
    }
    this.restTimer = this.window.setTimeout(() => {
      this.restTimer = null;
      if (
        this.isLost ||
        this.isDestroyed ||
        this.isMoving() ||
        !this.view ||
        // `onVisibility` goes on
        this.app.ownerDocument.hidden
      ) {
        return;
      }
      const time = performance.now();
      const mayTrim = time - this.view.time > TRIM_DELAY;
      if (mayTrim) {
        this.atlas.trim(this.now);
      }
      this.budget.begin(MOVE_BUDGET, MOVE_MEGABYTES);
      const { isNew, more } = this.images.rest(this.budget, time, mayTrim);
      // no draw may follow, and until then the driver keeps what was deleted
      this.gl.flush();
      if (isNew) {
        this.isListOld = true;
        this.schedule();
      } else if (more) {
        this.scheduleRest(0);
      } else if (this.images.refine()) {
        // draws nothing until a sharper picture is there
        this.schedule();
      } else {
        this.images.prepare(mayTrim);
        if (!mayTrim) {
          this.scheduleRest(TRIM_DELAY);
        }
      }
    }, delay + 40);
  }

  // ---------------------------------------------------------------------------
  // elements
  // ---------------------------------------------------------------------------

  /** Brings the nodes up to date. Only what changed is looked at closely. */
  private sync(scene: LayeredSceneRenderConfig) {
    this.mustSync = false;
    const { appState, elementsMap, allElementsMap, renderConfig } = scene;
    const { elementRenderOverrides, elementsPendingErasure } = renderConfig;
    // each of them can change what is in it
    const frames: unknown[] = [];
    for (const element of elementsMap.values()) {
      if (isFrameLikeElement(element)) {
        frames.push(
          element,
          element.version,
          elementRenderOverrides?.get(element.id),
          elementsPendingErasure.has(element.id),
        );
      }
    }
    const inputs: unknown[] = [
      appState.theme,
      appState.frameRendering,
      appState.frameToHighlight,
      appState.frameToHighlight?.version,
      appState.selectedElementsAreBeingDragged,
      appState.croppingElementId,
      ...(appState.openDialog?.name === "elementLinkSelector"
        ? [appState.selectedElementIds, appState.hoveredElementIds]
        : []),
      // it moves whole groups into a frame
      appState.frameToHighlight && appState.selectedElementIds,
      renderConfig.renderLinks,
      renderConfig.scale,
      ...frames,
    ];
    if (
      inputs.length !== this.epochInputs.length ||
      inputs.some((input, index) => input !== this.epochInputs[index])
    ) {
      this.epochInputs = inputs;
      this.epoch++;
    }

    if (this.background !== appState.viewBackgroundColor) {
      // the link icons are filled with it
      this.background = appState.viewBackgroundColor;
      this.isListOld = true;
    }

    // the elements that are dragged into a frame are drawn above it
    const order =
      appState.frameToHighlight && appState.selectedElementsAreBeingDragged
        ? new Set([...scene.visibleElements, ...elementsMap.values()])
        : elementsMap.values();
    const getClipFrame = createFrameClipTest(scene);
    const nodes: Node[] = [];
    const onTop: Node[] = [];
    const nodeOf = new Map<string, Node>();
    const fileIds = new Set<FileId>();
    let hasChanged = false;
    for (const element of order) {
      if (
        isTextElement(element) &&
        element.containerId &&
        elementsMap.has(element.containerId)
      ) {
        // comes with its container
        continue;
      }
      const known = this.nodeOf.get(element.id);
      const text = element.boundElements?.length
        ? getBoundTextElement(element, allElementsMap)
        : null;
      let node = known;
      if (
        !known ||
        known.element !== element ||
        known.version !== element.version ||
        known.epoch !== this.epoch ||
        known.override !== elementRenderOverrides?.get(element.id) ||
        known.isErased !== elementsPendingErasure.has(element.id) ||
        // the spoiler config stays the same object when an image gets hidden
        known.isHidden !==
          isImageSpoilerHidden(element, renderConfig.spoiler) ||
        (!!element.link &&
          known.isSelected !== !!appState.selectedElementIds[element.id]) ||
        known.text !== text ||
        known.isTextShown !== (!!text && elementsMap.has(text.id)) ||
        known.textOverride !== (text && elementRenderOverrides?.get(text.id)) ||
        known.isTextErased !==
          (!!text && elementsPendingErasure.has(text.id)) ||
        // the map stays the same object
        known.validation !==
          renderConfig.embedsValidationStatus.get(element.id) ||
        known.textVersion !== (text?.version ?? 0)
      ) {
        try {
          node = this.createNode(element, text, scene, getClipFrame);
          hasChanged = true;
        } catch (error) {
          // the other elements still show
          console.error(error, element.id);
          continue;
        }
      }
      nodeOf.set(element.id, node!);
      (isIframeLikeElement(element) ? onTop : nodes).push(node!);
      if (isInitializedImageElement(element)) {
        fileIds.add(element.fileId);
        // It can come long after the still image, e.g. of "Load Large GIF". The
        // element does not change then.
        const gif = renderConfig.imageCache.get(element.fileId)?.gif;
        if (node!.gif !== gif) {
          node!.gif = gif;
          hasChanged = true;
        }
      }
    }
    // while a flowchart is made with the keyboard
    renderConfig.pendingFlowchartNodes?.forEach((element) => {
      onTop.push(
        this.createNode(
          element as NonDeletedExcalidrawElement,
          null,
          scene,
          getClipFrame,
        ),
      );
      hasChanged = true;
    });
    nodes.push(...onTop);
    this.hasCovers = nodes.some(({ isHidden }) => isHidden);
    if (
      hasChanged ||
      // the pointer can be on another button now
      this.hasCovers ||
      nodes.length !== this.nodes.length ||
      nodes.some((node, index) => node !== this.nodes[index])
    ) {
      this.isListOld = true;
    }
    this.nodes = nodes;
    this.nodeOf = nodeOf;
    if (this.images.sync(fileIds)) {
      this.isListOld = true;
    }
    this.cells.keep(elementsMap);
    for (const [id, gif] of this.gifs) {
      if (!nodeOf.has(id)) {
        this.gl.deleteTexture(gif.texture);
        this.gifs.delete(id);
        this.isListOld = true;
      }
    }
  }

  private createNode(
    element: NonDeletedExcalidrawElement,
    text: NonDeletedExcalidrawElement | null,
    scene: LayeredSceneRenderConfig,
    getClipFrame: ReturnType<typeof createFrameClipTest>,
  ): Node {
    const { appState, elementsMap, allElementsMap, renderConfig } = scene;
    const renderState = resolveElementRenderState(
      element,
      elementsMap,
      renderConfig,
      allElementsMap,
    );
    const { x, y } = renderState.offset;
    const [x1, y1, x2, y2] = getElementBounds(element, allElementsMap);
    const isFrame = isFrameLikeElement(element);
    const frame = isFrame ? null : getClipFrame(element, renderState);
    const isHidden = isImageSpoilerHidden(element, renderConfig.spoiler);
    const isImage =
      isInitializedImageElement(element) &&
      (isHidden || element.status !== "error");
    // a shape gets it in its picture
    const state =
      isFrame || isImage
        ? {
            ...renderState,
            opacity: renderState.opacity * getSelectorAlpha(element, appState),
          }
        : renderState;
    const node: Node = {
      element,
      version: element.version,
      text,
      textVersion: text?.version ?? 0,
      isTextShown: !!text && elementsMap.has(text.id),
      textOverride: text && renderConfig.elementRenderOverrides?.get(text.id),
      isTextErased: !!text && renderConfig.elementsPendingErasure.has(text.id),
      validation: renderConfig.embedsValidationStatus.get(element.id),
      epoch: this.epoch,
      override: renderConfig.elementRenderOverrides?.get(element.id),
      isErased: renderConfig.elementsPendingErasure.has(element.id),
      isHidden,
      isSelected: !!appState.selectedElementIds[element.id],
      kind: isFrame
        ? "frame"
        : isHidden
        ? "cover"
        : isImage
        ? "image"
        : "cells",
      bounds: [x1 + x, y1 + y, x2 + x, y2 + y],
      state,
      clip: frame && [
        frame.x,
        frame.y,
        frame.x + frame.width,
        frame.y + frame.height,
      ],
      entry: null,
      span: 0,
      uv: [0, 0, 1, 1],
      radius: 0,
      hasLink:
        !!element.link &&
        renderConfig.renderLinks !== false &&
        !appState.selectedElementIds[element.id],
    };
    if (isImage) {
      const { width, height, crop, scale } = element;
      node.span = Math.max(
        width * (crop ? crop.naturalWidth / crop.width : 1),
        height * (crop ? crop.naturalHeight / crop.height : 1),
      );
      node.radius = element.roundness
        ? getCornerRadius(Math.min(width, height), element)
        : 0;
      if (crop) {
        const rect = getImageCropSourceRect(
          crop,
          crop.naturalWidth,
          crop.naturalHeight,
        );
        node.uv = [
          rect.x / crop.naturalWidth,
          rect.y / crop.naturalHeight,
          (rect.x + rect.width) / crop.naturalWidth,
          (rect.y + rect.height) / crop.naturalHeight,
        ];
      }
      const [u1, v1, u2, v2] = node.uv;
      node.uv = [
        scale[0] < 0 ? u2 : u1,
        scale[1] < 0 ? v2 : v1,
        scale[0] < 0 ? u1 : u2,
        scale[1] < 0 ? v1 : v2,
      ];
    } else if (!isFrame) {
      this.prepareCells(node, scene);
    }
    return node;
  }

  private prepareCells(node: Node, scene: LayeredSceneRenderConfig) {
    node.entry = this.cells.prepare(node.element, scene, node.state);
    const { x, y } = node.state.offset;
    const [x1, y1, x2, y2] = node.entry.bounds;
    node.bounds = [x1 + x, y1 + y, x2 + x, y2 + y];
  }

  // ---------------------------------------------------------------------------
  // the list
  // ---------------------------------------------------------------------------

  private updateList(scene: LayeredSceneRenderConfig) {
    const { list } = this;
    const { bounds, zoom } = this.view!;
    const stepX = (bounds[2] - bounds[0]) * LIST_STEP;
    const stepY = (bounds[3] - bounds[1]) * LIST_STEP;
    if (
      list &&
      !this.isListOld &&
      zoom === list.zoom &&
      (list.orientation === null ||
        list.orientation === getOrientation(scene)) &&
      Math.abs(bounds[0] - list.view[0]) < stepX &&
      Math.abs(bounds[1] - list.view[1]) < stepY &&
      Math.abs(bounds[2] - list.view[2]) < stepX &&
      Math.abs(bounds[3] - list.view[3]) < stepY
    ) {
      return false;
    }
    const hasMore = this.makeList(scene);
    this.isListOld = hasMore;
    this.needsDraw = true;
    return hasMore;
  }

  /** Puts all elements near the view into one list of quads, in their order. */
  private makeList(scene: LayeredSceneRenderConfig) {
    const { appState, elementsMap, renderConfig } = scene;
    const view = this.view!.bounds;
    const zoom = appState.zoom.value;
    const scale = zoom * scene.scale;
    const now = ++this.now;
    if (this.coarseZoom !== zoom) {
      this.coarseZoom = zoom;
      this.coarse = 0;
      this.retries = 0;
      this.compaction = "no";
      this.coarseView = view;
    } else if (
      Math.abs(view[0] - this.coarseView[0]) > view[2] - view[0] ||
      Math.abs(view[1] - this.coarseView[1]) > view[3] - view[1]
    ) {
      // other elements are in the view now: all of it can have room again
      this.coarseView = view;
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
    this.hashes.startList(now);
    this.cells.refused = 0;
    this.cells.isFull = false;
    const rastersBefore = this.cells.rasters;
    const isExact = !this.isZooming();
    const isInView = createGrownViewTest(appState, 1);
    const isNear = createGrownViewTest(appState, LIST_GROWTH);
    const origin = {
      x: (view[0] + view[2]) / 2,
      y: (view[1] + view[3]) / 2,
    };
    const width = view[2] - view[0];
    const height = view[3] - view[1];
    /** where the view goes, so that images there come first */
    const limit = (value: number, most: number) =>
      Math.max(-most, Math.min(most, value));
    const aheadX = limit(this.velocity.x * LOOK_AHEAD, width * 0.4);
    const aheadY = limit(this.velocity.y * LOOK_AHEAD, height * 0.4);
    /** In a zoom: what the view shows soon, and how large. An image loads at that
     * size at once, and not at each size on the way. */
    const soon = isExact ? null : this.motion.getAhead();
    const soonScale = soon ? soon.px * scene.scale : scale;
    const isZoomIn = soonScale > scale * 1.05;
    const isSoon = (bounds: Bounds) =>
      !!soon &&
      bounds[0] < soon.bounds[2] &&
      bounds[1] < soon.bounds[3] &&
      bounds[2] > soon.bounds[0] &&
      bounds[3] > soon.bounds[1];
    const isDark = appState.theme === THEME.DARK;
    const snap = isRightAngleRads(appState.viewpointRotation) && !this.coarse;
    const placeholder = this.getColor(IMAGE_PLACEHOLDER_COLOR[appState.theme])!;

    let count = 0;
    const batches: Batch[] = [];
    let batch: Batch = { start: 0, count: 0, textures: [] };
    const getSlot = (texture: WebGLTexture) => {
      const slot = batch.textures.indexOf(texture);
      return slot < 0 ? batch.textures.push(texture) - 1 : slot;
    };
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
      uv: readonly number[],
      clip: Bounds | null,
      color: RGBA | null,
      isInverted = false,
      fadeStart = 0,
      previous: WebGLTexture | null = null,
      /** `color` is the part of `previous` */
      isPart = false,
    ) => {
      const { textures } = batch;
      const added =
        (texture && !textures.includes(texture) ? 1 : 0) +
        (previous && !textures.includes(previous) ? 1 : 0);
      if (textures.length + added > TEXTURE_SLOTS) {
        batches.push(batch);
        batch = { start: count, count: 0, textures: [] };
      }
      const slot = texture ? getSlot(texture) : 0;
      const previousSlot = previous ? getSlot(previous) : -1;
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
      quads[i++] = angle ? Math.cos(angle) : 1;
      quads[i++] = angle ? Math.sin(angle) : 0;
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
      quads[i++] = color ? color[0] : 0;
      quads[i++] = color ? color[1] : 0;
      quads[i++] = color ? color[2] : 0;
      quads[i++] = color ? color[3] : 0;
      quads[i++] = previousSlot;
      quads[i++] = fadeStart ? this.toShaderTime(fadeStart) : 0;
      quads[i++] = isPart ? 1 : 0;
      quads[i++] = 0;
      count++;
      batch.count++;
    };

    let hasMore = false;
    let missing = 0;
    let hasCover = false;
    const unready: List["unready"] = [];
    const gifs: List["gifs"] = [];
    /** those in the view come first: the next list makes the others */
    const canDraw = (isInView: boolean, ms: number) => (isNew: boolean) => {
      if (
        !isInView &&
        (this.cells.isFull || this.retries || this.coarse || this.missing)
      ) {
        hasMore ||= this.missing > 0;
        return false;
      }
      if (
        isInView &&
        (isCompacting ||
          // e.g. a stroke at the end of the pen: it would blink
          (isNew && this.budget.getTime() < NEW_CELLS_MS))
      ) {
        return true;
      }
      // one that is only near the view leaves some time for those in it
      if (!this.budget.has(isInView ? ms : ms + 1.5)) {
        hasMore = true;
        return false;
      }
      return true;
    };

    // images first, because they decide together how many px each can have
    this.images.startList(now, this.getGifBytes());
    const near: {
      node: Node;
      isInView: boolean;
      record: ImageRecord | null;
    }[] = [];
    const farX = limit(this.velocity.x * LOOK_FAR_AHEAD, width * 1.5);
    const farY = limit(this.velocity.y * LOOK_FAR_AHEAD, height * 1.5);
    const around = this.isMoving() ? 0 : LOOK_AROUND;
    const far: Bounds = [
      Math.min(view[0], soon?.bounds[0] ?? Infinity) +
        Math.min(0, farX) -
        width * around,
      Math.min(view[1], soon?.bounds[1] ?? Infinity) +
        Math.min(0, farY) -
        height * around,
      Math.max(view[2], soon?.bounds[2] ?? -Infinity) +
        Math.max(0, farX) +
        width * around,
      Math.max(view[3], soon?.bounds[3] ?? -Infinity) +
        Math.max(0, farY) +
        height * around,
    ];
    for (const node of this.nodes) {
      const { bounds } = node;
      if (!isNear(bounds)) {
        if (
          node.kind === "image" &&
          bounds[0] < far[2] &&
          bounds[1] < far[3] &&
          bounds[2] > far[0] &&
          bounds[3] > far[1]
        ) {
          const record = this.images.get(
            (node.element as InitializedImage).fileId,
          );
          if (record) {
            const x = ((bounds[0] + bounds[2]) / 2 - origin.x) / width;
            const y = ((bounds[1] + bounds[3]) / 2 - origin.y) / height;
            this.images.want(
              record,
              node.span * Math.min(scale, soonScale),
              node.span * scale,
              false,
              3 + Math.hypot(x, y),
            );
          }
        }
        continue;
      }
      const isIn = isInView(node.bounds);
      let record: ImageRecord | null = null;
      if (node.kind === "image") {
        record =
          this.images.get((node.element as InitializedImage).fileId) ?? null;
        if (record) {
          const x = ((bounds[0] + bounds[2]) / 2 - origin.x - aheadX) / width;
          const y = ((bounds[1] + bounds[3]) / 2 - origin.y - aheadY) / height;
          const distance = Math.hypot(x, y);
          const size = node.span * scale;
          const have = record.current?.size ?? 0;
          this.images.want(
            record,
            // in a zoom in, the others leave the view soon
            isZoomIn && !isSoon(bounds) ? size : node.span * soonScale,
            size,
            isIn,
            distance +
              (isZoomIn && !isSoon(bounds) ? 2 : 0) +
              (isIn ? 0 : 2) +
              // almost sharp ones can wait
              (have * 1.5 > size ? 1 : 0) -
              // no empty place in the view, and then all else that is in it
              (have || !isIn ? 0 : 4),
            isZoomIn && !isSoon(bounds),
          );
        }
      }
      near.push({ node, isInView: isIn, record });
    }
    this.images.endList(isExact);
    this.planGifs(near, scale, renderConfig.imageCache);

    for (const { node, isInView, record } of near) {
      const { element, state, clip, bounds } = node;
      if (node.kind === "frame") {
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
            node.uv,
            null,
            this.getColor(applyDarkModeFilter(FRAME_STYLE.strokeColor, isDark)),
          );
        }
        continue;
      }
      if (
        node.kind === "cover" ||
        (node.kind === "image" &&
          // One with no file yet has its placeholder here too. A picture of it
          // in the atlas, as large as it shows, would need whole pages while a
          // board opens.
          (this.hasHash(element as InitializedImage) || !record?.hasFailed))
      ) {
        const image = element as InitializedImage;
        const isCover = node.kind === "cover";
        // of a hidden image, nothing but its blur may get here
        const entry = isCover
          ? undefined
          : renderConfig.imageCache.get(image.fileId);
        const gif = entry?.gif
          ? this.getGif(image, entry, scene, {
              need: node.span * scale,
              isInView,
              isExact,
            })
          : null;
        if (entry?.gif) {
          gifs.push({ element: image, isInView });
        }
        if (record) {
          record.needsStill = !gif;
        }
        const texture = gif?.texture ?? record?.current?.texture ?? null;
        const isGif = entry?.mimeType === MIME_TYPES.gif;
        const isFadingIn =
          !!texture && !gif && !!record?.fadeStart && !record.previous;
        const hash =
          (!texture || isFadingIn) && this.hasHash(image)
            ? this.hashes.get(image.thumbHash!, isInView)
            : null;
        if (
          !isCover &&
          (!texture ||
            (!gif && !isGif && record && !this.images.isSharp(record))) &&
          !this.isGone(image, record)
        ) {
          unready.push({ bounds, isMissing: !texture });
          missing += texture || !isInView ? 0 : 1;
        }
        const pushImage = (
          image: ExcalidrawImageElement,
          uv: Node["uv"],
          opacity: number,
          radius: number,
        ) => {
          let x1 = image.x + state.offset.x;
          let y1 = image.y + state.offset.y;
          let x2 = x1 + image.width;
          let y2 = y1 + image.height;
          if (snap && isExact && !image.angle) {
            // edges on whole px are sharp
            x1 = Math.round(x1 * scale) / scale;
            y1 = Math.round(y1 * scale) / scale;
            x2 = Math.max(x1 + 1 / scale, Math.round(x2 * scale) / scale);
            y2 = Math.max(y1 + 1 / scale, Math.round(y2 * scale) / scale);
          }
          const box = [
            (x1 + x2) / 2,
            (y1 + y2) / 2,
            (x2 - x1) / 2,
            (y2 - y1) / 2,
            image.angle,
            radius,
            opacity,
          ] as const;
          let part: RGBA | null = null;
          if (hash) {
            const [u1, v1, u2, v2] = hash.uv;
            part = [
              u1 + uv[0] * (u2 - u1),
              v1 + uv[1] * (v2 - v1),
              u1 + uv[2] * (u2 - u1),
              v1 + uv[3] * (v2 - v1),
            ];
            if (!texture) {
              push(QUAD.image, hash.page, ...box, part, clip, null);
              return;
            }
          }
          push(
            texture ? QUAD.image : QUAD.solid,
            texture,
            ...box,
            uv,
            clip,
            part ?? placeholder,
            isDark && entry?.mimeType === MIME_TYPES.svg,
            gif ? 0 : record?.fadeStart,
            gif ? null : record?.previous?.texture ?? hash?.page,
            !!part,
          );
        };
        if (
          !isCover &&
          element.id === appState.croppingElementId &&
          image.crop
        ) {
          const [flipX, flipY] = image.scale;
          const whole = getUncroppedImageElement(image, elementsMap);
          pushImage(
            whole,
            [
              flipX < 0 ? 1 : 0,
              flipY < 0 ? 1 : 0,
              flipX < 0 ? 0 : 1,
              flipY < 0 ? 0 : 1,
            ],
            0.1,
            image.roundness
              ? getCornerRadius(Math.min(whole.width, whole.height), whole)
              : 0,
          );
          // the crop itself has square corners while it is edited
          pushImage(image, node.uv, state.opacity, 0);
          continue;
        }
        pushImage(image, node.uv, state.opacity, node.radius);
        if (isCover) {
          hasCover = true;
          if (!this.pushSpoilerButton(node, scene, now, push)) {
            // makes room, as for a shape
            this.cells.refused++;
          }
        } else if (!texture && hash === null) {
          this.pushPlaceholderIcon(node, scene, now, clip, push);
        }
      } else {
        if (node.kind === "image" && !this.hasPlaceholder) {
          this.hasPlaceholder = true;
          // its icon is an image that loads
          this.window.setTimeout(this.onFonts, 500);
        }
        if (!node.entry) {
          this.prepareCells(node, scene);
        }
        const picture = this.cells.get(node.entry!, element, scene, state, {
          scale: cellScale,
          isExact,
          isNear,
          isInView,
          canDraw: canDraw(isInView, node.entry!.ms),
          snap,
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
      if (node.hasLink) {
        this.pushLink(node, scene, scale, now, push);
      }
    }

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
    hasMore ||= this.hashes.hasSkipped;
    batches.push(batch);
    this.program.setQuads(this.quads.subarray(0, count * FLOATS_PER_QUAD));
    this.list = {
      batches: batches.filter(({ count }) => count > 0),
      textures: new Set(batches.flatMap(({ textures }) => textures)),
      origin,
      zoom,
      view,
      unready,
      gifs,
      orientation: hasCover ? getOrientation(scene) : null,
    };
    this.missing = missing;
    this.freeGifs(now);
    return hasMore;
  }

  /** The icon and the button of a hidden image. They have one size and stay level
   * on screen, so all images share their pictures. Returns false when there is no
   * room for them. */
  private pushSpoilerButton(
    { element, state, clip }: Node,
    scene: LayeredSceneRenderConfig,
    now: number,
    push: PushQuad,
  ) {
    const { appState, renderConfig, scale: ratio } = scene;
    const overlay = getSpoilerOverlay(element, renderConfig);
    if (!overlay) {
      return true;
    }
    const zoom = appState.zoom.value;
    const { icon, button } = getSpoilerOverlayLayout(
      overlay.element,
      zoom,
      overlay.label,
      overlay.view,
    );
    if (!icon) {
      return true;
    }
    const key = [
      "spoiler",
      ratio,
      button && [overlay.hovered, overlay.label],
    ].join(":");
    let cell = this.icons.get(key);
    // an element in which there is room for both, or only for the icon
    const side = button ? 2000 : 2 * SPOILER_ICON_SIZE;
    const box = getSpoilerOverlayLayout(
      { width: side, height: side, angle: 0 as Radians },
      1,
      overlay.label,
    );
    const width = Math.ceil(
      ((box.button?.width ?? box.icon!.size) + 2 * SPOILER_MARGIN) * ratio,
    );
    const height = Math.ceil(
      (box.button
        ? box.button.y + box.button.height - box.icon!.y + box.icon!.size / 2
        : box.icon!.size) *
        ratio +
        2 * SPOILER_MARGIN * ratio,
    );
    if (!cell?.isAlive) {
      const reserved = this.atlas.reserve(
        width + 2 * GUTTER,
        height + 2 * GUTTER,
        now,
      );
      if (!reserved) {
        return false;
      }
      cell = reserved;
      const { iconCanvas } = this;
      iconCanvas.width = cell.width;
      iconCanvas.height = cell.height;
      const context = iconCanvas.getContext("2d", {
        willReadFrequently: true,
      })!;
      context.setTransform(
        ratio,
        0,
        0,
        ratio,
        cell.width / 2 - (side / 2) * ratio,
        cell.height / 2 - (side / 2) * ratio,
      );
      drawSpoilerOverlay(
        { ...overlay.element, width: side, height: side, angle: 0 as Radians },
        context,
        {
          zoom: 1,
          label: overlay.label,
          hovered: overlay.hovered,
          flipped: false,
          view: { viewpointRotation: 0 as Radians },
        },
      );
      this.atlas.fill(cell, iconCanvas);
      this.icons.set(key, cell);
    }
    this.atlas.use(cell, now, true);
    // a small image has a smaller icon
    const size = button ? 1 : (icon.size * zoom) / SPOILER_ICON_SIZE;
    const pixel = 1 / (zoom * ratio);
    let x = element.x + element.width / 2 + state.offset.x;
    let y = element.y + element.height / 2 + state.offset.y;
    if (size === 1 && !appState.viewpointRotation) {
      // on whole px, for the text
      x = (Math.round(x / pixel - width / 2) + width / 2) * pixel;
      y = (Math.round(y / pixel - height / 2) + height / 2) * pixel;
    }
    const [a, b, c, d] = getViewMatrix(appState);
    const isMirrored = a * d - b * c < 0;
    const [u1, v1, u2, v2] = this.atlas.getUV(cell, GUTTER);
    push(
      QUAD.cell,
      cell.page.texture,
      x,
      y,
      (width / 2) * pixel * size,
      (height / 2) * pixel * size,
      // the direction in the scene that goes to the right on the screen
      isMirrored ? Math.atan2(b, -d) : Math.atan2(-b, d),
      0,
      state.opacity,
      isMirrored ? [u1, v2, u2, v1] : [u1, v1, u2, v2],
      clip,
      null,
    );
    return true;
  }

  /** The picture of a picture, on an image that has nothing to show yet. */
  private pushPlaceholderIcon(
    { element, state }: Node,
    { renderConfig }: LayeredSceneRenderConfig,
    now: number,
    clip: Bounds | null,
    push: PushQuad,
  ) {
    if (!this.placeholderIcon?.isAlive) {
      const icon = getPlaceholderImg(
        IMAGE_PLACEHOLDER_SRC,
        getRenderEnvironment(renderConfig.renderEnvironment),
      );
      if (!icon.complete || !icon.naturalWidth) {
        icon.addEventListener("load", this.onIconLoad, { once: true });
        return;
      }
      const size = PLACEHOLDER_ICON_SIZE;
      const { iconCanvas } = this;
      iconCanvas.width = iconCanvas.height = size + 2 * GUTTER;
      iconCanvas
        .getContext("2d", { willReadFrequently: true })!
        .drawImage(icon, GUTTER, GUTTER, size, size);
      const cell = this.atlas.reserve(iconCanvas.width, iconCanvas.height, now);
      if (!cell) {
        return;
      }
      this.atlas.fill(cell, iconCanvas);
      this.placeholderIcon = cell;
    }
    const cell = this.placeholderIcon;
    this.atlas.use(cell, now, true);
    // as `drawImagePlaceholder` does it
    const size = Math.min(Math.min(element.width, element.height) * 0.4, 100);
    const [u1, v1, u2, v2] = this.atlas.getUV(cell, GUTTER);
    const [flipX, flipY] = (element as InitializedImage).scale;
    push(
      QUAD.cell,
      cell.page.texture,
      element.x + element.width / 2 + state.offset.x,
      element.y + element.height / 2 + state.offset.y,
      size / 2,
      size / 2,
      element.angle,
      0,
      state.opacity,
      [
        flipX < 0 ? u2 : u1,
        flipY < 0 ? v2 : v1,
        flipX < 0 ? u1 : u2,
        flipY < 0 ? v1 : v2,
      ],
      clip,
      null,
    );
  }

  private onIconLoad = () => {
    this.isListOld = true;
    this.schedule();
  };

  /** as `getImageCover` does it */
  private hasHash({ status, thumbHash }: InitializedImage) {
    return status !== "error" && !!thumbHash;
  }

  /** nothing comes, as far as we know now */
  private isGone(image: InitializedImage, record: ImageRecord | null) {
    return !!record?.hasFailed || this.isLostImage(image, record);
  }

  /** Neither a file nor a thumbnail: shows the picture for that, or the blur
   * of its hash. */
  private isLostImage(
    { fileId }: InitializedImage,
    record: ImageRecord | null,
  ) {
    return (
      !record?.current &&
      !this.app.files[fileId] &&
      !this.app.imageCache.has(fileId)
    );
  }

  private pushLink(
    { element, state }: Node,
    scene: LayeredSceneRenderConfig,
    scale: number,
    now: number,
    push: PushQuad,
  ) {
    const [x1, y1, x2, y2] = getElementAbsoluteCoords(
      element,
      scene.allElementsMap,
    );
    const { offset } = state;
    const [x, y, width, height] = getLinkHandleFromCoords(
      [x1 + offset.x, y1 + offset.y, x2 + offset.x, y2 + offset.y],
      element.angle,
      scene.appState,
    );
    const cell = this.getIcon(
      element.link!,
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

  // ---------------------------------------------------------------------------
  // GIFs, icons and colors
  // ---------------------------------------------------------------------------

  /** All GIFs in the view fit into their limit: with half the px, or a quarter,
   * when there are many. */
  private planGifs(
    near: readonly { node: Node; isInView: boolean }[],
    scale: number,
    imageCache: AppClassProperties["imageCache"],
  ) {
    const sizes = near.flatMap(({ node, isInView }) => {
      const frame =
        isInView && node.kind === "image"
          ? imageCache
              .get((node.element as InitializedImage).fileId)
              ?.gif?.frames.find(Boolean)
          : null;
      return frame
        ? [{ frame, halvings: getHalvings(frame, node.span * scale) }]
        : [];
    });
    this.gifHalvings = 0;
    const getSum = () =>
      sizes.reduce(
        (sum, { frame: { width, height }, halvings }) =>
          sum + (width * height * 16) / 3 / 4 ** (halvings + this.gifHalvings),
        0,
      );
    while (
      this.gifHalvings < 4 &&
      getSum() > GIF_TEXTURES_BYTES * lossGuard.share
    ) {
      this.gifHalvings++;
    }
  }

  /** Uploads the frames that show now. Returns whether one is new. */
  private updateGifs(scene: LayeredSceneRenderConfig) {
    let isNew = false;
    for (const { element, isInView } of this.list?.gifs ?? []) {
      const entry = scene.renderConfig.imageCache.get(element.fileId);
      const before = this.gifs.get(element.id)?.frame;
      if (entry?.gif) {
        this.getGif(element, entry, scene);
      }
      isNew ||= this.gifs.get(element.id)?.frame !== before;
      if (
        isInView &&
        entry?.gif &&
        !this.gifs.has(element.id) &&
        getGifRenderFrame(
          element,
          entry,
          scene.renderConfig.getGifFrameIndex?.(element),
        )
      ) {
        // its first frame is here: the still image showed until now
        this.isListOld = true;
        this.schedule();
      }
    }
    return isNew;
  }

  private getGif(
    element: InitializedImage,
    entry: Parameters<typeof getGifRenderFrame>[1],
    { renderConfig }: LayeredSceneRenderConfig,
    /** not set for the next frame of one that is in the list */
    view?: {
      /** longest side on screen, in device px */
      need: number;
      isInView: boolean;
      isExact: boolean;
    },
  ): GifTexture | null {
    const frame = getGifRenderFrame(
      element,
      entry,
      renderConfig.getGifFrameIndex?.(element),
    );
    const { gl } = this;
    let gif = this.gifs.get(element.id);
    if (!frame) {
      if (gif) {
        gif.lastUse = this.now;
      }
      return gif ?? null;
    }
    if (!frame.width || !frame.height) {
      return gif ?? null;
    }
    if (!gif && !view?.isInView) {
      // its still image is enough there
      return null;
    }
    // a zoom keeps its size until the end
    if (view?.isInView && (!gif || view.isExact)) {
      const halvings = getHalvings(frame, view.need) + this.gifHalvings;
      if (gif && gif.halvings !== halvings) {
        // the last list still has it
        this.oldGifTextures.push(gif.texture);
        gif = undefined;
      }
      gif ??= this.createGif(element.id, frame, halvings);
    }
    if (!gif) {
      return null;
    }
    const { width, height } = getHalved(frame, gif.halvings);
    if (gif.width !== width || gif.height !== height) {
      // another frame size: the list needs another texture
      this.oldGifTextures.push(gif.texture);
      this.isListOld = true;
      this.schedule();
      gif = this.createGif(element.id, frame, gif.halvings);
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
        gif.halvings ? this.halveFrame(frame, gif) : frame,
      );
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    return gif;
  }

  private createGif(
    id: ExcalidrawElement["id"],
    frame: { width: number; height: number },
    halvings: number,
  ) {
    const { gl } = this;
    const { width, height } = getHalved(frame, halvings);
    const texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(
      gl.TEXTURE_2D,
      Math.floor(Math.log2(Math.max(width, height))) + 1,
      gl.RGBA8,
      width,
      height,
    );
    for (const [name, value] of [
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ]) {
      gl.texParameteri(gl.TEXTURE_2D, name, value);
    }
    const gif: GifTexture = {
      texture,
      width,
      height,
      halvings,
      frame: null,
      bytes: Math.ceil((width * height * 16) / 3),
      lastUse: 0,
    };
    this.gifs.set(id, gif);
    return gif;
  }

  private halveFrame(
    frame: CanvasImageSource,
    { width, height }: GifTexture,
  ): HTMLCanvasElement {
    const { iconCanvas } = this;
    iconCanvas.width = width;
    iconCanvas.height = height;
    const context = iconCanvas.getContext("2d", { willReadFrequently: true })!;
    // else a small one shimmers. The size of the canvas has reset it.
    context.imageSmoothingQuality = "high";
    context.drawImage(frame, 0, 0, width, height);
    return iconCanvas;
  }

  private getGifBytes() {
    let sum = 0;
    for (const { bytes } of this.gifs.values()) {
      sum += bytes;
    }
    return sum;
  }

  private freeGifs(now: number) {
    this.oldGifTextures.forEach((texture) => this.gl.deleteTexture(texture));
    this.oldGifTextures = [];
    for (const [id, gif] of this.gifs) {
      if (gif.lastUse < now - 5) {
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
    const { status, img, settled } = isElement
      ? getElementLinkImg(environment)
      : getExternalLinkImg(environment);
    if (status !== "decoded") {
      if (status === "decoding" && !this.isWaitingForIcon) {
        this.isWaitingForIcon = true;
        settled.then(() => {
          this.isWaitingForIcon = false;
          this.onIconLoad();
        });
      }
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
      if (this.icons.size > 100) {
        this.icons.clear();
      }
      this.icons.set(key, cell);
    }
    return cell;
  }

  /** premultiplied, or null for one that the browser does not know */
  private getColor(color: string): RGBA | null {
    let rgba = this.colors.get(color);
    if (rgba === undefined) {
      this.iconCanvas.width = this.iconCanvas.height = 1;
      const context = this.iconCanvas.getContext("2d", {
        willReadFrequently: true,
      })!;
      context.fillStyle = "#010203";
      context.fillStyle = color;
      if (!color || (context.fillStyle === "#010203" && color !== "#010203")) {
        rgba = null;
      } else {
        // a pixel has too few steps for a color that is almost transparent
        const parts = /^rgba\((\d+), (\d+), (\d+), ([\d.e-]+)\)$/.exec(
          context.fillStyle,
        );
        if (parts) {
          const alpha = Number(parts[4]);
          rgba = [
            (Number(parts[1]) / 255) * alpha,
            (Number(parts[2]) / 255) * alpha,
            (Number(parts[3]) / 255) * alpha,
            alpha,
          ];
        } else {
          context.fillRect(0, 0, 1, 1);
          const { data } = context.getImageData(0, 0, 1, 1);
          rgba = [data[0] / 255, data[1] / 255, data[2] / 255, data[3] / 255];
        }
      }
      this.colors.set(color, rgba);
    }
    return rgba;
  }

  // ---------------------------------------------------------------------------
  // the draw
  // ---------------------------------------------------------------------------

  /** Small numbers, for the precision of the shader. Never 0. */
  private toShaderTime(time: number) {
    return (time % 100_000) + 1;
  }

  private draw(scene: LayeredSceneRenderConfig, time: number, hasDots = true) {
    const { canvas, list } = this;
    if (!list) {
      return;
    }
    const { appState, scale } = scene;
    const width = Math.floor(appState.width * scale);
    const height = Math.floor(appState.height * scale);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      canvas.style.width = `${appState.width}px`;
      canvas.style.height = `${appState.height}px`;
    }
    const matrix = getViewMatrix(appState);
    const [a, b, c, d, e, f] = matrix;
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
        time: this.toShaderTime(time),
        fade: FADE,
      },
      width,
      height,
      hasDots
        ? getDots(
            scene,
            matrix,
            height,
            (color, fallback) =>
              this.getColor(color) ?? this.getColor(fallback)!,
          )
        : null,
    );
    this.canvas.style.visibility = "";
    this.needsDraw = false;
    this.lastDrawFrame = this.app.ownerDocument.timeline?.currentTime;
    this.draws++;
    this.addFence(this.drawFences);
  }

  flush() {
    const { scene } = this;
    if (!scene || this.isLost) {
      return;
    }
    this.budget.begin(STILL_BUDGET, STILL_MEGABYTES);
    if (this.mustSync) {
      this.sync(scene);
    }
    this.updateList(scene);
    this.draw(scene, performance.now(), false);
    this.draws--;
    // with the dots again, before the browser shows it
    this.window.queueMicrotask(() => {
      if (!this.isDestroyed && !this.isLost) {
        this.draw(scene, performance.now());
        this.draws--;
      }
    });
  }

  getStats(): SceneBackendStats {
    const atlasBytes = this.isLost ? 0 : this.atlas.getBytes();
    const hashBytes = this.isLost ? 0 : this.hashes.getBytes();
    const isInView = this.scene && createGrownViewTest(this.scene.appState, 1);
    const unready =
      this.list?.unready.filter(({ bounds }) => isInView!(bounds)) ?? [];
    const isWaiting =
      this.isListOld ||
      this.needsDraw ||
      this.images.hasVisibleWork() ||
      this.isMoving();
    return {
      draws: this.draws,
      missing: unready.filter(({ isMissing }) => isMissing).length,
      pending: unready.length || (isWaiting ? 1 : 0),
      textureBytes:
        this.images.getBytes() + atlasBytes + hashBytes + this.getGifBytes(),
    };
  }

  destroy() {
    if (this.isDestroyed) {
      return;
    }
    this.isDestroyed = true;
    for (const timer of [this.stillTimer, this.restTimer, this.restoreTimer]) {
      if (timer !== null) {
        this.window.clearTimeout(timer);
      }
    }
    if (this.frameId !== null) {
      this.window.cancelAnimationFrame(this.frameId);
    }
    this.canvas.removeEventListener("webglcontextlost", this.onLost);
    this.canvas.removeEventListener("webglcontextrestored", this.onRestored);
    this.app.ownerDocument.removeEventListener(
      "visibilitychange",
      this.onVisibility,
    );
    this.app.ownerDocument.fonts?.removeEventListener(
      "loadingdone",
      this.onFonts,
    );
    backends.delete(this);
    limitGifFrames();
    this.images.destroy();
    this.cells.destroy();
    this.atlas.destroy();
    this.hashes.destroy();
    this.iconCanvas.width = 0;
    // Safari keeps the memory of a context until the garbage collector runs
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
    this.canvas.width = 0;
    this.canvas.height = 0;
    this.canvas.remove();
  }
}
