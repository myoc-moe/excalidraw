import {
  applyDarkModeFilter,
  BOUND_TEXT_PADDING,
  DEFAULT_REDUCED_GLOBAL_ALPHA,
  FRAME_STYLE,
  IMAGE_PLACEHOLDER_COLOR,
  MIME_TYPES,
  THEME,
} from "@excalidraw/common";
import {
  createPlaceholderEmbeddableLabel,
  drawElementContent,
  getBinaryFileBlob,
  getBoundTextElement,
  getCornerRadius,
  getElementAbsoluteCoords,
  getElementBounds,
  getElementContentKey,
  getElementDrawPadding,
  getThumbHashColor,
  getRenderElementWithPositionOverride,
  getTargetFrame,
  getUncroppedImageElement,
  isArrowElement,
  isElementLink,
  isEmbeddableElement,
  isFrameClippable,
  isFrameLikeElement,
  isIframeLikeElement,
  isImageElement,
  isImageSpoilerHidden,
  isInitializedImageElement,
  isTextElement,
  resolveElementRenderState,
  shouldApplyFrameClip,
} from "@excalidraw/element";
import { getRenderEnvironment } from "@excalidraw/element/renderEnvironment";

import type {
  ExcalidrawElement,
  ExcalidrawImageElement,
  NonDeletedExcalidrawElement,
} from "@excalidraw/element/types";

import {
  getElementLinkImg,
  getExternalLinkImg,
} from "../../components/hyperlink/helpers";

import { QUAD_FLOATS, QuadKind } from "./shaders";

import type { Box, Raster, RasterSource } from "./rasterTextures";
import type { LayeredSceneRenderConfig } from "../../scene/types";
import type { BinaryFileData, BinaryFiles } from "../../types";

/** One picture on the screen. Its texture is chosen for each view. */
export type SceneQuad = {
  /** see `Quad` in the shader. The part that depends on the texture is empty. */
  floats: Float32Array;
  middle: { x: number; y: number };
  /** in the scene */
  bounds: Box;
  raster: { key: string; source: RasterSource } | null;
  image: {
    key: string;
    /** null while the file is not there yet */
    blob: Blob | null;
    /** a small picture of the file that the host gave, if any */
    thumbnail: Blob | null;
    /** the longest side of the whole image, in the scene */
    longest: number;
  } | null;
  /** Its frames come from the editor. `image` shows while there is none. */
  gif: ExcalidrawImageElement | null;
  /** what `raster` is drawn with now */
  chosen: Raster | null;
};

/** what the browser can decode to a bitmap in a worker. SVG is not one. */
const BITMAP_TYPES: ReadonlySet<string> = new Set([
  MIME_TYPES.png,
  MIME_TYPES.jpg,
  MIME_TYPES.jfif,
  MIME_TYPES.webp,
  MIME_TYPES.avif,
  MIME_TYPES.bmp,
  MIME_TYPES.gif,
  MIME_TYPES.ico,
]);

const blobs = new WeakMap<BinaryFileData, Blob>();
const getBlob = (file: BinaryFileData | undefined) => {
  if (!file || !BITMAP_TYPES.has(file.mimeType)) {
    return null;
  }
  let blob = blobs.get(file);
  if (!blob) {
    blob = getBinaryFileBlob(file);
    blobs.set(file, blob);
  }
  return blob;
};

let nextObjectId = 1;
const objectIds = new WeakMap<object, number>();
const getObjectId = (object: object) => {
  let id = objectIds.get(object);
  if (!id) {
    id = nextObjectId++;
    objectIds.set(object, id);
  }
  return id;
};

/** These change nothing on the picture of an element, only where and how it is
 * put on the screen. */
const PLACE_KEYS: ReadonlySet<string> = new Set([
  "x",
  "y",
  "angle",
  "opacity",
  "version",
  "versionNonce",
  "updated",
  "index",
  "link",
  "locked",
  "groupIds",
  "frameId",
  "boundElements",
  "customData",
  "startBinding",
  "endBinding",
]);
const signatures = new WeakMap<
  ExcalidrawElement,
  { version: number; nonce: number; signature: string }
