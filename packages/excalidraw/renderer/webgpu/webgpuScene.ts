/// <reference types="@webgpu/types" />

import {
  FRAME_STYLE,
  isAndroid,
  isIOS,
  viewportCoordsToSceneCoords,
} from "@excalidraw/common";
import { getGifRenderFrame, isImageSpoilerHidden } from "@excalidraw/element";
import { isRightAngleRads } from "@excalidraw/math";

import type { ExcalidrawElement, GifFrame } from "@excalidraw/element/types";

import { snapScrollToDevicePixels } from "../helpers";
import { getViewBounds, getViewMatrix } from "../viewMatrix";

import { DecodeWorkers, PartWorker } from "./decodeWorkers";
import { getDots } from "./dots";
import { GpuCore } from "./gpuCore";
import { FADE_TIME, ImageTextures, PAN_TOLERANCE } from "./imageTextures";
import { createQuads } from "./quads";
import { getZoomScale, RasterTextures } from "./rasterTextures";
import { QUAD_FLOATS, QuadKind } from "./shaders";
import { ViewMotion } from "./viewMotion";

import type { Run, TextureSlot } from "./gpuCore";
import type { QuadCache, SceneQuad } from "./quads";
import type { Box } from "./rasterTextures";
import type {
  SceneBackend,
  SceneBackendFactory,
  SceneBackendStats,
} from "../sceneBackend";
import type { LayeredSceneRenderConfig } from "../../scene/types";
import type { BinaryFiles } from "../../types";

const MB = 1024 * 1024;
const IS_MOBILE = isAndroid || isIOS;
/** hard limit for the textures of photos */
const IMAGE_BYTES = (IS_MOBILE ? 96 : 192) * MB;
/** for everything else. What the view shows stays, also above it. */
const RASTER_BYTES = (IS_MOBILE ? 48 : 96) * MB;
/** ms of a frame to draw elements for the textures. A frame of a fast screen has
 * 6 ms. */
const RASTER_TIME = { moving: 1.5, movingNeeded: 3, resting: 5 };
/** An element that is redrawn for each step of a zoom, because it is too large
 * for more, waits until it has less than this part of its px. */
const LARGE_TOLERANCE = 0.75;
/** The image below a resting pointer is loaded for this many times the zoom, and
 * at least for this zoom: the wheel goes there next. */
const HOVER_ZOOM = 3;
const HOVER_LEAST_ZOOM = 1;
const HOVER_DELAY = 150;
/** Thumbnails are ready for up to this many views on each side, the closest first,
 * as far as the memory goes. */
const FAR_VIEWS = 4;
/** ms of the frames that all these limits are for */
const FAST_FRAME = 8;
const MAX_SLOWNESS = 10;
/** How much of a frame all work on the main thread may take during a gesture, and
 * how much of it is for textures also when the rest took too long. */
const FRAME_SHARE = 0.6;
const LEAST_SHARE = 0.1;
/** The frames that tell how fast the screen is. The fast ones count: a slow one
 * must not let the next one do more. */
const FRAME_SAMPLES = 24;
/** With this many frames that the graphics chip has not finished, a gesture gives
 * it nothing new: it would fall behind, and the screen with it. */
const MAX_FRAMES_IN_WORK = 3;
/** ms between two looks for textures during a gesture. A frame in between only
 * moves the quads. */
const CHOICE_INTERVAL = 30;
/** ms between two changes of the view that belong to one move, and after the last
 * one until the view counts as resting */
const MOVE_STEP = 120;
const MOVE_END = 150;
/** Quads are recorded for this many views on each side. */
const RECORDED_VIEWS = 1.5;
/** GIFs that are not in the view keep their texture up to this size */
const GIF_BYTES = (IS_MOBILE ? 8 : 32) * MB;
/** From here on, quads get another origin: 32 bits have too few digits for a
 * place far from it. */
const MAX_ORIGIN_DISTANCE = 20_000;
/** ms until a device is asked for again */
const RESTART_DELAY = 500;
const MAX_RESTARTS = 3;

type GifTexture = {
  slot: TextureSlot;
  frame: GifFrame | null;
  lastUsed: number;
};

type Parts = {
  core: GpuCore;
  images: ImageTextures;
  rasters: RasterTextures;
  workers: DecodeWorkers;
  thumbnailWorkers: DecodeWorkers;
  partWorker: PartWorker;
  gifs: Map<string, GifTexture>;
  device: string;
};

type Options = {
  ownerWindow: Window & typeof globalThis;
  getFiles: () => BinaryFiles;
  isPanning: () => boolean;
  /** where the pointer is in the scene, or null outside of the editor */
  getPointer: () => { x: number; y: number } | null;
  /** Canvas 2D has to draw from now on. */
  fallBack: () => void;
};

const overlaps = (a: Box, b: Box) =>
  a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

const grow = ([x1, y1, x2, y2]: Box, factor: number): Box => {
  const x = (x2 - x1) * factor;
  const y = (y2 - y1) * factor;
  return [x1 - x, y1 - y, x2 + x, y2 + y];
};

const contains = (outer: Box, inner: Box) =>
  outer[0] <= inner[0] &&
  outer[1] <= inner[1] &&
  outer[2] >= inner[2] &&
  outer[3] >= inner[3];

/** what the view shows at any angle */
const getTurnBounds = (
  [x1, y1, x2, y2]: Box,
  {
    width,
    height,
    zoom,
  }: Pick<LayeredSceneRenderConfig["appState"], "width" | "height" | "zoom">,
): Box => {
  const radius = Math.hypot(width, height) / 2 / zoom.value;
  const x = (x1 + x2) / 2;
  const y = (y1 + y2) / 2;
  return [x - radius, y - radius, x + radius, y + radius];
};

const join = (a: Box, b: Box): Box => [
  Math.min(a[0], b[0]),
  Math.min(a[1], b[1]),
  Math.max(a[2], b[2]),
  Math.max(a[3], b[3]),
];

