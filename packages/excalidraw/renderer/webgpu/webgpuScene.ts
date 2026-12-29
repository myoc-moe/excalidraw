/// <reference types="@webgpu/types" />

import { FRAME_STYLE, isAndroid, isIOS } from "@excalidraw/common";
import { getGifRenderFrame, isImageSpoilerHidden } from "@excalidraw/element";
import { isRightAngleRads } from "@excalidraw/math";

import type { ExcalidrawElement } from "@excalidraw/element/types";

import { snapScrollToDevicePixels } from "../helpers";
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
/** ms of a frame for elements that have no picture yet, or one for another
 * zoom */
const RASTER_TIME = 8;
/** the same while the view moves: a frame of a fast screen has 6 ms */
const MOVING_RASTER_TIME = 2.5;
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
  frame: HTMLCanvasElement | ImageBitmap | null;
};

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
  getFiles: () => BinaryFiles;
  isPanning: () => boolean;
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

/**
 * MyOC spike: draws the scene with WebGPU. Each element is one quad with a
 * texture. The quads of the whole scene are recorded once, so a pan or a zoom
 * only writes a matrix. Nothing is drawn at rest.
 */
export class WebGPUScene implements SceneBackend {
  readonly canvas: HTMLCanvasElement;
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
  /** whether an image is hidden as a spoiler */
  private hasHidden = false;
  private fontVersion = 0;
  private drawnFontVersion = 0;
  private fonts: FontFaceSet | null = null;

  private view = 0;
  private viewKey = "";
  private draws = 0;
  private drawTime = 0;
  private pendingRasters = 0;
  private missingRasters = 0;
  private hasMoreGifs = false;
  private hasMoreNear = false;

  constructor(private readonly options: Options) {
    this.canvas = options.ownerWindow.document.createElement("canvas");
    this.canvas.className = "excalidraw__canvas static";
    this.start();
  }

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
          ? 2
          : Math.max(
              2,
              Math.min(8, ownerWindow.navigator.hardwareConcurrency / 2),
            ),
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
      this.flush();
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
      const { core, workers, rasters } = this.parts;
      this.parts = null;
      workers.destroy();
      rasters.destroy();
      core.destroy();
    }
    this.quads = [];
    this.builtFor = [];
    this.recordedVersion = "";
  }

  destroy() {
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
      },
    };
  }

  /** ----------------------------- drawing ------------------------------ */

  render(scene: LayeredSceneRenderConfig) {
    this.scene = {
      ...scene,
      appState: snapScrollToDevicePixels(scene.appState, scene.scale),
    };
    this.flush();
  }

  flush() {
    if (this.parts && this.scene) {
      this.resizeCanvas(this.scene);
      this.draw();
    }
  }

  private resizeCanvas({ appState, scale }: LayeredSceneRenderConfig) {
    const { canvas } = this;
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
        this.continue();
      });
    }
  };

  /** Work that is left, with a draw only when the view shows it. */
  private continue() {
    const { parts, scene } = this;
    if (!parts || !scene) {
      return;
    }
    const isShown = parts.images.uploadSome();
    if (
      isShown ||
      !this.draws ||
      this.hasMoreGifs ||
      ((this.pendingRasters || this.hasMoreNear) && !this.isMoving(scene)) ||
      this.fontVersion !== this.drawnFontVersion
    ) {
      this.draw();
    } else if (parts.images.hasUploads) {
      this.schedule();
    }
  }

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
    images.uploadSome();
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
    this.drawnFontVersion = this.fontVersion;
    this.drawTime += performance.now() - start;
    if (
      images.hasUploads ||
      this.hasMoreGifs ||
      ((this.pendingRasters || this.hasMoreNear) && !this.isMoving(scene))
    ) {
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
    const { spoiler } = renderConfig;
    this.hasHidden =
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
      // the button on a hidden image stays level
      renderConfig.spoiler?.overlay?.getHoveredElementId(),
      // A turn of the view changes only the matrix, for all others.
      this.hasHidden && appState.viewpointRotation,
      this.hasHidden && appState.viewpointFlip,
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
    const near: SceneQuad[] = [];
    const rasterTime = isMoving ? MOVING_RASTER_TIME : RASTER_TIME;
    let isGifNew = false;
    let gifUploads = 0;
    this.pendingRasters = 0;
    this.missingRasters = 0;
    this.hasMoreGifs = false;

    const viewKey = [...viewBounds, px, appState.viewpointRotation].join();
    images.startView(
      !!appState.shouldCacheIgnoreZoom,
      viewKey !== this.viewKey,
    );
    this.viewKey = viewKey;
    for (const quad of this.quads) {
      const { bounds, image, raster, gif } = quad;
      const isInView = overlaps(bounds, viewBounds);
      if (image) {
        const texture = images.get(image.key, image.blob, image.thumbnail);
        if (isInView || overlaps(bounds, nearBounds)) {
          images.want(texture, image.longest * px, isInView);
        }
      } else if (gif) {
        if (isInView) {
          seenGifs.add(gif.id);
          // Its frames are canvases, and each copy can take a whole frame: the
          // new ones come one after the other.
          if (gifs.has(gif.id)) {
            this.updateGif(scene, gif);
          } else if (!gifUploads) {
            gifUploads++;
            isGifNew = this.updateGif(scene, gif) || isGifNew;
          } else {
            this.missingRasters++;
            this.hasMoreGifs = true;
          }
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
          (status === "none" && performance.now() - start < rasterTime)
        ) {
          this.drawRaster(quad, rasterScale, shown);
        } else if (status === "none") {
          this.pendingRasters++;
          this.missingRasters++;
        }
      } else if (
        raster &&
        !isMoving &&
        !rasters.get(raster.key) &&
        overlaps(bounds, nearBounds)
      ) {
        near.push(quad);
      }
    }
    images.endView();

    for (const quad of soft) {
      // Resampled while the view moves, as today, which does not count them as
      // soft then either.
      if (isMoving) {
        continue;
      }
      if (performance.now() - start >= RASTER_TIME) {
        this.pendingRasters++;
      } else {
        this.drawRaster(
          quad,
          this.getRasterScale(quad, px, scale),
          this.getShown(quad, viewBounds),
        );
      }
    }
    // at rest, what the next pan will show
    this.hasMoreNear = false;
    for (const quad of near) {
      if (this.pendingRasters || performance.now() - start >= RASTER_TIME) {
        this.hasMoreNear = true;
        break;
      }
      if (rasters.bytes < RASTER_BYTES * 0.7) {
        this.drawRaster(
          quad,
          this.getRasterScale(quad, px, scale),
          this.getShown(quad, viewBounds),
        );
      }
    }
    rasters.flush();
    if (rasters.bytes > RASTER_BYTES) {
      rasters.trim(() => true, this.view);
    }
    let gifBytes = 0;
    for (const { slot } of gifs.values()) {
      gifBytes += slot.texture.width * slot.texture.height * 4;
    }
    for (const [id, { slot }] of gifs) {
      if (gifBytes > GIF_BYTES && !seenGifs.has(id)) {
        gifs.delete(id);
        gifBytes -= slot.texture.width * slot.texture.height * 4;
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

/** Null when the browser has no WebGPU at all. It can still fail later, and
 * then calls `fallBack`. */
export const createWebGPUScene: SceneBackendFactory = (app, fallBack) =>
  app.ownerWindow.navigator.gpu
    ? new WebGPUScene({
        ownerWindow: app.ownerWindow as Window & typeof globalThis,
        getFiles: () => app.files,
        isPanning: () => app.canvasLayers.isPanning(),
        fallBack,
      })
    : null;