>();
const getSignature = (element: ExcalidrawElement) => {
  const known = signatures.get(element);
  if (
    known?.version === element.version &&
    known.nonce === element.versionNonce
  ) {
    return known.signature;
  }
  const signature = JSON.stringify(element, (key, value) =>
    PLACE_KEYS.has(key) ||
    // new with each label of an embed
    (key === "seed" && isTextElement(element))
      ? undefined
      : // long, and new with each change
      key === "points" || key === "pressures"
      ? getObjectId(value)
      : value,
  );
  signatures.set(element, {
    version: element.version,
    nonce: element.versionNonce,
    signature,
  });
  return signature;
};

let colorContext: CanvasRenderingContext2D | null = null;
const colors = new Map<string, readonly number[]>();
/** with the alpha multiplied in, as the blending needs it */
export const parseColor = (color: string, ownerDocument: Document) => {
  let parsed = colors.get(color);
  if (!parsed) {
    if (!colorContext) {
      const canvas = ownerDocument.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      colorContext = canvas.getContext("2d", { willReadFrequently: true })!;
    }
    colorContext.clearRect(0, 0, 1, 1);
    colorContext.fillStyle = color;
    colorContext.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = colorContext.getImageData(0, 0, 1, 1).data;
    const alpha = a / 255;
    parsed = [(r / 255) * alpha, (g / 255) * alpha, (b / 255) * alpha, alpha];
    colors.set(color, parsed);
  }
  return parsed;
};

export type QuadOptions = {
  files: BinaryFiles;
  /** changes when a font has loaded */
  fontVersion: number;
  hasFailed: (blob: Blob | null) => boolean;
  /** What is drawn now. The quads of an element can be older than that. */
  getScene: () => LayeredSceneRenderConfig;
  cache: QuadCache;
};

/** The quads of each element, and all that they were made from: after a change
 * of one element, the others stay. The caller empties it when something changes
 * that is not in `from`. */
export type QuadCache = Map<
  string,
  { from: readonly unknown[]; quads: SceneQuad[] }
>;

/**
 * Everything that the scene shows, from the bottom to the top. The same
 * decisions as `renderSceneElements` and `renderElement`, which draw at once.
 */
