// -----------------------------------------------------------------------------
// ExcalidrawImageElement & related helpers
// -----------------------------------------------------------------------------

import {
  DEFAULT_GIF_AUTO_DECODE_MAX_FILE_SIZE_BYTES,
  MIME_TYPES,
  SVG_NS,
} from "@excalidraw/common";
import { rgbaToThumbHash, thumbHashToRGBA } from "thumbhash";

import type {
  AppClassProperties,
  BinaryFileData,
  BinaryFiles,
  RereadFile,
} from "@excalidraw/excalidraw/types";

import { getRenderEnvironment } from "./renderEnvironment";
import { isInitializedImageElement } from "./typeChecks";
import {
  createImageSource,
  getBinaryFileBlob,
  readFileOrReread,
} from "./binaryFile";
import { gifFrames } from "./gifFrames";

import type {
  ExcalidrawElement,
  FileId,
  InitializedExcalidrawImageElement,
} from "./types";

const THUMB_HASH_MAX_DIMENSION = 100;
const thumbHashCanvasCache = new Map<string, HTMLCanvasElement>();
const invalidThumbHashes = new Set<string>();

const bytesToBase64 = (bytes: Uint8Array) => {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
};

const base64ToBytes = (base64: string) => {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
};

export const generateThumbHash = (image: HTMLImageElement) => {
  const naturalWidth = image.naturalWidth || image.width;
  const naturalHeight = image.naturalHeight || image.height;
  if (!naturalWidth || !naturalHeight) {
    return null;
  }

  const scale = Math.min(
    1,
    THUMB_HASH_MAX_DIMENSION / Math.max(naturalWidth, naturalHeight),
  );
  const width = Math.max(1, Math.round(naturalWidth * scale));
  const height = Math.max(1, Math.round(naturalHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) {
    return null;
  }

  context.drawImage(image, 0, 0, width, height);
  const imageData = context.getImageData(0, 0, width, height);
  return bytesToBase64(rgbaToThumbHash(width, height, imageData.data));
};

/** Call it when the browser has emptied the canvases. */
export const clearThumbHashPlaceholders = () => thumbHashCanvasCache.clear();

/** The pixels of a ThumbHash, at most 32 x 32, or null when it is not valid. */
export const decodeThumbHash = (thumbHash: string) => {
  if (invalidThumbHashes.has(thumbHash)) {
    return null;
  }
  try {
    return thumbHashToRGBA(base64ToBytes(thumbHash));
  } catch (error) {
    invalidThumbHashes.add(thumbHash);
    console.warn("Invalid ThumbHash", error);
    return null;
  }
};

export const getThumbHashPlaceholder = (thumbHash: string) => {
  if (invalidThumbHashes.has(thumbHash)) {
    return null;
  }
  const cached = thumbHashCanvasCache.get(thumbHash);
  if (cached) {
    return cached;
  }

  try {
    const { w, h, rgba } = thumbHashToRGBA(base64ToBytes(thumbHash));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const context = canvas.getContext("2d");
    if (!context) {
      return null;
    }
    const imageData = context.createImageData(w, h);
    imageData.data.set(rgba);
    context.putImageData(imageData, 0, 0);
    thumbHashCanvasCache.set(thumbHash, canvas);
    return canvas;
  } catch (error) {
    invalidThumbHashes.add(thumbHash);
    console.warn("Invalid ThumbHash", error);
    return null;
  }
};

export const loadHTMLImageElement = (
  src: string,
  createImage: () => HTMLImageElement = () =>
    getRenderEnvironment().createImage(),
) => {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = createImage();
    image.onload = () => {
      resolve(image);
    };
    image.onerror = (error) => {
      reject(error);
    };
    image.src = src;
  });
};

/**
 * The Blob to draw a file with: an SVG is made complete enough to draw.
 * `null` when the file is best drawn from its `dataURL` as it is.
 */
export const getDisplayBlob = async (
  file: BinaryFileData,
): Promise<Blob | null> => {
  if (file.mimeType !== MIME_TYPES.svg) {
    return file.blob ? getBinaryFileBlob(file) : null;
  }
  try {
    const text = await getBinaryFileBlob(file).text();
    return new Blob([normalizeSVG(text)], { type: MIME_TYPES.svg });
  } catch (error) {
    // the browser can still accept what we cannot parse
    console.error(error);
    return file.blob ? getBinaryFileBlob(file) : null;
  }
};