/**
 * MyOC spike: draws the scene with WebGPU. Each element is one quad with a
 * texture. The quads of the whole scene are recorded once, so a pan or a zoom
 * only writes a matrix. Nothing is drawn at rest.
 */
export class WebGPUScene implements SceneBackend {
  /** For measurements with no graphics chip: draws this many times fewer px. */
  static shrink = 1;

  readonly canvas: HTMLCanvasElement;
  readonly drawsDots = true;
  private parts: Parts | null = null;

  private restarts = 0;
  /** a device that comes later than this belongs to an editor that has gone */
  private session = 0;

  private scene: LayeredSceneRenderConfig | null = null;
  private quads: SceneQuad[] = [];
  private builtFor: readonly unknown[] = [];
  private builtElements: readonly ExcalidrawElement[] = [];
  private origin = { x: 0, y: 0 };
  /** which textures the recorded quads use */
  private recordedVersion = "";
  private frame: number | null = null;
  private readonly quadCache: QuadCache = new Map();
  /** what the recorded quads cover */
  private recordedBounds: Box | null = null;
  private lastChoice = 0;
  /** where textures were asked for, and at which size */
  private chosenFor: { bounds: Box; px: number } | null = null;
  /** the last draw did not look for textures */
  private isChoiceOld = false;
  private readonly frameTimes: number[] = [];
  private fontVersion = 0;
  private drawnFontVersion = 0;
  private fonts: FontFaceSet | null = null;

  private view = 0;
  private viewKey = "";
  private draws = 0;
  private drawTime = 0;
  private pendingRasters = 0;
  private missingRasters = 0;
  private readonly motion = new ViewMotion();
  /** in the scene, while it rests */
  private pointer: { x: number; y: number } | null = null;
  private pointerTimer: number | null = null;
  private readonly startTime = performance.now() - 1;
  private lastUpload = 0;
  private hasMoreGifs = false;
  private hasMoreNear = false;

  constructor(private readonly options: Options) {
    this.canvas = options.ownerWindow.document.createElement("canvas");
    this.canvas.className = "excalidraw__canvas static";
    options.ownerWindow.addEventListener("pointermove", this.onPointerMove, {
      passive: true,
    });
    this.start();
  }

  /** Loads the image that the pointer rests on, for a zoom to it. */
  private onPointerMove = () => {
    const { ownerWindow } = this.options;
    this.pointer = null;
    if (this.pointerTimer !== null) {
      ownerWindow.clearTimeout(this.pointerTimer);
    }
    this.pointerTimer = ownerWindow.setTimeout(() => {
      this.pointerTimer = null;
      const { parts, scene } = this;
      if (parts && scene && !this.isMoving(scene)) {
        this.pointer = this.options.getPointer();
        // no draw: it changes nothing on the screen now
        this.chooseTextures(scene, getViewBounds(scene.appState) as Box);
        this.scheduleIfNeeded(scene);
      }
    }, HOVER_DELAY);
  };

  /** ------------------------------ life ------------------------------- */

  private async start() {
    const { ownerWindow } = this.options;
    const session = ++this.session;
    try {
      const { gpu } = ownerWindow.navigator;
      const adapter = await gpu?.requestAdapter();
      const device = await adapter?.requestDevice();
      if (session !== this.session) {
        device?.destroy();
        return;
      }
      if (!adapter || !device) {
        if (this.draws) {
          this.restart();
        } else {
          // it never worked here
          this.options.fallBack();
        }
        return;
      }
      device.lost.then(({ reason, message }) => {
        // Safari also gives `destroyed` when the system stopped the process
        // of the graphics chip, so only our own `destroy` counts as wanted.
        if (session === this.session) {
          console.warn(`WebGPU: the device is lost (${reason}). ${message}`);
          this.restart();
        }
      });
      device.onuncapturederror = ({ error }) =>
        console.error("WebGPU:", error.message);

      const core = new GpuCore(device, this.canvas, gpu);
      const workers = new DecodeWorkers(
        ownerWindow,
        IS_MOBILE
          ? isAndroid && ownerWindow.navigator.hardwareConcurrency >= 8
            ? 3
            : 2
          : Math.max(
              2,
              Math.min(8, ownerWindow.navigator.hardwareConcurrency / 2),
            ),
        Math.min(device.limits.maxTextureDimension2D, 8192),
      );
      const thumbnailWorkers = new DecodeWorkers(ownerWindow, 2, 512, 8);
      const partWorker = new PartWorker(ownerWindow);
      const { vendor, architecture, description } = adapter.info;
      this.parts = {
        core,
        workers,
        thumbnailWorkers,
        partWorker,
        images: new ImageTextures(
          core,
          workers,
          thumbnailWorkers,
          partWorker,
          IMAGE_BYTES,
          this.schedule,
          IS_MOBILE ? PAN_TOLERANCE : 1,
        ),
        rasters: new RasterTextures(core, ownerWindow.document, RASTER_BYTES),
        gifs: new Map(),
        device:
          [vendor, architecture, description].filter(Boolean).join(" ") ||
          "unknown",
      };
      this.fonts = ownerWindow.document.fonts ?? null;
      this.fonts?.addEventListener?.("loadingdone", this.onFonts);
      this.drawNow(true);
    } catch (error) {
      console.warn("WebGPU:", error);
      if (session === this.session) {
        this.restart();
      }
    }
  }

  private onFonts = () => {
    this.fontVersion++;
    this.schedule();
  };

  /** The first try is at once. When no device comes, Canvas 2D draws. */
  private restart() {
    this.release();
    const session = ++this.session;
    const delay = this.restarts * RESTART_DELAY;
    if (this.restarts++ >= MAX_RESTARTS) {
      this.options.fallBack();
      return;
    }
    this.options.ownerWindow.setTimeout(() => {
      if (session === this.session) {
        this.start();
      }
    }, delay);
  }