export const createQuads = (
  scene: LayeredSceneRenderConfig,
  options: QuadOptions,
): SceneQuad[] => {
  const { appState, elementsMap, allElementsMap, renderConfig } = scene;
  const ownerDocument = scene.canvas.ownerDocument;
  const isDark = appState.theme === THEME.DARK;
  const quads: SceneQuad[] = [];
  const inFrameGroups = new Map<string, boolean>();

  const getState = (element: ExcalidrawElement) =>
    resolveElementRenderState(
      element,
      elementsMap,
      renderConfig,
      allElementsMap,
    );
  type State = ReturnType<typeof getState>;

  const getClip = (element: ExcalidrawElement, state: State) => {
    if (
      !(element.frameId || appState.frameToHighlight?.id) ||
      !appState.frameRendering.enabled ||
      !appState.frameRendering.clip ||
      !isFrameClippable(element, elementsMap)
    ) {
      return null;
    }
    const target = getTargetFrame(element, elementsMap, appState);
    if (!target) {
      return null;
    }
    const frameState = getState(target);
    const frame = getRenderElementWithPositionOverride(
      target,
      frameState.offset,
    );
    const isMoved = [state, frameState].some(
      ({ offset }) => offset.x !== 0 || offset.y !== 0,
    );
    return (element.frameId === frame.id && isMoved) ||
      shouldApplyFrameClip(
        getRenderElementWithPositionOverride(element, state.offset),
        frame,
        appState,
        elementsMap,
        inFrameGroups,
      )
      ? frame
      : null;
  };
  type Clip = ReturnType<typeof getClip>;

  const add = (
    element: NonDeletedExcalidrawElement,
    state: State,
    clip: Clip,
    {
      kind,
      opacity = 1,
      raster = null,
      image = null,
      gif = null,
      isFlipped = false,
      radius = 0,
      uv = [0, 0, 1, 1],
      color,
    }: Partial<Pick<SceneQuad, "raster" | "image" | "gif">> & {
      kind: typeof QuadKind[keyof typeof QuadKind];
      opacity?: number;
      isFlipped?: boolean;
      radius?: number;
      uv?: Box;
      color?: string;
    },
  ) => {
    const [x1, y1, x2, y2] = getElementAbsoluteCoords(element, allElementsMap);
    const { x: offsetX, y: offsetY } = state.offset;
    const middle = {
      x: (x1 + x2) / 2 + offsetX,
      y: (y1 + y2) / 2 + offsetY,
    };
    const isDimmed =
      appState.openDialog?.name === "elementLinkSelector" &&
      !appState.selectedElementIds[element.id] &&
      !appState.hoveredElementIds[element.id];
    const floats = new Float32Array(QUAD_FLOATS);
    const cos = Math.cos(element.angle);
    const sin = Math.sin(element.angle);
    const [flipX, flipY] =
      isFlipped && isImageElement(element) ? element.scale : [1, 1];
    floats.set([cos * flipX, sin * flipX, -sin * flipY, cos * flipY]);
    floats.set([0, 0, (x2 - x1) / 2, (y2 - y1) / 2, ...uv], 4);
    floats.set(
      [
        radius,
        state.opacity * opacity * (isDimmed ? DEFAULT_REDUCED_GLOBAL_ALPHA : 1),
        0,
        kind,
      ],
      12,
    );
    // the middle of these comes with the origin, in `writeQuad`
    if (clip) {
      floats.set(
        [
          clip.x + clip.width / 2,
          clip.y + clip.height / 2,
          clip.width / 2,
          clip.height / 2,
        ],
        16,
      );
    }
    const label = isArrowElement(element)
      ? getBoundTextElement(element, allElementsMap)
      : null;
    if (label && kind === QuadKind.raster) {
      const coords = getElementAbsoluteCoords(label, allElementsMap);
      floats.set(
        [
          coords[4] + offsetX,
          coords[5] + offsetY,
          label.width / 2 + BOUND_TEXT_PADDING,
          label.height / 2 + BOUND_TEXT_PADDING,
        ],
        20,
      );
    }
    if (color) {
      floats.set(parseColor(color, ownerDocument), 24);
    }
    const bounds = getElementBounds(element, allElementsMap);
    const padding = kind === QuadKind.image ? 0 : 20;
    quads.push({
      floats,
      middle,
      bounds: [
        bounds[0] + offsetX - padding,
        bounds[1] + offsetY - padding,
        bounds[2] + offsetX + padding,
        bounds[3] + offsetY + padding,
      ],
      raster,
      image,
      gif,
      chosen: null,
    });
  };

  const getRaster = (
    element: NonDeletedExcalidrawElement,
    extraSignature = "",
  ) => {
    const [x1, y1, x2, y2] = getElementAbsoluteCoords(element, allElementsMap);
    const padding = getElementDrawPadding(element);
    const halfWidth = (x2 - x1) / 2 + padding;
    const halfHeight = (y2 - y1) / 2 + padding;
    let signature: string | null = null;
    return {
      key: `${element.type}:${element.id}`,
      source: {
        // only for an element that the view comes to
        get signature() {
          signature ??= `${appState.theme}|${extraSignature}|${
            isTextElement(element) ? options.fontVersion : ""
          }|${getSignature(element)}`;
          return signature;
        },
        box: [-halfWidth, -halfHeight, halfWidth, halfHeight] as const,
        draw: (context: CanvasRenderingContext2D) => {
          const now = options.getScene();
          drawElementContent(
            element,
            now.allElementsMap,
            context,
            now.renderConfig,
            now.appState.zoom.value,
          );
        },
      },
    };
  };

  const addImage = (
    element: ExcalidrawImageElement & NonDeletedExcalidrawElement,
    state: State,
    clip: Clip,
  ) => {
    const entry = element.fileId
      ? renderConfig.imageCache.get(element.fileId)
      : undefined;
    const isHidden = isImageSpoilerHidden(element, renderConfig.spoiler);
    const radius = element.roundness
      ? getCornerRadius(Math.min(element.width, element.height), element)
      : 0;
    const { crop } = element;
    const uv: Box = crop
      ? [
          crop.x / crop.naturalWidth,
          crop.y / crop.naturalHeight,
          (crop.x + crop.width) / crop.naturalWidth,
          (crop.y + crop.height) / crop.naturalHeight,
        ]
      : [0, 0, 1, 1];
    const shared = {
      kind: QuadKind.image,
      isFlipped: true,
      radius,
      uv,
      color: getImageColor(element, renderConfig.theme),
    };
    const gif = entry?.gif?.frames.length ? element : null;
    const key = `${element.fileId}`;
    const file = options.files[key];
    const blob = getBlob(file);
    const thumbnail =
      entry?.thumbnailBlob &&
      // a JPEG has lost the transparency of the file
      (!blob ||
        entry.mimeType !== MIME_TYPES.jpg ||
        blob.type === MIME_TYPES.jpg)
        ? entry.thumbnailBlob
        : null;
    if (
      !isHidden &&
      (blob || (!file && thumbnail)) &&
      isInitializedImageElement(element) &&
      element.status !== "error" &&
      !options.hasFailed(blob)
    ) {
      const longest = Math.max(
        element.width / (uv[2] - uv[0]),
        element.height / (uv[3] - uv[1]),
      );
      const image = {
        key,
        blob,
        thumbnail,
        longest,
      };
      if (crop && element.id === appState.croppingElementId) {
        add(
          getUncroppedImageElement(element, elementsMap) as typeof element,
          state,
          clip,
          { ...shared, image, uv: [0, 0, 1, 1], radius: 0, opacity: 0.1 },
        );
      }
      add(element, state, clip, { ...shared, image, gif });
      return;
    }
    const image = entry?.image;
    const raster = getRaster(
      element,
      `${isHidden}:${
        image && !(image instanceof Promise) ? getObjectId(image) : "none"
      }:${entry?.gifDecodeStatus}:${getElementContentKey(
        element,
        renderConfig,
      )}`,
    );
    add(element, state, clip, {
      kind: QuadKind.raster,
      // a placeholder is not flipped
      isFlipped: !!entry,
      raster,
    });
  };

  const addElement = (
    element: NonDeletedExcalidrawElement,
    state: State,
    clip: Clip,
  ) => {
    if (isFrameLikeElement(element)) {
      const { enabled, outline } = appState.frameRendering;
      if (enabled && outline) {
        add(element, state, clip, {
          kind: QuadKind.frame,
          color: applyDarkModeFilter(FRAME_STYLE.strokeColor, isDark),
        });
      }
    } else if (isImageElement(element)) {
      addImage(element, state, clip);
    } else {
      add(element, state, clip, {
        kind: QuadKind.raster,
        raster: getRaster(element),
      });
    }
  };

  const getLinkStates = () => {
    const environment = getRenderEnvironment(renderConfig.renderEnvironment);
    return `${getElementLinkImg(environment).status}:${
      getExternalLinkImg(environment).status
    }`;
  };

  const addLink = (element: NonDeletedExcalidrawElement, state: State) => {
    if (
      renderConfig.renderLinks === false ||
      !element.link ||
      appState.selectedElementIds[element.id]
    ) {
      return;
    }
    const environment = getRenderEnvironment(renderConfig.renderEnvironment);
    const type = isElementLink(element.link) ? "element" : "external";
    const link =
      type === "element"
        ? getElementLinkImg(environment)
        : getExternalLinkImg(environment);
    if (link.status !== "decoded") {
      return;
    }
    const background = appState.viewBackgroundColor || "#ffffff";
    add(element, state, null, {
      kind: QuadKind.link,
      raster: {
        key: `link:${type}`,
        source: {
          signature: background,
          box: [-7, -7, 7, 7],
          draw: (context) => {
            context.fillStyle = "#ffffff";
            context.fillStyle = background;
            context.fillRect(-7, -7, 14, 14);
            context.drawImage(link.img, -7, -7, 14, 14);
          },
        },
      },
    });
    // it is at the top right corner, not in the middle
    const quad = quads[quads.length - 1];
    const [, , halfWidth, halfHeight] = quad.floats.subarray(4, 8);
    const [a, b, c, d] = quad.floats;
    quad.middle = {
      x: quad.middle.x + a * halfWidth - c * halfHeight,
      y: quad.middle.y + b * halfWidth - d * halfHeight,
    };
  };

  const attempt = (
    element: NonDeletedExcalidrawElement,
    addAll: () => void,
  ) => {
    try {
      addAll();
    } catch (error) {
      console.error(error, element.id);
    }
  };

  const linkStates = renderConfig.renderLinks === false ? "" : getLinkStates();

  /** Everything that the quads of an element come from. */
  const getSources = (
    element: NonDeletedExcalidrawElement,
    state: State,
    clip: Clip,
    label: ReturnType<typeof getBoundTextElement>,
    labelState: State | null,
  ) => {
    const sources: unknown[] = [
      element,
      // one can change in place
      element.version,
      element.versionNonce,
      state.opacity,
      state.offset.x,
      state.offset.y,
      clip && `${clip.x},${clip.y},${clip.width},${clip.height}`,
      label,
      label?.version,
      label?.versionNonce,
      labelState?.opacity,
      labelState && `${labelState.offset.x},${labelState.offset.y}`,
    ];
    if (element.link) {
      sources.push(!!appState.selectedElementIds[element.id], linkStates);
    }
    if (isImageElement(element)) {
      const entry = element.fileId
        ? renderConfig.imageCache.get(element.fileId)
        : undefined;
      const file = options.files[`${element.fileId}`];
      sources.push(
        entry,
        entry?.image,
        entry?.thumbnailBlob,
        entry?.gif,
        entry?.gif?.frames.length,
        entry?.gifDecodeStatus,
        file,
      );
    }
    return sources;
  };

  /** Not for what depends on more than `getSources` tells. */
  const canKeep = (element: NonDeletedExcalidrawElement) =>
    !appState.openDialog &&
    !(
      isImageElement(element) &&
      isImageSpoilerHidden(element, renderConfig.spoiler)
    );
  const kept: QuadCache = new Map();

  // While elements are dragged into a frame, they can have their own order.
  const elements = appState.selectedElementsAreBeingDragged
    ? scene.visibleElements
    : [...elementsMap.values()];

  for (const element of elements) {
    if (
      isIframeLikeElement(element) ||
      // comes with its container
      (isTextElement(element) &&
        element.containerId &&
        elementsMap.has(element.containerId))
    ) {
      continue;
    }
    attempt(element, () => {
      const state = getState(element);
      const clip = getClip(element, state);
      const label = getBoundTextElement(element, elementsMap);
      const labelState = label && getState(label);
      const from = canKeep(element)
        ? getSources(element, state, clip, label, labelState)
        : null;
      const old = from && options.cache.get(element.id);
      if (
        from &&
        old &&
        old.from.length === from.length &&
        from.every((value, index) => value === old.from[index])
      ) {
        quads.push(...old.quads);
        kept.set(element.id, old);
        return;
      }
      const first = quads.length;
      addElement(element, state, clip);
      if (label) {
        addElement(label, labelState!, clip);
      }
      addLink(element, state);
      if (from) {
        kept.set(element.id, { from, quads: quads.slice(first) });
      }
    });
  }
  for (const element of elements) {
    if (!isIframeLikeElement(element)) {
      continue;
    }
    attempt(element, () => {
      const state = getState(element);
      const clip = getClip(element, state);
      const isValid = renderConfig.embedsValidationStatus.get(element.id);
      add(element, state, clip, {
        kind: QuadKind.raster,
        raster: getRaster(element, `${isValid}`),
      });
      if (
        isEmbeddableElement(element) &&
        isValid !== true &&
        element.width &&
        element.height
      ) {
        addElement(
          {
            ...createPlaceholderEmbeddableLabel(
              element,
              renderConfig.renderEnvironment,
            ),
            id: element.id,
            frameId: element.frameId,
          },
          state,
          clip,
        );
      }
      addLink(element, state);
    });
  }
  renderConfig.pendingFlowchartNodes?.forEach((element) => {
    attempt(element, () => addElement(element, getState(element), null));
  });
  options.cache.clear();
  kept.forEach((entry, id) => options.cache.set(id, entry));
  return quads;
};

/** What an image shows until its first texture is there: its own color, so that
 * the picture comes out of it and not out of a grey box. */
const getImageColor = (
  { thumbHash }: ExcalidrawImageElement,
  theme: LayeredSceneRenderConfig["renderConfig"]["theme"],
) => {
  const known = thumbHash ? imageColors.get(thumbHash) : undefined;
  const color = known ?? (thumbHash ? getThumbHashColor(thumbHash) : undefined);
  if (thumbHash && color && !known) {
    imageColors.set(thumbHash, color);
  }
  return color ?? IMAGE_PLACEHOLDER_COLOR[theme];
};
const imageColors = new Map<string, string>();