const loadFileImage = async (
  file: BinaryFileData,
  createImage?: () => HTMLImageElement,
) => {
  const blob = await getDisplayBlob(file);
  if (!blob) {
    return loadHTMLImageElement(file.dataURL!, createImage);
  }
  const { src, release } = await createImageSource(blob);
  try {
    return await loadHTMLImageElement(src, createImage);
  } finally {
    release();
  }
};

export type ImageDimensions = Pick<
  HTMLImageElement,
  "naturalWidth" | "naturalHeight"
>;

/** MyOC: does not decode the pixels, so it is cheap for a large image */
export const readImageDimensions = async (
  file: Blob,
  createImage?: () => HTMLImageElement,
): Promise<ImageDimensions> => {
  const { src, release } = await createImageSource(file);
  try {
    const image = await loadHTMLImageElement(src, createImage);
    return {
      naturalWidth: image.naturalWidth,
      naturalHeight: image.naturalHeight,
    };
  } finally {
    release();
  }
};

/** MyOC: the thumbnail that shows in place of a file, once it has loaded */
export const getLoadedThumbnail = (
  entry: ReturnType<AppClassProperties["imageCache"]["get"]>,
) =>
  entry?.isPlaceholder && !(entry.image instanceof Promise)
    ? entry.image
    : undefined;

/** `readFileOrReread`, but it fails when the bytes are gone. */
const readImageFile = async <R extends {}>(
  file: BinaryFileData,
  rereadFile: RereadFile | undefined,
  read: (file: BinaryFileData) => Promise<R>,
): Promise<R> => {
  const result = await readFileOrReread(file, rereadFile, read);
  if (!result) {
    throw new Error("Could not load the image file");
  }
  return result;
};

/** NOTE: updates cache even if already populated with given image. Thus,
 * you should filter out the images upstream if you want to optimize this. */