  private release() {
    if (this.frame !== null) {
      this.options.ownerWindow.cancelAnimationFrame(this.frame);
      this.frame = null;
    }
    this.fonts?.removeEventListener?.("loadingdone", this.onFonts);
    if (this.parts) {
      const { core, workers, thumbnailWorkers, partWorker, rasters } =
        this.parts;
      this.parts = null;
      workers.destroy();
      thumbnailWorkers.destroy();
      partWorker.destroy();
      rasters.destroy();
      core.destroy();
    }
    this.quads = [];
    this.quadCache.clear();
    this.builtFor = [];
    this.recordedVersion = "";
    this.chosenFor = null;
  }

  destroy() {
    const { ownerWindow } = this.options;
    ownerWindow.removeEventListener("pointermove", this.onPointerMove);
    for (const timer of [this.pointerTimer, this.moveTimer]) {
      if (timer !== null) {
        ownerWindow.clearTimeout(timer);
      }
    }
    this.session++;
    this.release();
    this.scene = null;
    this.canvas.width = 0;
    this.canvas.height = 0;
  }

  /** for a test of a lost device */
  loseDevice() {
    this.parts?.core.device.destroy();
  }

  getPictureSize(fileId: string) {
    return this.parts?.images.getSize(fileId) ?? 0;
  }

  private byKey: {
    quads: SceneQuad[];
    map: ReadonlyMap<string, SceneQuad>;
  } | null = null;

  /** for the test page */
  getSharpness(element: ExcalidrawElement) {
    const { parts, scene } = this;
    if (this.byKey?.quads !== this.quads) {
      const map = new Map(
        this.quads.map((quad) => [quad.raster?.key ?? "", quad] as const),
      );
      this.byKey = { quads: this.quads, map };
    }
    const quad = this.byKey.map.get(`${element.type}:${element.id}`);
    if (!parts || !scene || !quad) {
      return parts && scene ? undefined : 0;
    }
    const px = scene.appState.zoom.value * scene.scale;
    return quad.chosen && !quad.chosen.isGone ? quad.chosen.scale / px : 0;
  }

  getStats(): SceneBackendStats {
    const { core, images, rasters, device } = this.parts ?? {};
    return {
      draws: this.draws,
      missing: images ? images.getMissing() + this.missingRasters : 1,
      pending: images ? images.getPendingInView() + this.pendingRasters : 1,
      textureBytes: core?.bytes ?? 0,
      bitmapBytes: images?.waitingBytes ?? 0,
      extra: {
        device: device ?? "none",
        "texture limit": `${(IMAGE_BYTES + RASTER_BYTES) / MB} MB`,
        "draw calls": core?.drawCalls ?? 0,
        "image uploads": images?.uploadCount ?? 0,
        "elements drawn with Canvas 2D": rasters?.drawCount ?? 0,
        "main thread per draw": `${(
          this.drawTime / Math.max(1, this.draws)
        ).toFixed(2)} ms`,
        "devices lost": this.restarts,
        "longest frames of moves": this.longFrames
          .map(({ time, text }) => `${time.toFixed(0)} ms (${text})`)
          .join("; "),
        "slowest draws": this.slowest
          .map(({ time, text }) => `${time.toFixed(1)} ms (${text})`)
          .join("; "),
      },
    };
  }

  /** ----------------------------- drawing ------------------------------ */

  render(scene: LayeredSceneRenderConfig) {
    this.pointer = null;
    this.scene = {
      ...scene,
      appState: snapScrollToDevicePixels(scene.appState, scene.scale),
    };
    this.drawNow(true);
  }

  /** The dots are part of the ground, which a reader of the canvas has already. */
  flush() {
    this.drawNow(false);
    // the frame that is shown has them
    this.schedule();
    this.isFlushed = true;
  }

  private isFlushed = false;
  /** ms for GIFs in the last draw */
  private gifTime = 0;

  private drawNow(hasDots: boolean) {
    if (this.parts && this.scene) {
      this.resizeCanvas(this.scene);
      this.draw(hasDots);
    }
  }

