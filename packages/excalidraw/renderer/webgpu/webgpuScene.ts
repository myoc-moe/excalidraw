/// <reference types="@webgpu/types" />

import { FRAME_STYLE, isAndroid, isIOS } from "@excalidraw/common";
import { getGifRenderFrame } from "@excalidraw/element";
import { isRightAngleRads } from "@excalidraw/math";

import type { ExcalidrawElement } from "@excalidraw/element/types";

import { getViewBounds, getViewMatrix } from "../viewMatrix";

import { DecodeWorkers } from "./decodeWorkers";
import { GpuCore } from "./gpuCore";
import { ImageTextures } from "./imageTextures";
import { createQuads } from "./quads";
import { RasterTextures } from "./rasterTextures";
import { QUAD_FLOATS, QuadKind } from "./shaders";

import type { Run, TextureSlot } from "./gpuCore";
import type { GpuImage } from "./imageTextures";
import type { SceneQuad } from "./quads";
import type { Box } from "./rasterTextures";
import type { SceneRenderer, SceneRendererStats } from "../sceneRenderer";
import type { LayeredSceneRenderConfig } from "../../scene/types";
import type { BinaryFiles } from "../../types";

const MB = 1024 * 1024;
const IS_MOBILE = isAndroid || isIOS;
/** hard limit for the textures of photos */
const IMAGE_BYTES = (IS_MOBILE ? 128 : 384) * MB;
/** for everything else. What the view shows stays, also above it. */
const RASTER_BYTES = (IS_MOBILE ? 64 : 192) * MB;
/** ms of a frame for elements that have no picture yet, or one for another
 * zoom */
const RASTER_TIME = 8;
/** From here on, quads get another origin: 32 bits have too few digits for a
 * place far from it. */
const MAX_ORIGIN_DISTANCE = 20_000;
/** ms until a device is asked for again */
const RESTART_DELAY = 500;
const MAX_RESTARTS = 5;

type GifTexture = { slot: TextureSlot; frame: HTMLCanvasElement | null };

type Parts = {
  core: GpuCore;
  images: ImageTextures;
  rasters: RasterTextures;
  workers: DecodeWorkers;
  gifs: Map<string, GifTexture>;
  device: string;
};

type Options = {
  ownerWindow: Window & typeof globalThis;
  /** the one of Canvas 2D */
  sceneCanvas: HTMLCanvasElement;
  getFiles: () => BinaryFiles;
  isPanning: () => boolean;
  /** Draws again, with whatever can draw now. */
  requestRepaint: () => void;
};

const overlaps = (a: Box, b: Box) =>
  a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

const grow = ([x1, y1, x2, y2]: Box, factor: number): Box => {
  const x = (x2 - x1) * factor;
  const y = (y2 - y1) * factor;
  return [x1 - x, y1 - y, x2 + x, y2 + y];
};

/**
 * MyOC spike: draws the scene with WebGPU. Each element is one quad with a
 * texture. The quads of the whole scene are recorded once, so a pan or a zoom
 * only writes a matrix. Nothing is drawn at rest.
 */
export class WebGPUScene implements SceneRenderer {
  readonly name = "webgpu";
  private parts: Parts | null = null;
  private state: "off" | "starting" | "on" | "failed" = "off";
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
  private fontVersion = 0;
  private fonts: FontFaceSet | null = null;

  private view = 0;
  private draws = 0;
  private drawTime = 0;
  private pendingRasters = 0;

  constructor(private readonly options: Options) {}

  /** ------------------------------ life ------------------------------- */