export const updateImageCache = async ({
  fileIds,
  files,
  imageCache,
  onImageCacheUpdate,
  gifAutoDecodeMaxFileSizeBytes = DEFAULT_GIF_AUTO_DECODE_MAX_FILE_SIZE_BYTES,
  forceGifDecode = false,
  createImage,
  rereadFile,
}: {
  fileIds: FileId[];
  files: BinaryFiles;
  imageCache: AppClassProperties["imageCache"];
  onImageCacheUpdate?: (fileId: FileId) => void;
  gifAutoDecodeMaxFileSizeBytes?: number;
  forceGifDecode?: boolean;
  /** creates images in the owner window so cross-document scenes keep
   * runtime ownership of their HTMLImageElements */
  createImage?: () => HTMLImageElement;
  /** asked for the bytes when a Blob cannot be read any more */
  rereadFile?: RereadFile;
}) => {
  const updatedFiles = new Map<FileId, true>();
  const erroredFiles = new Map<FileId, true>();

  await Promise.all(
    fileIds.reduce((promises, fileId) => {
      const fileData = files[fileId as string];
      if (fileData && !updatedFiles.has(fileId)) {
        updatedFiles.set(fileId, true);
        return promises.concat(
          (async () => {
            try {
              if (fileData.mimeType === MIME_TYPES.binary) {
                throw new Error("Only images can be added to ImageCache");
              }

              const previousCacheEntry = imageCache.get(fileId);
              // MyOC: a placeholder (thumbnail) that has loaded stays in the
              // cache until the new image is ready, so the renderer keeps
              // drawing it instead of the blur or the GIF decode placeholder
              const loadedPlaceholder = getLoadedThumbnail(previousCacheEntry);
              const isGif = fileData.mimeType === MIME_TYPES.gif;
              let blob: Blob | undefined;
              const imagePromise = readImageFile(
                fileData,
                rereadFile,
                (file) => {
                  blob = file.blob;
                  return loadFileImage(file, createImage);
                },
              );
              const data = {
                image: imagePromise,
                mimeType: fileData.mimeType,
                gifDecodeStatus: isGif ? "pending" : undefined,
              } as const;

              let image: HTMLImageElement | Promise<HTMLImageElement> =
                imagePromise;
              let gif: Awaited<ReturnType<typeof gifFrames.open>> | undefined;
              let gifDecodeStatus: "success" | "error" | "deferred" | undefined;
              let failed = false;

              // store the promise immediately to indicate there's an in-progress
              // initialization (skipped while a loaded placeholder is shown)
              if (!loadedPlaceholder) {
                imageCache.set(fileId, data);
                if (isGif) {
                  onImageCacheUpdate?.(fileId);
                }
              }

              try {
                image = await imagePromise;
                if (isGif && !loadedPlaceholder) {
                  imageCache.set(fileId, { ...data, image });
                  onImageCacheUpdate?.(fileId);
                }
                if (
                  isGif &&
                  !forceGifDecode &&
                  getBinaryFileBlob(fileData).size >
                    gifAutoDecodeMaxFileSizeBytes
                ) {
                  gifDecodeStatus = "deferred";
                } else if (isGif) {
                  gif = await readImageFile(fileData, rereadFile, (file) =>
                    gifFrames.open(getBinaryFileBlob(file), async () => {
                      const blob = await rereadFile?.(file);
                      return (
                        blob &&
                        getBinaryFileBlob({ ...file, blob, dataURL: undefined })
                      );
                    }),
                  );
                  gifDecodeStatus = "success";
                }
              } catch (error: any) {
                failed = true;
                erroredFiles.set(fileId, true);
                if (isGif) {
                  gifDecodeStatus = "error";
                }
              }

              const placeholderTransition = loadedPlaceholder
                ? {
                    placeholderImage: loadedPlaceholder,
                    transitionStart: performance.now(),
                  }
                : {};

              if (failed) {
                // a failed GIF keeps its error status in the cache. A failed
                // image keeps its rejected promise, so the element is drawn
                // with the image placeholder and App marks it as errored.
                if (isGif || loadedPlaceholder) {
                  imageCache.set(fileId, {
                    ...data,
                    image,
                    gif,
                    gifDecodeStatus,
                    ...placeholderTransition,
                  });
                }
                if (isGif) {
                  onImageCacheUpdate?.(fileId);
                }
                return;
              }

              imageCache.set(fileId, {
                ...data,
                image,
                blob,
                gif,
                gifDecodeStatus,
                ...placeholderTransition,
              });
              onImageCacheUpdate?.(fileId);
            } catch (error: any) {
              erroredFiles.set(fileId, true);
            }
          })(),
        );
      }
      return promises;
    }, [] as Promise<any>[]),
  );

  return {
    imageCache,
    /** includes errored files because they cache was updated nonetheless */
    updatedFiles,
    /** files that failed when creating HTMLImageElement */
    erroredFiles,
  };
};

export const getInitializedImageElements = (
  elements: readonly ExcalidrawElement[],
) =>
  elements.filter((element) =>
    isInitializedImageElement(element),
  ) as InitializedExcalidrawImageElement[];

export const isHTMLSVGElement = (node: Node | null): node is SVGElement => {
  // lower-casing due to XML/HTML convention differences
  // https://johnresig.com/blog/nodename-case-sensitivity
  return node?.nodeName.toLowerCase() === "svg";
};

export const normalizeSVG = (SVGString: string) => {
  const doc = new DOMParser().parseFromString(SVGString, MIME_TYPES.svg);
  const svg = doc.querySelector("svg");
  const errorNode = doc.querySelector("parsererror");
  if (errorNode || !isHTMLSVGElement(svg)) {
    throw new Error("Invalid SVG");
  } else {
    if (!svg.hasAttribute("xmlns")) {
      svg.setAttribute("xmlns", SVG_NS);
    }

    let width = svg.getAttribute("width");
    let height = svg.getAttribute("height");

    // Do not use % or auto values for width/height
    // to avoid scaling issues when rendering at different sizes/zoom levels
    if (width?.includes("%") || width === "auto") {
      width = null;
    }
    if (height?.includes("%") || height === "auto") {
      height = null;
    }

    const viewBox = svg.getAttribute("viewBox");

    if (!width || !height) {
      width = width || "50";
      height = height || "50";

      if (viewBox) {
        const match = viewBox.match(
          /\d+ +\d+ +(\d+(?:\.\d+)?) +(\d+(?:\.\d+)?)/,
        );
        if (match) {
          [, width, height] = match;
        }
      }

      svg.setAttribute("width", width);
      svg.setAttribute("height", height);
    }

    // Make sure viewBox is set
    if (!viewBox) {
      svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    }

    return svg.outerHTML;
  }
};
