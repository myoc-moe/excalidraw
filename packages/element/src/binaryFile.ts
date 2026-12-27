import { MIME_TYPES } from "@excalidraw/common";

import type {
  BinaryFileData,
  BinaryFiles,
  BlobFileData,
  DataURL,
  RereadFile,
  SerializedFileData,
} from "@excalidraw/excalidraw/types";

import { isInitializedImageElement } from "./typeChecks";

import type { ExcalidrawElement } from "./types";

// MyOC: the editor keeps image files as Blobs, not as base64 strings. A Blob
// lives outside the JS heap and is a quarter smaller than its data URL.

/** a multiple of 3, so that the base64 of the chunks can be joined */
const BASE64_CHUNK_SIZE = 3 * 0x2000;

const bytesToDataURL = (bytes: Uint8Array, mimeType: string) => {
  // many times faster, but not in every browser yet
  const { toBase64 } = bytes as Uint8Array & { toBase64?: () => string };
  if (toBase64) {
    return `data:${mimeType};base64,${toBase64.call(bytes)}` as DataURL;
  }
  const chunks: string[] = [];
  for (let start = 0; start < bytes.length; start += BASE64_CHUNK_SIZE) {
    chunks.push(
      btoa(
        String.fromCharCode(
          ...bytes.subarray(start, start + BASE64_CHUNK_SIZE),
        ),
      ),
    );
  }
  return `data:${mimeType};base64,${chunks.join("")}` as DataURL;
};

export const blobToDataURL = async (blob: Blob): Promise<DataURL> => {
  if (typeof FileReader === "undefined") {
    return bytesToDataURL(new Uint8Array(await blob.arrayBuffer()), blob.type);
  }
  // encodes outside the main thread
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as DataURL);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
};

/**
 * Reads a Blob without waiting. The `copy` event takes its data only while it
 * runs, and every other way to read a Blob on the main thread is async.
 *
 * A synchronous request can only give text, so the bytes come as the
 * characters of `x-user-defined`. The first byte is ours: without it, a file
 * that starts with a byte order mark would be decoded as UTF-8 or UTF-16.
 */
const readBlobSync = (blob: Blob) => {
  const url = URL.createObjectURL(new Blob(["-", blob]));
  try {
    const request = new XMLHttpRequest();
    request.open("GET", url, false);
    request.overrideMimeType("text/plain; charset=x-user-defined");
    request.send();
    const text = request.responseText;
    if (text.length !== blob.size + 1) {
      throw new Error("Could not read the image file");
    }
    const bytes = new Uint8Array(blob.size);
    for (let index = 0; index < bytes.length; index++) {
      bytes[index] = text.charCodeAt(index + 1);
    }
    return bytes;
  } finally {
    URL.revokeObjectURL(url);
  }
};

const dataURLToBlob = (dataURL: DataURL, mimeType: string) => {
  const dataIndexStart = dataURL.indexOf(",");
  const header = dataURL.slice(0, dataIndexStart);
  const data = dataURL.slice(dataIndexStart + 1);
  if (dataIndexStart === -1 || !header.startsWith("data:")) {
    throw new Error("Invalid data URL");
  }
  if (!header.endsWith(";base64")) {
    return new Blob([decodeURIComponent(data)], { type: mimeType });
  }
  const byteString = atob(data);
  const bytes = new Uint8Array(byteString.length);
  for (let index = 0; index < bytes.length; index++) {
    bytes[index] = byteString.charCodeAt(index);
  }
  return new Blob([bytes], { type: mimeType });
};

/**
 * The bytes of a file as a Blob of the file's type.
 * Throws when the file has a `dataURL` that is not valid.
 */
export const getBinaryFileBlob = (file: BinaryFileData): Blob => {
  if (!file.blob) {
    return dataURLToBlob(file.dataURL, file.mimeType);
  }
  return file.blob.type === file.mimeType
    ? file.blob
    : file.blob.slice(0, file.blob.size, file.mimeType);
};

/** The file with its bytes in `blob`, as the editor keeps it. */
export const toBlobFile = (file: BinaryFileData): BlobFileData => {
  const { dataURL, blob, ...metadata } = file;
  return { ...metadata, blob: getBinaryFileBlob(file) };
};