  private async start() {
    const { ownerWindow } = this.options;
    const session = ++this.session;
    this.state = "starting";
    try {
      const { gpu } = ownerWindow.navigator;
      const adapter = await gpu?.requestAdapter();
      const device = await adapter?.requestDevice();
      if (!gpu || !adapter || !device || session !== this.session) {
        device?.destroy();
        if (session === this.session) {
          this.state = "failed";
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

      const canvas = ownerWindow.document.createElement("canvas");
      canvas.className = "excalidraw__canvas static";
      const core = new GpuCore(device, canvas, gpu);
      const workers = new DecodeWorkers(
        ownerWindow,
        IS_MOBILE ? 2 : Math.min(4, ownerWindow.navigator.hardwareConcurrency),
        Math.min(device.limits.maxTextureDimension2D, 8192),
      );
      const { vendor, architecture, description } = adapter.info;
      this.parts = {
        core,
        workers,
        images: new ImageTextures(core, workers, IMAGE_BYTES, this.schedule),
        rasters: new RasterTextures(core, ownerWindow.document, RASTER_BYTES),
        gifs: new Map(),
        device:
          [vendor, architecture, description].filter(Boolean).join(" ") ||
          "unknown",
      };
      this.fonts = ownerWindow.document.fonts ?? null;
      this.fonts?.addEventListener?.("loadingdone", this.onFonts);
      this.state = "on";
      this.options.requestRepaint();
    } catch (error) {
      console.warn("WebGPU is not used:", error);
      this.release();
      this.state = "failed";
    }
  }

  private onFonts = () => {
    this.fontVersion++;
    this.schedule();
  };

  /** Canvas 2D draws until there is a new device. */
  private restart() {
    this.release();
    this.state = "failed";
    const session = ++this.session;
    if (this.restarts++ < MAX_RESTARTS) {
      this.options.ownerWindow.setTimeout(() => {
        if (session === this.session) {
          this.start();
        }
      }, RESTART_DELAY);
    }
    this.options.requestRepaint();
  }

  private release() {
    const { ownerWindow, sceneCanvas } = this.options;
    if (this.frame !== null) {
      ownerWindow.cancelAnimationFrame(this.frame);
      this.frame = null;
    }
    this.fonts?.removeEventListener?.("loadingdone", this.onFonts);
    if (this.parts) {
      const { core, workers, rasters } = this.parts;
      this.parts = null;
      workers.destroy();
      rasters.destroy();
      (core.canvas as HTMLCanvasElement).remove();
      core.destroy();
    }
    this.quads = [];
    this.builtFor = [];
    this.recordedVersion = "";
    if (this.scene) {
      const { appState, scale } = this.scene;
      sceneCanvas.style.display = "";
      sceneCanvas.width = appState.width * scale;
      sceneCanvas.height = appState.height * scale;
    }
  }

  /** The next `render` starts again: React's strict mode mounts twice. */
  destroy() {
    this.session++;
    this.release();
    this.scene = null;
    this.state = "off";
    this.restarts = 0;
  }

  /** for a test of a lost device */
  loseDevice() {
    this.parts?.core.device.destroy();
  }

  getStats(): SceneRendererStats {
    const { core, images, device } = this.parts ?? {};
    return {
      draws: this.draws,
      drawCalls: core?.drawCalls ?? 0,
      textureBytes: core?.bytes ?? 0,
      textureLimitBytes: IMAGE_BYTES + RASTER_BYTES,
      pending: (images?.getPending() ?? 0) + this.pendingRasters,
      uploads: images?.uploadCount ?? 0,
      drawTime: this.drawTime,
      device: device ?? "",
    };
  }

  getCanvas() {
    if (!this.parts || !this.scene) {
      return null;
    }
    // its picture is only there in the task that drew it
    this.draw();
    return this.parts.core.canvas as HTMLCanvasElement;
  }

  /** ----------------------------- drawing ------------------------------ */

  render(scene: LayeredSceneRenderConfig) {
    if (this.state === "off") {
      this.start();
    }
    if (!this.parts) {
      this.scene = scene;
      return false;
    }
    this.scene = scene;
    this.mountCanvas(scene);
    this.draw();
    return true;
  }

  private mountCanvas({
    canvas: sceneCanvas,
    appState,
    scale,
  }: LayeredSceneRenderConfig) {
    const canvas = this.parts!.core.canvas as HTMLCanvasElement;
    if (canvas.parentElement !== sceneCanvas.parentElement) {
      sceneCanvas.before(canvas);
      sceneCanvas.style.display = "none";
      sceneCanvas.width = 1;
      sceneCanvas.height = 1;
    }
    const width = Math.max(1, Math.floor(appState.width * scale));
    const height = Math.max(1, Math.floor(appState.height * scale));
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
        this.draw();
      });
    }
  };

  private draw() {
    const { parts, scene } = this;
    if (!parts || !scene) {
      return;
    }
    const start = performance.now();
    const { core, images, rasters } = parts;
    const { appState, scale } = scene;
    const viewBounds = getViewBounds(appState) as Box;
    this.view++;

    this.build(scene, viewBounds);
    const isWaiting = images.uploadSome();
    const isGifNew = this.chooseTextures(scene, viewBounds);

    const version = `${images.version}:${rasters.version}`;
    if (isGifNew || version !== this.recordedVersion) {
      this.recordedVersion = version;
      this.record();
    }

    const px = appState.zoom.value * scale;
    core.draw({
      matrix: this.getMatrix(appState, scale),
      width: core.canvas.width,
      height: core.canvas.height,
      px,
      zoom: appState.zoom.value,
      frameRadius: FRAME_STYLE.radius / appState.zoom.value,
      frameStroke: FRAME_STYLE.strokeWidth / appState.zoom.value,
    });
    this.draws++;
    this.drawTime += performance.now() - start;
    if (isWaiting || (this.pendingRasters && !this.isMoving(scene))) {
      this.schedule();
    }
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
      // the button on a hidden image stays level
      renderConfig.spoiler?.overlay?.getHoveredElementId(),
      appState.viewpointRotation,
      appState.viewpointFlip,
      this.fontVersion,
      images.failedCount,
    ];
    const elements = appState.selectedElementsAreBeingDragged
      ? scene.visibleElements
      : [...elementsMap.values()];
    if (
      builtFor.every((value, index) => value === this.builtFor[index]) &&
      elements.length === this.builtElements.length &&
      elements.every((element, index) => element === this.builtElements[index])
    ) {
      return;
    }
    this.builtFor = builtFor;
    this.builtElements = elements;
    this.quads = createQuads(scene, {
      files: this.options.getFiles(),
      fontVersion: this.fontVersion,
      hasFailed: (blob) => images.hasFailed(blob),
      getZoom: () => this.scene?.appState.zoom.value ?? 1,
    });
    this.recordedVersion = "";
    if (!appState.selectedElementsAreBeingDragged) {
      images.keepOnly(
        new Set(this.quads.flatMap(({ image }) => (image ? [image.key] : []))),
      );
      const keys = new Set(
        this.quads.flatMap(({ raster }) => (raster ? [raster.key] : [])),
      );
      rasters.trim((key) => keys.has(key), this.view);
    }
  }

  private isMoving({ appState }: LayeredSceneRenderConfig) {
    return !!appState.shouldCacheIgnoreZoom || this.options.isPanning();
  }

  /** Asks for the textures that the view needs. Returns whether a GIF has a new
   * texture. */
  private chooseTextures(scene: LayeredSceneRenderConfig, viewBounds: Box) {
    const { images, rasters, gifs } = this.parts!;
    const { appState, scale } = scene;
    const px = appState.zoom.value * scale;
    const nearBounds = grow(viewBounds, 0.5);
    const start = performance.now();
    const isMoving = this.isMoving(scene);
    const soft: SceneQuad[] = [];
    const seenGifs = new Set<string>();
    let isGifNew = false;
    this.pendingRasters = 0;

    images.startView();
    for (const quad of this.quads) {
      const { bounds, image, raster, gif } = quad;
      const isInView = overlaps(bounds, viewBounds);
      if (image) {
        const texture = images.get(image.key, image.blob);
        if (isInView || overlaps(bounds, nearBounds)) {
          images.want(texture, image.longest * px, isInView);
        }
      } else if (gif) {
        if (isInView) {
          seenGifs.add(gif.id);
          isGifNew = this.updateGif(scene, gif) || isGifNew;
        }
      } else if (raster && isInView) {
        const rasterScale = this.getRasterScale(quad, px, scale);
        const shown = this.getShown(quad, viewBounds);
        const status = rasters.getStatus(
          raster.key,
          raster.source,
          rasterScale,
          shown,
        );
        const known = rasters.get(raster.key);
        if (known) {
          known.lastUsed = this.view;
        }
        if (status === "soft") {
          soft.push(quad);
        } else if (
          status === "old" ||
          (status === "none" && performance.now() - start < RASTER_TIME)
        ) {
          this.drawRaster(quad, rasterScale, shown);
        } else if (status === "none") {
          this.pendingRasters++;
        }
      }
    }
    images.endView();

    for (const quad of soft) {
      // resampled while the view moves, as today
      if (isMoving || performance.now() - start >= RASTER_TIME) {
        this.pendingRasters++;
      } else {
        this.drawRaster(
          quad,
          this.getRasterScale(quad, px, scale),
          this.getShown(quad, viewBounds),
        );
      }
    }
    if (rasters.bytes > RASTER_BYTES) {
      rasters.trim(() => true, this.view);
    }
    for (const [id, { slot }] of gifs) {
      if (!seenGifs.has(id)) {
        gifs.delete(id);
        this.parts!.core.destroyTexture(slot);
        isGifNew = true;
      }
    }
    return isGifNew;
  }

  private getRasterScale({ floats }: SceneQuad, px: number, scale: number) {
    return floats[15] === QuadKind.link
      ? // has one size on the screen, and is smaller only when zoomed out
        scale * 2
      : px;
  }

  private drawRaster({ raster }: SceneQuad, rasterScale: number, shown: Box) {
    try {
      this.parts!.rasters.draw(
        raster!.key,
        raster!.source,
        rasterScale,
        shown,
        this.view,
      );
    } catch (error) {
      console.error(error, raster!.key);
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
      texture = { slot, frame: null };
      gifs.set(gif.id, texture);
      isNew = true;
    }
    core.upload(texture.slot, frame, frame);
    texture.frame = frame;
    return isNew;
  }

  /** Writes all quads with their textures, and records how to draw them. */
  private record() {
    const { core, images, rasters, gifs } = this.parts!;
    const floats = new Float32Array(this.quads.length * QUAD_FLOATS);
    const runs: Run[] = [];
    let count = 0;
    for (const quad of this.quads) {
      const target = floats.subarray(
        count * QUAD_FLOATS,
        (count + 1) * QUAD_FLOATS,
      );
      target.set(quad.floats);
      let slot: TextureSlot | null = core.blank;
      let { x, y } = quad.middle;
      if (quad.image) {
        slot = images.getSlot(this.getImage(quad.image));
        if (!slot) {
          slot = core.blank;
          target[15] = QuadKind.solid;
        }
      } else if (quad.gif) {
        slot = gifs.get(quad.gif.id)?.slot ?? null;
      } else if (quad.raster) {
        const raster = rasters.get(quad.raster.key);
        slot = raster?.slot ?? null;
        if (raster) {
          const { box, uv, scale } = raster;
          const boxX = (box[0] + box[2]) / 2;
          const boxY = (box[1] + box[3]) / 2;
          const [a, b, c, d] = target;
          if (target[15] !== QuadKind.link) {
            x += a * boxX + c * boxY;
            y += b * boxX + d * boxY;
          }
          target[6] = (box[2] - box[0]) / 2;
          target[7] = (box[3] - box[1]) / 2;
          target.set(uv, 8);
          target[28] = scale;
        }
      }
      if (!slot) {
        continue;
      }
      target[4] = x - this.origin.x;
      target[5] = y - this.origin.y;
      for (const index of [16, 20]) {
        if (target[index + 2] > 0) {
          target[index] = quad.floats[index] - this.origin.x;
          target[index + 1] = quad.floats[index + 1] - this.origin.y;
        }
      }
      target[14] = slot.layer;
      const last = runs[runs.length - 1];
      if (last?.group === slot.group) {
        last.count++;
      } else {
        runs.push({ group: slot.group, first: count, count: 1 });
      }
      count++;
    }
    core.setQuads(floats.subarray(0, count * QUAD_FLOATS), runs);
  }

  private getImage({ key, blob }: NonNullable<SceneQuad["image"]>): GpuImage {
    return this.parts!.images.get(key, blob);
  }
}