  private resizeCanvas({ appState, scale }: LayeredSceneRenderConfig) {
    const { canvas } = this;
    const { shrink } = WebGPUScene;
    const width = Math.max(1, Math.floor((appState.width * scale) / shrink));
    const height = Math.max(1, Math.floor((appState.height * scale) / shrink));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      canvas.style.width = `${appState.width}px`;
      canvas.style.height = `${appState.height}px`;
    }
  }

  private schedule = () => {
    if (this.frame === null && this.parts && this.scene) {
      this.frame = this.options.ownerWindow.requestAnimationFrame(() => {
        this.frame = null;
        this.continue();
      });
    }
  };

  /** the draws that took the longest, and what they did, for the report */
  private slowest: { time: number; text: string }[] = [];

  private addSlowest(time: number, getText: () => string) {
    const { slowest } = this;
    if (slowest.length < 5 || time > slowest[slowest.length - 1].time) {
      slowest.push({ time, text: getText() });
      slowest.sort((a, b) => b.time - a.time);
      slowest.length = Math.min(5, slowest.length);
    }
  }

  /** The longest frames while the view moved, with what the graphics chip got in
   * the frame before each: the time there shows up nowhere else. */
  private longFrames: { time: number; text: string }[] = [];

  private addLongFrame(
    time: number,
    sent: GpuCore["sent"],
    px: number,
    scale: number,
  ) {
    const { longFrames } = this;
    const { core } = this.parts!;
    if (
      longFrames.length >= 6 &&
      time <= longFrames[longFrames.length - 1].time
    ) {
      return;
    }
    longFrames.push({
      time,
      text: `${sent.uploads} uploads ${sent.uploadMB.toFixed(1)} MB, ${
        sent.textures
      } new textures ${sent.textureMB.toFixed(1)} MB, ${
        sent.mipmaps
      } with mipmaps, draw ${this.lastDrawTime.toFixed(1)} ms, ${
        core.framesInWork
      } frames in work, zoom ${((px / scale) * 100).toFixed(0)}%`,
    });
    longFrames.sort((a, b) => b.time - a.time);
    longFrames.length = Math.min(6, longFrames.length);
  }

  private lastDrawTime = 0;
  private wasMoving = false;

  /** Work that is left, with a draw only when the view shows it. */
  private continue() {
    const { parts, scene } = this;
    if (!parts || !scene) {
      return;
    }
    if (
      !this.isFlushed &&
      this.isMoving(scene) &&
      performance.now() - this.lastDraw < this.getFrameTime() * 2.5
    ) {
      // The editor draws each frame of a gesture itself. A second draw in the same
      // frame would be for nothing.
      this.schedule();
      return;
    }
    const isShown = this.uploadSome(scene);
    if (
      isShown ||
      this.isFlushed ||
      !this.draws ||
      this.pendingRasters ||
      this.hasMoreNear ||
      this.hasMoreGifs ||
      performance.now() < parts.images.getFadeEnd() ||
      this.isFading ||
      this.isChoiceOld ||
      this.fontVersion !== this.drawnFontVersion
    ) {
      this.draw();
    } else {
      this.scheduleIfNeeded(scene);
    }
  }

  /** ms of a frame when nothing holds it up */
  private getFrameTime() {
    const sorted = [...this.frameTimes].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 4)] ?? FAST_FRAME;
  }

  /** How many times longer than on a fast screen a frame is. The work for the
   * next frames is limited by time: with few frames, each can do more. */
  private getSlowness() {
    return Math.min(
      MAX_SLOWNESS,
      Math.max(1, this.getFrameTime() / FAST_FRAME),
    );
  }

  /** ms of this frame that are left for textures while the view moves. The editor
   * has used some already. */
  private getTimeLeft() {
    const frameTime = this.getFrameTime();
    const frameStart =
      this.options.ownerWindow.document.timeline?.currentTime ?? null;
    const used =
      frameStart === null ? 0 : performance.now() - Number(frameStart);
    return Math.max(
      frameTime * LEAST_SHARE,
      frameTime * FRAME_SHARE - (used < 1000 ? Math.max(0, used) : 0),
    );
  }

  private lastDraw = 0;

  /** at most once for each frame, also when the editor draws in it too */
  private uploadSome(scene: LayeredSceneRenderConfig) {
    const now = performance.now();
    if (now - this.lastUpload < 4) {
      return false;
    }
    const isMoving = this.isMoving(scene);
    if (isMoving && this.isChipBusy()) {
      return false;
    }
    this.lastUpload = now;
    return this.parts!.images.uploadSome(
      isMoving,
      this.getSlowness(),
      // the rest is for texts and shapes
      isMoving ? this.getTimeLeft() / 2 : Infinity,
    );
  }

  private isChipBusy() {
    return this.parts!.core.framesInWork >= MAX_FRAMES_IN_WORK;
  }

  private scheduleIfNeeded(scene: LayeredSceneRenderConfig) {
    if (
      this.parts!.images.hasUploads ||
      this.isFading ||
      this.hasMoreGifs ||
      this.hasMoreNear ||
      (this.pendingRasters && !this.isMoving(scene))
    ) {
      this.schedule();
    }
  }

  private isFading = false;

  private draw(hasDots = true) {
    this.isFlushed = false;
    const { parts, scene } = this;
    if (!parts || !scene) {
      return;
    }
    const start = performance.now();
    const { core, images } = parts;
    const { appState, scale } = scene;
    const viewBounds = getViewBounds(appState) as Box;
    const px = appState.zoom.value * scale;
    const sinceLast = start - this.lastDraw;
    this.lastDraw = start;
    // a longer one was a rest
    if (sinceLast > 3 && sinceLast < 400) {
      this.frameTimes.push(sinceLast);
      if (this.frameTimes.length > FRAME_SAMPLES) {
        this.frameTimes.shift();
      }
    }
    const sent = core.takeSent();
    const isMoving = this.isMoving(scene);
    // the time to the first draw of a move was a rest
    if (isMoving && this.wasMoving) {
      this.addLongFrame(sinceLast, sent, px, scale);
    }
    this.wasMoving = isMoving;
    this.motion.update(viewBounds, px, start);
    this.noteView(viewBounds, px, start);

    this.build(scene, viewBounds);
    const built = performance.now();
    this.uploadSome(scene);
    const uploaded = performance.now();
    this.gifTime = 0;
    parts.rasters.copyTime = 0;
    this.rasterTime = 0;
    this.isChoiceOld = this.canKeepTextures(scene, viewBounds, px, start);
    const isNew = !this.isChoiceOld && this.chooseTextures(scene, viewBounds);
    if (this.isChoiceOld) {
      images.startFreeWorkers();
      this.chooseLater();
    }
    const chosen = performance.now();

    const wasFading = this.isFading;
    this.isFading = start < images.getFadeEnd();
    const version = `${images.version}:${this.parts!.rasters.version}:${
      this.isFading
    }`;
    if (
      isNew ||
      version !== this.recordedVersion ||
      !this.isRecordedFor(viewBounds) ||
      (wasFading && !this.isFading)
    ) {
      this.recordedVersion = version;
      this.record(start, viewBounds);
    }

    const recorded = performance.now();
    const matrix = this.getMatrix(appState, scale);
    const { origin } = this;
    const dots =
      hasDots &&
      getDots(scene, [
        ...matrix.slice(0, 4),
        matrix[4] - matrix[0] * origin.x - matrix[2] * origin.y,
        matrix[5] - matrix[1] * origin.x - matrix[3] * origin.y,
      ]);
    core.draw(
      {
        matrix,
        width: core.canvas.width * WebGPUScene.shrink,
        height: core.canvas.height * WebGPUScene.shrink,
        px,
        zoom: appState.zoom.value,
        frameRadius: FRAME_STYLE.radius / appState.zoom.value,
        frameStroke: FRAME_STYLE.strokeWidth / appState.zoom.value,
        time: start - this.startTime,
        fadeTime: FADE_TIME,
      },
      dots || null,
    );
    this.draws++;
    this.drawnFontVersion = this.fontVersion;
    const end = performance.now();
    this.drawTime += end - start;
    this.lastDrawTime = end - start;
    this.addSlowest(end - start, () =>
      Object.entries({
        "find changes": built - start,
        "image uploads": uploaded - built,
        GIFs: this.gifTime,
        "texts and shapes": this.rasterTime - parts.rasters.copyTime,
        "copy of texts and shapes": parts.rasters.copyTime,
        "choose textures": chosen - uploaded - this.gifTime - this.rasterTime,
        record: recorded - chosen,
        submit: end - recorded,
      })
        .filter(([, time]) => time >= 0.5)
        .map(([name, time]) => `${name} ${time.toFixed(1)}`)
        .join(", "),
    );
    this.scheduleIfNeeded(scene);
  }

  /** ms for texts and shapes in the last draw */
  private rasterTime = 0;

  /** In a gesture, not each frame has to look at all elements: most of the time,
   * the textures of the last frame are the right ones. */
  private canKeepTextures(
    scene: LayeredSceneRenderConfig,
    viewBounds: Box,
    px: number,
    now: number,
  ) {
    const { chosenFor } = this;
    return (
      !!chosenFor &&
      this.isMoving(scene) &&
      now - this.lastChoice < CHOICE_INTERVAL &&
      contains(chosenFor.bounds, viewBounds) &&
      px < chosenFor.px * 1.4 &&
      px > chosenFor.px / 1.4
    );
  }

  private isRecordedFor(viewBounds: Box) {
    const { recordedBounds: bounds } = this;
    return (
      !!bounds &&
      contains(bounds, viewBounds) &&
      // after a zoom in, most of them are far outside
      bounds[2] - bounds[0] < (viewBounds[2] - viewBounds[0]) * 16
    );
  }

  /** The scene to device px, for coords from the origin of the quads. */
  private getMatrix(
    appState: LayeredSceneRenderConfig["appState"],
    scale: number,
  ) {
    const [a, b, c, d, e, f] = getViewMatrix(appState).map(
      (value) => value * scale,
    );
    const { x, y } = this.origin;
    let offsetX = a * x + c * y + e;
    let offsetY = b * x + d * y + f;
    const { scrollX, scrollY, viewpointRotation } = appState;
    if (viewpointRotation && isRightAngleRads(viewpointRotation)) {
      // see `applyViewTransform`
      const cornerX = e - a * scrollX - c * scrollY;
      const cornerY = f - b * scrollX - d * scrollY;
      offsetX += Math.round(cornerX) - cornerX;
      offsetY += Math.round(cornerY) - cornerY;
    }
    return [a, b, c, d, offsetX, offsetY];
  }

  /** Makes the quads again when an element changed. A pan or a zoom does not
   * come further than the comparison. */
  private build(scene: LayeredSceneRenderConfig, viewBounds: Box) {
    const { appState, elementsMap, layers, renderConfig } = scene;
    const middle = {
      x: (viewBounds[0] + viewBounds[2]) / 2,
      y: (viewBounds[1] + viewBounds[3]) / 2,
    };
    if (
      Math.hypot(middle.x - this.origin.x, middle.y - this.origin.y) >
      MAX_ORIGIN_DISTANCE
    ) {
      this.origin = { x: Math.round(middle.x), y: Math.round(middle.y) };
      this.recordedVersion = "";
    }
    const { images, rasters } = this.parts!;
    const { spoiler } = renderConfig;
    // The button on a hidden image stays level, so it has to be drawn again after
    // a turn of the view. A turn changes only the matrix for all others.
    const turn = `${appState.viewpointRotation}:${JSON.stringify(
      appState.viewpointFlip ?? null,
    )}`;
    const isTurned =
      turn !== this.builtTurn &&
      !!spoiler?.overlay &&
      scene.visibleElements.some((element) =>
        isImageSpoilerHidden(element, spoiler),
      );
    const builtFor = [
      layers.content,
      appState.theme,
      appState.selectedElementIds,
      appState.frameToHighlight,
      appState.selectedElementsAreBeingDragged,
      appState.openDialog,
      appState.openDialog && appState.hoveredElementIds,
      appState.croppingElementId,
      appState.frameRendering,
      renderConfig.spoiler?.overlay?.getHoveredElementId(),
      appState.viewBackgroundColor,
      this.fontVersion,
      images.failedCount,
    ];
    const elements = appState.selectedElementsAreBeingDragged
      ? scene.visibleElements
      : [...elementsMap.values()];
    if (
      !isTurned &&
      builtFor.every((value, index) => value === this.builtFor[index]) &&
      elements.length === this.builtElements.length &&
      elements.every((element, index) => element === this.builtElements[index])
    ) {
      return;
    }
    // the selection and the elements are compared for each element
    if (
      builtFor.some(
        (value, index) =>
          index !== 0 && index !== 2 && value !== this.builtFor[index],
      )
    ) {
      this.quadCache.clear();
    }
    this.builtFor = builtFor;
    this.builtElements = elements;
    this.builtTurn = turn;
    this.chosenFor = null;
    this.quads = createQuads(scene, {
      files: this.options.getFiles(),
      fontVersion: this.fontVersion,
      hasFailed: (blob) => images.hasFailed(blob),
      getScene: () => this.scene ?? scene,
      cache: this.quadCache,
    });
    this.recordedVersion = "";
    if (!appState.selectedElementsAreBeingDragged) {
      images.keepOnly(
        new Set(this.quads.flatMap(({ image }) => (image ? [image.key] : []))),
      );
      const keys = new Set(
        this.quads.flatMap(({ raster }) => (raster ? [raster.key] : [])),
      );
      rasters.keepOnly(keys);
    }
  }

  /** the turn of the view that the quads were made for */
  private builtTurn = "";

  private isMoving({ appState }: LayeredSceneRenderConfig) {
    return (
      !!appState.shouldCacheIgnoreZoom ||
      this.options.isPanning() ||
      performance.now() < this.movesUntil
    );
  }

  /** The editor does not tell when the view turns or is moved by the app: it
   * moves when one change follows the other. */
  private noteView(viewBounds: Box, px: number, now: number) {
    const key = [...viewBounds, px].join();
    if (key === this.lastView.key) {
      return;
    }
    const isMoving = now - this.lastView.time < MOVE_STEP;
    this.lastView = { key, time: now };
    if (isMoving) {
      this.movesUntil = now + MOVE_END;
      this.chooseLater();
    }
  }

  /** Looks for textures when the view rests, also when nothing else draws. */
  private chooseLater() {
    const { ownerWindow } = this.options;
    if (this.moveTimer !== null) {
      ownerWindow.clearTimeout(this.moveTimer);
    }
    this.moveTimer = ownerWindow.setTimeout(() => {
      this.moveTimer = null;
      this.isChoiceOld = true;
      this.schedule();
    }, MOVE_END + 10);
  }

  private lastView = { key: "", time: -Infinity };
  private movesUntil = 0;
  private moveTimer: number | null = null;

  /** Asks for the textures that the view needs, now and soon. Returns whether the
   * quads have to be recorded again. */
  private chooseTextures(scene: LayeredSceneRenderConfig, viewBounds: Box) {
    const { images, rasters, gifs } = this.parts!;
    const { appState, scale } = scene;
    const px = appState.zoom.value * scale;
    const isMoving = this.isMoving(scene);
    this.view++;
    if (!isMoving) {
      this.motion.stop();
    }
    // A move with no direction is a turn: all that it can show is in this circle.
    const around = isMoving
      ? getTurnBounds(viewBounds, appState)
      : grow(viewBounds, 0.5);
    const ahead = (isMoving && this.motion.getAhead()) || {
      bounds: around,
      px,
      steps: [around],
    };
    const farBounds = grow(viewBounds, FAR_VIEWS);
    // the view may go on for a while before the next look
    const covered = join(ahead.bounds, viewBounds);
    this.lastChoice = performance.now();
    this.chosenFor = { bounds: covered, px };
    const pointer = isMoving ? null : this.pointer;
    const focus = this.motion.getFocus() ??
      pointer ?? {
        // of a pan: what comes next and not what goes
        x: (ahead.bounds[0] + ahead.bounds[2]) / 2,
        y: (ahead.bounds[1] + ahead.bounds[3]) / 2,
      };
    const jobs: {
      quad: SceneQuad;
      scale: number;
      bounds: Box;
      /** the lowest first */
      rank: number;
      order: number;
    }[] = [];
    let isNew = false;
    let gifUploads = 0;
    this.pendingRasters = 0;
    this.missingRasters = 0;
    this.hasMoreGifs = false;
    this.hasMoreNear = false;
    const setChosen = (quad: SceneQuad, chosen: SceneQuad["chosen"]) => {
      if (quad.chosen !== chosen) {
        quad.chosen = chosen;
        isNew = true;
      }
    };

    const viewKey = [...viewBounds, px, appState.viewpointRotation].join();
    images.startView(
      !!appState.shouldCacheIgnoreZoom,
      isMoving,
      viewKey !== this.viewKey,
    );
    this.viewKey = viewKey;
    for (const quad of this.quads) {
      const { bounds, image, raster, gif } = quad;
      const isInView = overlaps(bounds, viewBounds);
      const isSoonInView = ahead.steps.some((step) => overlaps(bounds, step));
      if (
        !isInView &&
        !isSoonInView &&
        !(image && overlaps(bounds, farBounds))
      ) {
        continue;
      }
      if (gif && isInView) {
        // The first copy of a frame can take a whole frame of the screen: the new
        // ones come one after the other, and the still picture shows until then.
        const before = performance.now();
        if (gifs.has(gif.id)) {
          this.updateGif(scene, gif);
        } else if (!gifUploads) {
          gifUploads += this.updateGif(scene, gif) ? 1 : 0;
          isNew ||= gifUploads > 0;
        } else {
          this.hasMoreGifs = true;
        }
        this.gifTime += performance.now() - before;
      }
      if (image) {
        if (gif && gifs.has(gif.id)) {
          continue;
        }
        const isHovered =
          !!pointer &&
          pointer.x > bounds[0] &&
          pointer.x < bounds[2] &&
          pointer.y > bounds[1] &&
          pointer.y < bounds[3];
        const texture = images.get(image.key, image.blob, image.thumbnail);
        images.want(texture, {
          part:
            isInView && images.needsDetail(texture, image.longest * px)
              ? this.getShownPart(quad, viewBounds)
              : null,
          size: isInView ? image.longest * px : 0,
          laterSize: isHovered
            ? image.longest *
              Math.max(px * HOVER_ZOOM, scale * HOVER_LEAST_ZOOM)
            : isSoonInView
            ? image.longest * ahead.px
            : 0,
          farSize: image.longest * px,
          distance: Math.hypot(
            Math.max(bounds[0] - focus.x, 0, focus.x - bounds[2]),
            Math.max(bounds[1] - focus.y, 0, focus.y - bounds[3]),
          ),
        });
      } else if (raster) {
        const { key, source } = raster;
        const rasterScale = this.getRasterScale(quad, px, scale);
        const isLink = quad.floats[15] === QuadKind.link;
        if (isInView) {
          const { raster: chosen, status } = rasters.choose(
            key,
            source,
            rasterScale,
            this.getShown(quad, viewBounds),
          );
          setChosen(quad, chosen);
          if (chosen) {
            chosen.lastUsed = this.view;
          }
          if (status === "sharp") {
            continue;
          }
          const isUrgent =
            status === "none" || status === "old" || status === "cut";
          const zoomScale =
            isMoving && !isLink
              ? getZoomScale(source, rasterScale)
              : rasterScale;
          if (
            isMoving &&
            !isUrgent &&
            (status === "high" ||
              (zoomScale === rasterScale &&
                chosen!.scale > rasterScale * LARGE_TOLERANCE))
          ) {
            continue;
          }
          jobs.push({
            quad,
            scale: zoomScale,
            bounds: viewBounds,
            rank: status === "old" ? 0 : isUrgent ? 1 : 2,
            order: chosen ? chosen.scale / rasterScale : 0,
          });
        }
        if (isSoonInView && !isLink && (!isInView || ahead.px > px * 1.05)) {
          const soonScale = isMoving
            ? getZoomScale(source, ahead.px)
            : rasterScale;
          const { raster: chosen, status } = rasters.choose(
            key,
            source,
            // half as many px do for what may never come
            isMoving ? soonScale : soonScale / 2,
            this.getShown(quad, ahead.bounds),
          );
          if (!isInView) {
            // it can come into the view before the next look
            setChosen(quad, chosen);
          }
          if (
            status === "none" ||
            (isMoving && (status === "low" || status === "cut"))
          ) {
            jobs.push({
              quad,
              scale: soonScale,
              bounds: ahead.bounds,
              rank: 3,
              order: 0,
            });
          }
        }
      }
    }
    images.endView();

    const rasterStart = performance.now();
    // for the look at all elements the time has gone already
    const timeLeft = isMoving ? this.getTimeLeft() : Infinity;
    let drawn = 0;
    let copied = 0;
    jobs.sort((a, b) => a.rank - b.rank || a.order - b.order);
    for (const job of jobs) {
      const { quad, rank } = job;
      // the copy of all of them comes after the last one
      const time = performance.now() - rasterStart + copied * this.copyCost;
      const limit = Math.min(
        timeLeft,
        this.getSlowness() *
          (!isMoving
            ? RASTER_TIME.resting
            : rank < 2
            ? RASTER_TIME.movingNeeded
            : RASTER_TIME.moving),
      );
      const isAhead = rank === 3;
      if (isAhead && isMoving && this.isChipBusy()) {
        this.hasMoreNear = true;
        continue;
      }
      const cost =
        this.getRasterPixels(job) * (this.rasterCost + this.copyCost);
      if (
        // the first one comes in any case, else a large one never would
        (time >= limit || (drawn > 0 && time + cost > limit)) &&
        !(rank === 0 && !isMoving)
      ) {
        this.missingRasters += rank === 1 ? 1 : 0;
        this.pendingRasters += isAhead ? 0 : 1;
        this.hasMoreNear ||= isAhead;
        continue;
      }
      if (isAhead && rasters.bytes > RASTER_BYTES * 0.7) {
        continue;
      }
      const before = performance.now();
      const pixels = this.getRasterPixels(job);
      const raster = this.drawRaster(quad, job.scale, job.bounds);
      drawn++;
      copied += pixels;
      this.rasterCost =
        this.rasterCost * 0.9 +
        ((performance.now() - before) / Math.max(pixels, 4096)) * 0.1;
      if (raster && !isAhead) {
        setChosen(quad, raster);
      }
    }
    rasters.flush();
    if (copied > 4096) {
      this.copyCost = this.copyCost * 0.8 + (rasters.copyTime / copied) * 0.2;
    }
    this.rasterTime = performance.now() - rasterStart;
    rasters.trim(this.view);
    isNew = this.dropGifs() || isNew;
    return isNew;
  }

  /** ms for each px of a text or a shape, from the last ones */
  private rasterCost = 5e-6;
  /** the same for the way to the graphics chip */
  private copyCost = 5e-6;

  private getRasterPixels(job: {
    quad: SceneQuad;
    scale: number;
    bounds: Box;
  }) {
    const [x1, y1, x2, y2] = job.quad.raster!.source.box;
    const pixels = (x2 - x1) * (y2 - y1) * job.scale ** 2;
    // of a large one only what the view shows
    return Math.min(pixels, 4_000_000);
  }

  /** Frees GIFs that the view does not show, above a limit. */
  private dropGifs() {
    const { core, gifs } = this.parts!;
    const getBytes = ({ slot }: GifTexture) =>
      slot.texture.width * slot.texture.height * 4;
    let bytes = 0;
    for (const gif of gifs.values()) {
      bytes += getBytes(gif);
    }
    let isNew = false;
    for (const [id, gif] of gifs) {
      if (bytes <= GIF_BYTES) {
        break;
      }
      if (gif.lastUsed !== this.view) {
        gifs.delete(id);
        bytes -= getBytes(gif);
        core.destroyTexture(gif.slot);
        isNew = true;
      }
    }
    return isNew;
  }

  private getRasterScale({ floats }: SceneQuad, px: number, scale: number) {
    return floats[15] === QuadKind.link
      ? // has one size on the screen, and is smaller only when zoomed out
        scale * 2
      : px;
  }

  private drawRaster(quad: SceneQuad, rasterScale: number, bounds: Box) {
    const { key, source } = quad.raster!;
    try {
      return this.parts!.rasters.draw(
        key,
        source,
        rasterScale,
        this.getShown(quad, bounds),
        this.view,
      );
    } catch (error) {
      console.error(error, key);
      return null;
    }
  }

  /** the view in the coords of the element */
  private getShown(
    { floats, middle, raster }: SceneQuad,
    [x1, y1, x2, y2]: Box,
  ): Box {
    if (floats[15] === QuadKind.link) {
      return raster!.source.box;
    }
    const [a, b, c, d] = floats;
    const corners = [
      [x1, y1],
      [x2, y1],
      [x1, y2],
      [x2, y2],
    ].map(([x, y]) => {
      const dx = x - middle.x;
      const dy = y - middle.y;
      // the turn has no scale, so its inverse is its transpose
      return [a * dx + b * dy, c * dx + d * dy];
    });
    const xs = corners.map(([x]) => x);
    const ys = corners.map(([, y]) => y);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }

  /** what the view shows of an image, from 0 to 1 */
  private getShownPart(quad: SceneQuad, viewBounds: Box): Box {
    const [, , , , , , halfWidth, halfHeight, u1, v1, u2, v2] = quad.floats;
    const [x1, y1, x2, y2] = this.getShown(quad, viewBounds);
    const toPart = (value: number, half: number, from: number, to: number) =>
      from + Math.min(1, Math.max(0, value / half / 2 + 0.5)) * (to - from);
    return [
      toPart(x1, halfWidth, u1, u2),
      toPart(y1, halfHeight, v1, v2),
      toPart(x2, halfWidth, u1, u2),
      toPart(y2, halfHeight, v1, v2),
    ];
  }

  private updateGif(
    { renderConfig }: LayeredSceneRenderConfig,
    gif: NonNullable<SceneQuad["gif"]>,
  ) {
    const { core, gifs } = this.parts!;
    const frame = getGifRenderFrame(
      gif,
      gif.fileId ? renderConfig.imageCache.get(gif.fileId) : null,
      renderConfig.getGifFrameIndex?.(gif),
    );
    let texture = gifs.get(gif.id);
    if (texture) {
      texture.lastUsed = this.view;
    }
    // A frame can leave the memory at any time: the last one stays then.
    if (!frame?.width || texture?.frame === frame) {
      return false;
    }
    let isNew = false;
    if (
      !texture ||
      texture.slot.texture.width !== frame.width ||
      texture.slot.texture.height !== frame.height
    ) {
      if (texture) {
        core.destroyTexture(texture.slot);
      }
      const [slot] = core.createTexture(frame.width, frame.height, 1, true);
      texture = { slot, frame: null, lastUsed: this.view };
      gifs.set(gif.id, texture);
      isNew = true;
    }
    core.upload(texture.slot, frame, frame);
    texture.frame = frame;
    return isNew;
  }

  /** Writes all quads with their textures, and records how to draw them. */
  private record(now: number, viewBounds: Box) {
    const { core, images, gifs } = this.parts!;
    const area = grow(viewBounds, RECORDED_VIEWS);
    this.recordedBounds = area;
    const quads = this.quads.filter(({ bounds }) => overlaps(bounds, area));
    // an image that fades in lies on the picture that it replaces
    const floats = new Float32Array(quads.length * 3 * QUAD_FLOATS);
    const runs: Run[] = [];
    const { origin } = this;
    let count = 0;
    const push = (
      quad: SceneQuad,
      slot: TextureSlot,
      kind: number,
      fadeStart = 0,
      /** see `extra` in the shader */
      part?: { box: Box; mode: 1 | 2 },
    ) => {
      const target = floats.subarray(
        count * QUAD_FLOATS,
        (count + 1) * QUAD_FLOATS,
      );
      target.set(quad.floats);
      let { x, y } = quad.middle;
      const { chosen } = quad;
      if (chosen && quad.raster) {
        const { box, uv, scale } = chosen;
        if (kind !== QuadKind.link) {
          const boxX = (box[0] + box[2]) / 2;
          const boxY = (box[1] + box[3]) / 2;
          const [a, b, c, d] = target;
          x += a * boxX + c * boxY;
          y += b * boxX + d * boxY;
        }
        target[6] = (box[2] - box[0]) / 2;
        target[7] = (box[3] - box[1]) / 2;
        target.set(uv, 8);
        target[28] = scale;
      }
      target[4] = x - origin.x;
      target[5] = y - origin.y;
      for (const index of [16, 20]) {
        if (target[index + 2] > 0) {
          target[index] = quad.floats[index] - origin.x;
          target[index + 1] = quad.floats[index + 1] - origin.y;
        }
      }
      target[14] = slot.layer;
      target[15] = kind;
      target[29] = fadeStart;
      if (part) {
        target.set(part.box, 24);
        target[30] = part.mode;
      }
      const last = runs[runs.length - 1];
      if (last?.group === slot.group) {
        last.count++;
      } else {
        runs.push({ group: slot.group, first: count, count: 1 });
      }
      count++;
    };

    for (const quad of quads) {
      const kind = quad.floats[15];
      const gif = quad.gif && gifs.get(quad.gif.id);
      if (gif) {
        push(quad, gif.slot, kind);
      } else if (quad.image) {
        const image = images.get(
          quad.image.key,
          quad.image.blob,
          quad.image.thumbnail,
        );
        const slot = images.getSlot(image);
        const fade = slot && images.getFade(image, now);
        if (!slot || (fade && !fade.slot)) {
          push(quad, core.blank, QuadKind.solid);
        } else if (fade?.slot) {
          push(quad, fade.slot, kind);
        }
        if (slot) {
          const { detail } = image;
          const isFading = !!detail && now < detail.start + FADE_TIME;
          push(
            quad,
            slot,
            kind,
            fade ? fade.start - this.startTime : 0,
            detail && !isFading ? { box: detail.part, mode: 1 } : undefined,
          );
          if (detail) {
            push(
              quad,
              detail.slot,
              kind,
              isFading ? detail.start - this.startTime : 0,
              { box: detail.part, mode: 2 },
            );
          }
        }
      } else if (quad.raster) {
        if (quad.chosen && !quad.chosen.isGone) {
          push(quad, quad.chosen.slot, kind);
        }
      } else {
        push(quad, core.blank, kind);
      }
    }
    core.setQuads(floats.subarray(0, count * QUAD_FLOATS), runs);
  }
}

/** Null when the browser has no WebGPU at all. It can still fail later, and
 * then calls `fallBack`. */
export const createWebGPUScene: SceneBackendFactory = (app, fallBack) =>
  app.ownerWindow.navigator.gpu
    ? new WebGPUScene({
        ownerWindow: app.ownerWindow as Window & typeof globalThis,
        getFiles: () => app.files,
        isPanning: () => app.canvasLayers.isPanning(),
        getPointer: () => {
          const { x, y } = app.viewport.lastPosition;
          return viewportCoordsToSceneCoords(
            { clientX: x, clientY: y },
            app.state,
          );
        },
        fallBack,
      })
    : null;