/**
 * Reads a file with `read`. A Blob of a stored file cannot be read after that
 * file is deleted, moved or replaced: the host then gives the bytes again
 * (`rereadFile`). `null` when they are gone.
 */
export const readFileOrReread = async <R>(
  file: BinaryFileData,
  rereadFile: RereadFile | undefined,
  read: (file: BinaryFileData) => Promise<R>,
): Promise<R | null> => {
  try {
    return await read(file);
  } catch (error) {
    console.warn("Could not read an image file, asking the host", error);
  }
  try {
    const blob = await rereadFile?.(file);
    return blob
      ? await read(toBlobFile({ ...file, blob, dataURL: undefined }))
      : null;
  } catch (error) {
    console.error(error);
    return null;
  }
};

/** Fails when the Blob of the file cannot be read any more. */
const checkFile = async (file: BinaryFileData) => {
  await file.blob?.slice(0, 1).arrayBuffer();
  return file;
};

/**
 * Reads the files of the image elements (`readFileOrReread`). `elements` comes
 * back without the images whose bytes are gone. An image that never had a file
 * stays.
 */
export const readElementFiles = async <
  T extends ExcalidrawElement,
  R extends {},
>(
  elements: readonly T[],
  files: BinaryFiles,
  rereadFile: RereadFile | undefined,
  read: (file: BinaryFileData) => Promise<R>,
): Promise<{ elements: T[]; files: Record<string, R> }> => {
  const readFiles: Record<string, R> = {};
  const goneFileIds = new Set<string>();
  const fileIds = new Set(
    elements
      .filter(isInitializedImageElement)
      .map(({ fileId }) => fileId)
      .filter((fileId) => files[fileId]),
  );
  await Promise.all(
    Array.from(fileIds, async (fileId) => {
      const result = await readFileOrReread(files[fileId], rereadFile, read);
      if (result) {
        readFiles[fileId] = result;
      } else {
        goneFileIds.add(fileId);
      }
    }),
  );
  return {
    elements: elements.filter(
      (element) =>
        !isInitializedImageElement(element) || !goneFileIds.has(element.fileId),
    ),
    files: readFiles,
  };
};

/**
 * For an export of the host: the elements and files that can be read now. It
 * reads only the start of each file, so a later read can still fail.
 */
export const getReadableFiles = <T extends ExcalidrawElement>(
  elements: readonly T[],
  files: BinaryFiles,
  rereadFile: RereadFile | undefined,
): Promise<{ elements: T[]; files: BinaryFiles }> =>
  readElementFiles(elements, files, rereadFile, checkFile);

/** The file with its bytes in `dataURL`, for JSON. */
export const readSerializableFile = async (
  file: BinaryFileData,
): Promise<SerializedFileData> => {
  if (!file.blob) {
    return file;
  }
  const { blob, ...metadata } = file;
  return { ...metadata, dataURL: await blobToDataURL(getBinaryFileBlob(file)) };
};

/**
 * `readSerializableFile` without waiting. It blocks the page, so use it only
 * where the data must be ready at once.
 */
export const toSerializableFile = (
  file: BinaryFileData,
): SerializedFileData => {
  if (!file.blob) {
    return file;
  }
  const { blob, ...metadata } = file;
  return {
    ...metadata,
    dataURL: bytesToDataURL(readBlobSync(blob), file.mimeType),
  };
};

/**
 * A URL that an image element can load the Blob from. Call `release` when the
 * load ends: a loaded image draws without its URL, and a URL that is not
 * revoked keeps the Blob in memory.
 */
export const createImageSource = async (
  blob: Blob,
): Promise<{ src: string; release: () => void }> => {
  if (
    // Chromium taints a canvas that draws an SVG with a `foreignObject` from an
    // object URL, and then the canvas cannot be exported
    blob.type === MIME_TYPES.svg ||
    // outside the browser an image implementation cannot load object URLs
    typeof window === "undefined"
  ) {
    return { src: await blobToDataURL(blob), release: () => {} };
  }
  const src = URL.createObjectURL(blob);
  return { src, release: () => URL.revokeObjectURL(src) };
};
