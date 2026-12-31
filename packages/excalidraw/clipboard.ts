import {
  ALLOWED_PASTE_MIME_TYPES,
  EXPORT_DATA_TYPES,
  MIME_TYPES,
  arrayToMap,
  isMemberOf,
  isPromiseLike,
  EVENT,
} from "@excalidraw/common";

import { mutateElement } from "@excalidraw/element";
import { deepCopyElement } from "@excalidraw/element";
import {
  getBinaryFileBlob,
  readElementFiles,
  readSerializableFile,
  toSerializableFile,
} from "@excalidraw/element";
import {
  isFrameLikeElement,
  isInitializedImageElement,
} from "@excalidraw/element";

import { getContainingFrame } from "@excalidraw/element";

import type { ValueOf } from "@excalidraw/common/utility-types";

import type { IMAGE_MIME_TYPES, STRING_MIME_TYPES } from "@excalidraw/common";
import type {
  ExcalidrawElement,
  ExcalidrawFrameLikeElement,
  FileId,
  NonDeletedExcalidrawElement,
} from "@excalidraw/element/types";

import { ExcalidrawError } from "./errors";
import {
  createFile,
  isSupportedImageFileType,
  normalizeFile,
} from "./data/blob";

import type { BinaryFileData, BinaryFiles, RereadFile } from "./types";

type ElementsClipboard = {
  type: typeof EXPORT_DATA_TYPES.excalidrawClipboard;
  elements: readonly NonDeletedExcalidrawElement[];
  files: BinaryFiles | undefined;
};

export type PastedMixedContent = { type: "text" | "imageUrl"; value: string }[];

export interface ClipboardData {
  elements?: readonly ExcalidrawElement[];
  files?: BinaryFiles;
  text?: string;
  mixedContent?: PastedMixedContent;
  errorMessage?: string;
  programmaticAPI?: boolean;
}

type AllowedPasteMimeTypes = typeof ALLOWED_PASTE_MIME_TYPES[number];

const WEB_EXCALIDRAW_CLIPBOARD_MIME_TYPE = `web ${MIME_TYPES.excalidrawClipboard}`;

type ParsedClipboardEventTextData =
  | { type: "text"; value: string }
  | { type: "mixedContent"; value: PastedMixedContent };

export const probablySupportsClipboardReadText =
  "clipboard" in navigator && "readText" in navigator.clipboard;

export const probablySupportsClipboardWriteText =
  "clipboard" in navigator && "writeText" in navigator.clipboard;

export const probablySupportsClipboardBlob =
  "clipboard" in navigator &&
  "write" in navigator.clipboard &&
  "ClipboardItem" in window &&
  "toBlob" in HTMLCanvasElement.prototype;

/** Chromium only. Firefox and Safari refuse the whole item for such a type. */
const supportsWebClipboardType = () =>
  window.ClipboardItem?.supports?.(WEB_EXCALIDRAW_CLIPBOARD_MIME_TYPE) ?? false;

const supportsClipboardBlob = () =>
  "clipboard" in navigator &&
  "write" in navigator.clipboard &&
  "ClipboardItem" in window &&
  "toBlob" in HTMLCanvasElement.prototype;

const clipboardContainsElements = (
  contents: any,
): contents is { elements: ExcalidrawElement[]; files?: BinaryFiles } => {
  if (
    [
      EXPORT_DATA_TYPES.excalidraw,
      EXPORT_DATA_TYPES.excalidrawClipboard,
      EXPORT_DATA_TYPES.excalidrawClipboardWithAPI,
    ].includes(contents?.type) &&
    Array.isArray(contents.elements)
  ) {
    return true;
  }
  return false;
};

export const createPasteEvent = ({
  types,
  files,
}: {
  types?: { [key in AllowedPasteMimeTypes]?: string | File };
  files?: File[];
}) => {
  if (!types && !files) {
    console.warn("createPasteEvent: no types or files provided");
  }

  const event = new ClipboardEvent(EVENT.PASTE, {
    clipboardData: new DataTransfer(),
  });

  if (types) {
    for (const [type, value] of Object.entries(types)) {
      if (typeof value !== "string") {
        files = files || [];
        files.push(value);
        continue;
      }
      try {
        event.clipboardData?.items.add(value, type);
        if (event.clipboardData?.getData(type) !== value) {
          throw new Error(`Failed to set "${type}" as clipboardData item`);
        }
      } catch (error: any) {
        throw new Error(error.message);
      }
    }
  }

  if (files) {
    let idx = -1;
    for (const file of files) {
      idx++;
      try {
        event.clipboardData?.items.add(file);
        if (event.clipboardData?.files[idx] !== file) {
          throw new Error(
            `Failed to set file "${file.name}" as clipboardData item`,
          );
        }
      } catch (error: any) {
        throw new Error(error.message);
      }
    }
  }

  return event;
};

/** The elements of a copy. One whose frame is not copied leaves the frame. */
const getElementsToCopy = (
  elements: readonly NonDeletedExcalidrawElement[],
): NonDeletedExcalidrawElement[] => {
  const elementsMap = arrayToMap(elements);
  const framesToCopy = new Set<ExcalidrawFrameLikeElement>(
    elements.filter((element) => isFrameLikeElement(element)),
  );
  return elements.map((element) => {
    if (
      getContainingFrame(element, elementsMap) &&
      !framesToCopy.has(getContainingFrame(element, elementsMap)!)
    ) {
      const copiedElement = deepCopyElement(element);
      mutateElement(copiedElement, elementsMap, {
        frameId: null,
      });
      return copiedElement;
    }

    return element;
  });
};

export const serializeAsClipboardJSON = ({
  elements,
  files,
}: {
  elements: readonly NonDeletedExcalidrawElement[];
  files: BinaryFiles | null;
}) => {
  let foundFile = false;

  const _files = elements.reduce((acc, element) => {
    if (isInitializedImageElement(element)) {
      foundFile = true;
      if (files && files[element.fileId]) {
        acc[element.fileId] ??= toSerializableFile(files[element.fileId]);
      }
    }
    return acc;
  }, {} as BinaryFiles);

  if (foundFile && !files) {
    console.warn(
      "copyToClipboard: attempting to file element(s) without providing associated `files` object.",
    );
  }

  // select bound text elements when copying
  const contents: ElementsClipboard = {
    type: EXPORT_DATA_TYPES.excalidrawClipboard,
    elements: getElementsToCopy(elements),
    files: files ? _files : undefined,
  };

  return JSON.stringify(contents);
};

const getImageFileIds = (elements: readonly ExcalidrawElement[]) => [
  ...new Set(
    elements.filter(isInitializedImageElement).map(({ fileId }) => fileId),
  ),
];

const convertImageFileToPNG = async (file: File): Promise<Blob> => {
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;

    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("Could not create a canvas context for clipboard image");
    }
    context.drawImage(bitmap, 0, 0);

    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error("Could not encode clipboard image as PNG"));
        }
      }, MIME_TYPES.png);
    });
  } finally {
    bitmap.close();
  }
};

/** The last copy that was started, while the system clipboard waits for it. */
let pendingCopy: Promise<Blob> | null = null;
let lastCopyId = 0;

/**
 * The JSON of a copy that the system clipboard does not have yet. A paste right
 * after the copy must use it: its event still has the data from before.
 */
export const getPendingCopy = () =>
  pendingCopy && pendingCopy.then((json) => json.text());

/**
 * Call it when anything else is copied. A copy that still reads its images then
 * stops, so that it does not replace the newer one.
 */
export const supersedePendingCopy = () => {
  pendingCopy = null;
  return ++lastCopyId;
};

export const copyToClipboard = async (
  elements: readonly NonDeletedExcalidrawElement[],
  files: BinaryFiles | null,
  /** supply if available to make the operation more certain to succeed */
  clipboardEvent?: ClipboardEvent | null,
  rereadFile?: RereadFile,
  createCopyKey?: () => string | null,
) => {
  const copyId = supersedePendingCopy();
  const isSuperseded = () => copyId !== lastCopyId;
  // one image goes on the clipboard as a picture, and needs no label
  const copyKey =
    elements.length > 1 && elements.some(isInitializedImageElement)
      ? createCopyKey?.() ?? null
      : null;

  // An event takes its data only while it runs. Without one (a keyboard copy
  // runs at keydown), the clipboard waits for the data.
  if (clipboardEvent) {
    let json: string | null = null;
    try {
      json = serializeAsClipboardJSON({ elements, files });
    } catch (error) {
      // a Blob that cannot be read any more: only the host can get its bytes
      // again, and that takes longer than the event
      console.warn(error);
    }
    if (json !== null) {
      return writeToClipboard(
        json,
        async (fileId) => files![fileId],
        elements,
        files,
        isSuperseded,
        copyKey && createCopyLabel(copyKey, elements),
        clipboardEvent,
      );
    }
  }

  const content = readElementFiles(
    // now: the editor changes elements in place
    elements.map((element) => deepCopyElement(element)),
    files ?? {},
    rereadFile,
    // A Blob for each file: one string with the bytes of many images takes the
    // memory several times, and freezes the page.
    async (file) => ({
      file,
      json: new Blob([JSON.stringify(await readSerializableFile(file))]),
    }),
  );
  const json = content.then((read) => {
    if (elements.length && !read.elements.length) {
      throw new Error("Error copying to clipboard.");
    }
    const type = JSON.stringify(EXPORT_DATA_TYPES.excalidrawClipboard);
    const copied = JSON.stringify(getElementsToCopy(read.elements));
    return new Blob([
      `{"type":${type},"elements":${copied},"files":{`,
      ...getImageFileIds(read.elements)
        .filter((fileId) => read.files[fileId])
        .flatMap((fileId, index) => [
          `${index ? "," : ""}${JSON.stringify(fileId)}:`,
          read.files[fileId].json,
        ]),
      "}}",
    ]);
  });
  pendingCopy = json;
  try {
    await writeToClipboard(
      json,
      async (fileId) => (await content).files[fileId].file,
      elements,
      files,
      isSuperseded,
      copyKey &&
        content.then((read) => createCopyLabel(copyKey, read.elements)),
    );
  } finally {
    if (pendingCopy === json) {
      pendingCopy = null;
    }
  }
};

const writeToClipboard = async (
  json: string | Promise<Blob>,
  readFile: (fileId: FileId) => Promise<BinaryFileData>,
  elements: readonly NonDeletedExcalidrawElement[],
  files: BinaryFiles | null,
  isSuperseded: () => boolean,
  /** HTML, see `createCopyLabel` */
  label: string | Promise<string> | null,
  clipboardEvent?: ClipboardEvent,
) => {
  /** A part of a clipboard item. A newer copy makes the browser drop the item. */
  const getItemBlob = (data: Promise<Blob>) => {
    const blob = data.then((value) => {
      if (isSuperseded()) {
        throw new Error("Superseded by a newer copy");
      }
      return value;
    });
    // the browser may not listen to it any more
    blob.catch(() => {});
    return blob;
  };
  const readJSONBlob = (type: string) =>
    getItemBlob(
      Promise.resolve(json).then((data) => new Blob([data], { type })),
    );

  const fileId =
    elements.length === 1 && isInitializedImageElement(elements[0])
      ? elements[0].fileId
      : null;
  const imageFile = fileId && files?.[fileId];

  if (imageFile && isSupportedImageFileType(imageFile.mimeType)) {
    // MyOC: Native image clipboard data uses PNG because browsers may reject
    // other image MIME types. Keep the original file in the Excalidraw JSON so
    // paste back into Excalidraw remains lossless.
    const clipboardImagePNG = getItemBlob(
      readFile(fileId).then(async (fileData) => {
        const file = new File(
          [getBinaryFileBlob(fileData)],
          fileData.fileName,
          { type: fileData.mimeType },
        );
        return file.type === MIME_TYPES.png
          ? file
          : await convertImageFileToPNG(file);
      }),
    );

    // Keep the async ClipboardItem path first: Chromium accepts a File on the
    // copy event's DataTransfer but does not commit it to the system clipboard.
    // DataTransfer.items.add(File) updates the in-memory ClipboardEvent but
    // Chromium does not commit that file as an image to the system clipboard.
    // ClipboardItem writes both representations to the actual clipboard.
    if (supportsClipboardBlob()) {
      try {
        await navigator.clipboard.write([
          new ClipboardItem({
            ...(supportsWebClipboardType()
              ? {
                  [WEB_EXCALIDRAW_CLIPBOARD_MIME_TYPE]: readJSONBlob(
                    MIME_TYPES.excalidrawClipboard,
                  ),
                }
              : {
                  [MIME_TYPES.html]: getItemBlob(
                    readJSONBlob(MIME_TYPES.excalidrawClipboard)
                      .then((blob) => blob.text())
                      .then(
                        (text) =>
                          new Blob([createCopiedImageHTML(text)], {
                            type: MIME_TYPES.html,
                          }),
                      ),
                  ),
                }),
            [MIME_TYPES.png]: clipboardImagePNG,
          }),
        ]);
        return;
      } catch (error: any) {
        if (isSuperseded()) {
          return;
        }
        console.error("Error copying image with ClipboardItem", error);
      }
    }

    // Retain the event-based representation as a fallback for browsers which
    // do not support (or reject) async clipboard writes.
    if (clipboardEvent?.clipboardData?.items) {
      try {
        const clipboardImageFile = new File(
          [await clipboardImagePNG],
          `${imageFile.fileName.replace(/\.[^/.]+$/, "") || "image"}.png`,
          { type: MIME_TYPES.png },
        );
        clipboardEvent.clipboardData.items.add(clipboardImageFile);
        await writeTextToSystemClipboard(
          {
            [MIME_TYPES.excalidrawClipboard]:
              typeof json === "string" ? json : await (await json).text(),
          },
          clipboardEvent,
        );
        return;
      } catch (error: any) {
        console.error("Error copying image to clipboard event", error);
      }
    }
  }

  if (!clipboardEvent && supportsClipboardBlob()) {
    try {
      // Safari takes a write only in the gesture itself, so start it now and
      // let it wait for the text
      await navigator.clipboard.write([
        new ClipboardItem({
          [MIME_TYPES.text]: readJSONBlob(MIME_TYPES.text),
          ...(label && {
            [MIME_TYPES.html]: getItemBlob(
              Promise.resolve(label).then(
                (html) => new Blob([html], { type: MIME_TYPES.html }),
              ),
            ),
          }),
        }),
      ]);
      return;
    } catch (error: any) {
      if (isSuperseded()) {
        return;
      }
      console.error("Error copying text with ClipboardItem", error);
    }
  }

  // do not wait here when there is an event
  const text = typeof json === "string" ? json : await (await json).text();
  const html = label && typeof label !== "string" ? await label : label;
  if (isSuperseded()) {
    return;
  }
  await writeTextToSystemClipboard(
    {
      [MIME_TYPES.excalidrawClipboard]: text,
      [MIME_TYPES.text]: text,
      ...(html && { [MIME_TYPES.html]: html }),
    },
    clipboardEvent,
  );
};

const COPY_KEY_ATTRIBUTE = "data-myoc-copy-key";
const COPY_ELEMENTS_ATTRIBUTE = "data-myoc-copy-elements";

/**
 * See `KnownImageCopies`: HTML with the elements of a copy and no bytes. HTML,
 * because a paste event can read it apart from the text, and `ClipboardItem`
 * takes it. A browser that drops the empty element gives a paste with the bytes.
 */
const createCopyLabel = (
  key: string,
  elements: readonly NonDeletedExcalidrawElement[],
) => {
  const label = document.createElement("span");
  label.setAttribute(COPY_KEY_ATTRIBUTE, key);
  label.setAttribute(
    COPY_ELEMENTS_ATTRIBUTE,
    serializeAsClipboardJSON({ elements, files: {} }),
  );
  return label.outerHTML;
};

export const readCopyLabel = (
  html: string,
): { key: string; json: string; fileIds: FileId[] } | null => {
  if (!html.includes(COPY_KEY_ATTRIBUTE)) {
    return null;
  }
  const label = new DOMParser()
    .parseFromString(html, MIME_TYPES.html)
    .querySelector(`[${COPY_KEY_ATTRIBUTE}]`);
  const key = label?.getAttribute(COPY_KEY_ATTRIBUTE);
  const json = label?.getAttribute(COPY_ELEMENTS_ATTRIBUTE);
  if (!key || !json) {
    return null;
  }
  try {
    const contents = JSON.parse(json);
    return clipboardContainsElements(contents)
      ? {
          key,
          json,
          fileIds: getImageFileIds(contents.elements),
        }
      : null;
  } catch {
    return null;
  }
};

const COPIED_IMAGE_ATTRIBUTE = "data-myoc-copied-image";

/**
 * A copy of one image for a browser that takes no type of our own: an image that
 * other apps show, with the original bytes, and the copy in an attribute.
 */
const createCopiedImageHTML = (json: string) => {
  const contents = JSON.parse(json);
  const [file] = Object.values<{ dataURL: string }>(contents.files);
  const image = document.implementation
    .createHTMLDocument()
    .createElement("img");
  image.setAttribute("src", file.dataURL);
  file.dataURL = "";
  image.setAttribute(COPIED_IMAGE_ATTRIBUTE, JSON.stringify(contents));
  return image.outerHTML;
};

/** The JSON of `createCopiedImageHTML`, or null for other HTML. */
export const readCopiedImageHTML = (html: string): string | null => {
  if (!html.includes(COPIED_IMAGE_ATTRIBUTE)) {
    return null;
  }
  try {
    const image = new DOMParser()
      .parseFromString(html, MIME_TYPES.html)
      .querySelector(`img[${COPIED_IMAGE_ATTRIBUTE}]`)!;
    const contents = JSON.parse(image.getAttribute(COPIED_IMAGE_ATTRIBUTE)!);
    const [file] = Object.values<{ dataURL: string }>(contents.files);
    file.dataURL = image.getAttribute("src")!;
    return JSON.stringify(contents);
  } catch {
    return null;
  }
};

/** internal, specific to parsing paste events. Do not reuse. */
function parseHTMLTree(el: ChildNode) {
  let result: PastedMixedContent = [];
  for (const node of el.childNodes) {
    if (node.nodeType === 3) {
      const text = node.textContent?.trim();
      if (text) {
        result.push({ type: "text", value: text });
      }
    } else if (node instanceof HTMLImageElement) {
      const url = node.getAttribute("src");
      if (url && url.startsWith("http")) {
        result.push({ type: "imageUrl", value: url });
      }
    } else {
      result = result.concat(parseHTMLTree(node));
    }
  }
  return result;
}

const maybeParseHTMLDataItem = (
  dataItem: ParsedDataTransferItemType<typeof MIME_TYPES["html"]>,
): { type: "mixedContent"; value: PastedMixedContent } | null => {
  const html = dataItem.value;

  try {
    const doc = new DOMParser().parseFromString(html, MIME_TYPES.html);

    const content = parseHTMLTree(doc.body);

    if (content.length) {
      return { type: "mixedContent", value: content };
    }
  } catch (error: any) {
    console.error(`error in parseHTMLFromPaste: ${error.message}`);
  }

  return null;
};

/**
 * Reads OS clipboard programmatically. May not work on all browsers.
 * Will prompt user for permission if not granted.
 */
export const readSystemClipboard = async (
  /** true when the HTML is enough, so that nothing else is read */
  isEnough?: (html: string) => Promise<boolean>,
) => {
  const types: { [key in AllowedPasteMimeTypes]?: string | File } = {};

  let clipboardItems: ClipboardItems;

  try {
    clipboardItems = await navigator.clipboard?.read();
  } catch (error: any) {
    try {
      if (navigator.clipboard?.readText) {
        console.warn(
          `navigator.clipboard.readText() failed (${error.message}). Failling back to navigator.clipboard.read()`,
        );
        const readText = await navigator.clipboard?.readText();
        if (readText) {
          return { [MIME_TYPES.text]: readText };
        }
      }
    } catch (error: any) {
      // @ts-ignore
      if (navigator.clipboard?.read) {
        console.warn(
          `navigator.clipboard.readText() failed (${error.message}). Failling back to navigator.clipboard.read()`,
        );
      } else {
        if (error.name === "DataError") {
          console.warn(
            `navigator.clipboard.read() error, clipboard is probably empty: ${error.message}`,
          );
          return types;
        }

        throw error;
      }
    }
    throw error;
  }

  for (const item of clipboardItems) {
    if (isEnough && item.types.includes(MIME_TYPES.html)) {
      const html = await (await item.getType(MIME_TYPES.html)).text();
      if (await isEnough(html)) {
        return { [MIME_TYPES.html]: html };
      }
    }
    for (const type of item.types) {
      if (type === WEB_EXCALIDRAW_CLIPBOARD_MIME_TYPE) {
        try {
          types[MIME_TYPES.excalidrawClipboard] = await (
            await item.getType(type)
          ).text();
        } catch (error: any) {
          console.warn(
            `Cannot retrieve ${type} from clipboardItem: ${error.message}`,
          );
        }
        continue;
      }

      if (!isMemberOf(ALLOWED_PASTE_MIME_TYPES, type)) {
        continue;
      }
      try {
        if (
          type === MIME_TYPES.text ||
          type === MIME_TYPES.html ||
          type === MIME_TYPES.excalidrawClipboard
        ) {
          types[type] = await (await item.getType(type)).text();
        } else if (isSupportedImageFileType(type)) {
          const imageBlob = await item.getType(type);
          const file = createFile(imageBlob, type, undefined);
          types[type] = file;
        } else {
          throw new ExcalidrawError(`Unsupported clipboard type: ${type}`);
        }
      } catch (error: any) {
        console.warn(
          error instanceof ExcalidrawError
            ? error.message
            : `Cannot retrieve ${type} from clipboardItem: ${error.message}`,
        );
      }
    }
  }

  if (Object.keys(types).length === 0) {
    console.warn("No clipboard data found from clipboard.read().");
    return types;
  }

  return types;
};

/**
 * Parses "paste" ClipboardEvent.
 */
const parseClipboardEventTextData = async (
  dataList: ParsedDataTranferList,
  isPlainPaste = false,
): Promise<ParsedClipboardEventTextData> => {
  try {
    const htmlItem = dataList.findByType(MIME_TYPES.html);

    const mixedContent =
      !isPlainPaste && htmlItem && maybeParseHTMLDataItem(htmlItem);

    if (mixedContent) {
      if (mixedContent.value.every((item) => item.type === "text")) {
        return {
          type: "text",
          value:
            dataList.getData(MIME_TYPES.text) ??
            mixedContent.value
              .map((item) => item.value)
              .join("\n")
              .trim(),
        };
      }

      return mixedContent;
    }

    return {
      type: "text",
      value: (dataList.getData(MIME_TYPES.text) || "").trim(),
    };
  } catch {
    return { type: "text", value: "" };
  }
};

type AllowedParsedDataTransferItem =
  | {
      type: ValueOf<typeof IMAGE_MIME_TYPES>;
      kind: "file";
      file: File;
    }
  | { type: ValueOf<typeof STRING_MIME_TYPES>; kind: "string"; value: string };

type ParsedDataTransferItem =
  | {
      type: string;
      kind: "file";
      file: File;
    }
  | { type: string; kind: "string"; value: string };

type ParsedDataTransferItemType<
  T extends AllowedParsedDataTransferItem["type"],
> = AllowedParsedDataTransferItem & { type: T };

export type ParsedDataTransferFile = Extract<
  AllowedParsedDataTransferItem,
  { kind: "file" }
>;

export type ParsedDataTranferList = ParsedDataTransferItem[] & {
  /**
   * Only allows filtering by known `string` data types, since `file`
   * types can have multiple items of the same type (e.g. multiple image files)
   * unlike `string` data transfer items.
   */
  findByType: typeof findDataTransferItemType;
  /**
   * Only allows filtering by known `string` data types, since `file`
   * types can have multiple items of the same type (e.g. multiple image files)
   * unlike `string` data transfer items.
   */
  getData: typeof getDataTransferItemData;
  getFiles: typeof getDataTransferFiles;
};

export type DragDataSnapshot = {
  items: { kind: string; type: string }[];
  files: {
    name: string;
    type: string;
    size: number;
    lastModified?: number;
  }[];
  types: string[];
  data: Record<string, string>;
};

export type RawDragData = DragDataSnapshot & {
  parsedItems: {
    kind: string;
    type: string;
    value?: string;
    file?: {
      name: string;
      type: string;
      size: number;
      lastModified?: number;
    };
  }[];
};

export type DragImageMetadata = Record<string, unknown> & {
  src?: string;
  alt?: string;
  rawDragData?: RawDragData;
};

const findDataTransferItemType = function <
  T extends ValueOf<typeof STRING_MIME_TYPES>,
>(this: ParsedDataTranferList, type: T): ParsedDataTransferItemType<T> | null {
  return (
    this.find(
      (item): item is ParsedDataTransferItemType<T> => item.type === type,
    ) || null
  );
};
const getDataTransferItemData = function <
  T extends ValueOf<typeof STRING_MIME_TYPES>,
>(
  this: ParsedDataTranferList,
  type: T,
):
  | ParsedDataTransferItemType<ValueOf<typeof STRING_MIME_TYPES>>["value"]
  | null {
  const item = this.find(
    (
      item,
    ): item is ParsedDataTransferItemType<ValueOf<typeof STRING_MIME_TYPES>> =>
      item.type === type,
  );

  return item?.value ?? null;
};

const getDataTransferFiles = function (
  this: ParsedDataTranferList,
): ParsedDataTransferFile[] {
  return this.filter(
    (item): item is ParsedDataTransferFile => item.kind === "file",
  );
};

export const captureDragEventData = (
  event: ClipboardEvent | DragEvent | React.DragEvent<HTMLDivElement>,
): DragDataSnapshot => {
  const dataTransfer = isClipboardEvent(event)
    ? event.clipboardData
    : event.dataTransfer;

  const types = Array.from(dataTransfer?.types ?? []);
  const dataTypes = Array.from(
    new Set([
      ...types.filter((type) => type !== "Files"),
      MIME_TYPES.text,
      MIME_TYPES.html,
      "text/uri-list",
      "public.url",
      "public.plain-text",
      "text/x-moz-url",
    ]),
  );
  const data: Record<string, string> = {};

  for (const type of dataTypes) {
    try {
      const value = dataTransfer?.getData(type);
      if (value) {
        data[type] = value;
      }
    } catch {
      // Some browsers throw for file-only or unsupported transfer types.
    }
  }

  return {
    items: Array.from(dataTransfer?.items ?? []).map((item) => ({
      kind: item.kind,
      type: item.type,
    })),
    files: Array.from(dataTransfer?.files ?? []).map((file) => ({
      name: file.name,
      type: file.type,
      size: file.size,
      lastModified: file.lastModified,
    })),
    types,
    data,
  };
};

const getParsedRawDragItems = (dataTransferList: ParsedDataTranferList) =>
  dataTransferList.map((item) => {
    if (item.kind === "string") {
      return {
        kind: item.kind,
        type: item.type,
        value: item.value,
      };
    }

    return {
      kind: item.kind,
      type: item.type,
      file: {
        name: item.file.name,
        type: item.file.type,
        size: item.file.size,
        lastModified: item.file.lastModified,
      },
    };
  });

export const parseDragImageMetadata = (
  dataTransferList: ParsedDataTranferList,
  imageCount: number,
  dragDataSnapshot?: DragDataSnapshot,
): DragImageMetadata[] => {
  const htmlImageSources: string[] = [];
  const textImageSources: string[] = [];
  const imageAlts: string[] = [];

  const pushUnique = (values: string[], value: string | null) => {
    const trimmedValue = value?.trim();

    if (trimmedValue && !values.includes(trimmedValue)) {
      values.push(trimmedValue);
    }
  };

  const pushUriList = (values: string[], value: string) => {
    value
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"))
      .forEach((line) => pushUnique(values, line));
  };

  dataTransferList.forEach((item) => {
    if (item.kind !== "string") {
      return;
    }

    if (item.type === MIME_TYPES.html) {
      try {
        const doc = new DOMParser().parseFromString(
          item.value,
          MIME_TYPES.html,
        );

        for (const img of Array.from(doc.body.querySelectorAll("img"))) {
          pushUnique(htmlImageSources, img.getAttribute("src"));
          pushUnique(imageAlts, img.getAttribute("alt"));
        }
      } catch {
        // ignore malformed HTML payloads
      }
    } else if (item.type === MIME_TYPES.text) {
      pushUnique(textImageSources, item.value);
    } else if (item.type === "text/uri-list") {
      pushUriList(textImageSources, item.value);
    }
  });

  const imageSources = [
    ...htmlImageSources,
    ...textImageSources.filter((src) => !htmlImageSources.includes(src)),
  ];

  const imageDetails: DragImageMetadata[] = Array.from(
    { length: imageCount },
    () => ({}),
  );
  const rawDragData: RawDragData = {
    ...(dragDataSnapshot ?? {
      items: [],
      files: [],
      types: [],
      data: {},
    }),
    parsedItems: getParsedRawDragItems(dataTransferList),
  };

  imageDetails.forEach((detail, index) => {
    const source = imageSources[index];
    const alt = imageAlts[index];

    if (source) {
      detail.src = source;
    }

    if (alt) {
      detail.alt = alt;
    }

    detail.rawDragData = rawDragData;
  });

  const additionalUrls = imageSources.slice(imageDetails.length);
  const firstImageDetails = imageDetails[0];

  if (firstImageDetails && additionalUrls.length > 0) {
    additionalUrls.forEach((url, index) => {
      firstImageDetails[`additionalUrl${index + 1}`] = url;
    });
  }

  return imageDetails;
};

/** @returns list of MIME types, synchronously */
export const parseDataTransferEventMimeTypes = (
  event: ClipboardEvent | DragEvent | React.DragEvent<HTMLDivElement>,
): Set<string> => {
  let items: DataTransferItemList | undefined = undefined;

  if (isClipboardEvent(event)) {
    items = event.clipboardData?.items;
  } else {
    items = event.dataTransfer?.items;
  }

  const types: Set<string> = new Set();

  for (const item of Array.from(items || [])) {
    if (!types.has(item.type)) {
      types.add(item.type);
    }
  }

  return types;
};

export const parseDataTransferEvent = async (
  event: ClipboardEvent | DragEvent | React.DragEvent<HTMLDivElement>,
): Promise<ParsedDataTranferList> => {
  let items: DataTransferItemList | undefined = undefined;

  if (isClipboardEvent(event)) {
    items = event.clipboardData?.items;
  } else {
    items = event.dataTransfer?.items;
  }

  const dataItems = (
    await Promise.all(
      Array.from(items || []).map(
        async (item): Promise<ParsedDataTransferItem | null> => {
          if (item.kind === "file") {
            let file = item.getAsFile();
            if (file) {
              file = await normalizeFile(file);
              return {
                type: file.type,
                kind: "file",
                file,
              };
            }
          } else if (item.kind === "string") {
            const { type } = item;
            let value: string;
            if ("clipboardData" in event && event.clipboardData) {
              value = event.clipboardData?.getData(type);
            } else {
              value = await new Promise<string>((resolve) => {
                item.getAsString((str) => resolve(str));
              });
            }
            return { type, kind: "string", value };
          }

          return null;
        },
      ),
    )
  ).filter((data): data is ParsedDataTransferItem => data != null);

  return Object.assign(dataItems, {
    findByType: findDataTransferItemType,
    getData: getDataTransferItemData,
    getFiles: getDataTransferFiles,
  });
};

/**
 * Attempts to parse clipboard event.
 */
export const parseClipboard = async (
  dataList: ParsedDataTranferList,
  isPlainPaste = false,
): Promise<ClipboardData> => {
  const excalidrawClipboardData = dataList.getData(
    MIME_TYPES.excalidrawClipboard,
  );
  const parsedEventData = excalidrawClipboardData
    ? { type: "text" as const, value: excalidrawClipboardData }
    : await parseClipboardEventTextData(dataList, isPlainPaste);

  if (parsedEventData.type === "mixedContent") {
    return {
      mixedContent: parsedEventData.value,
    };
  }

  try {
    const systemClipboardData = JSON.parse(parsedEventData.value);
    const programmaticAPI =
      systemClipboardData.type === EXPORT_DATA_TYPES.excalidrawClipboardWithAPI;
    if (clipboardContainsElements(systemClipboardData)) {
      return {
        elements: systemClipboardData.elements,
        files: systemClipboardData.files,
        text: isPlainPaste
          ? JSON.stringify(systemClipboardData.elements, null, 2)
          : undefined,
        programmaticAPI,
      };
    }
  } catch {}

  return { text: parsedEventData.value };
};

export const copyBlobToClipboardAsPng = async (blob: Blob | Promise<Blob>) => {
  supersedePendingCopy();
  try {
    // in Safari so far we need to construct the ClipboardItem synchronously
    // (i.e. in the same tick) otherwise browser will complain for lack of
    // user intent. Using a Promise ClipboardItem constructor solves this.
    // https://bugs.webkit.org/show_bug.cgi?id=222262
    //
    // Note that Firefox (and potentially others) seems to support Promise
    // ClipboardItem constructor, but throws on an unrelated MIME type error.
    // So we need to await this and fallback to awaiting the blob if applicable.
    await navigator.clipboard.write([
      new ClipboardItem({
        [MIME_TYPES.png]: blob,
      }),
    ]);
  } catch (error: any) {
    // if we're using a Promise ClipboardItem, let's try constructing
    // with resolution value instead
    if (isPromiseLike(blob)) {
      await navigator.clipboard.write([
        new ClipboardItem({
          [MIME_TYPES.png]: await blob,
        }),
      ]);
    } else {
      throw error;
    }
  }
};

export const copyTextToSystemClipboard: typeof writeTextToSystemClipboard = (
  text,
  clipboardEvent,
) => {
  supersedePendingCopy();
  return writeTextToSystemClipboard(text, clipboardEvent);
};

const writeTextToSystemClipboard = async (
  text: string | { [K in ValueOf<typeof STRING_MIME_TYPES>]?: string } | null,
  clipboardEvent?: ClipboardEvent | null,
) => {
  text = text || "";

  const entries = Object.entries(
    typeof text === "string" ? { [MIME_TYPES.text]: text } : text,
  );

  // (1) if we have clipboardEvent, try using it first as it's the most
  // versatile
  try {
    if (clipboardEvent) {
      for (const [mimeType, value] of entries) {
        clipboardEvent.clipboardData?.setData(mimeType, value);
        if (clipboardEvent.clipboardData?.getData(mimeType) !== value) {
          throw new Error("Failed to setData on clipboardEvent");
        }
      }
      return;
    }
  } catch (error: any) {
    console.error(error);
  }

  const plainTextEntry = entries.find(
    ([mimeType]) => mimeType === MIME_TYPES.text,
  );

  // (2) if we don't have access to clipboardEvent, or that fails,
  // at least try setting text/plain via navigator.clipboard.writeText
  // (navigator.clipboard.write doesn't work with non-standard mime types)
  if (probablySupportsClipboardWriteText && plainTextEntry) {
    try {
      // NOTE: doesn't work on FF on non-HTTPS domains, or when document
      // not focused
      await navigator.clipboard.writeText(plainTextEntry[1]);
      return;
    } catch (error: any) {
      console.error(error);
    }
  }

  // (3) if previous fails, use document.execCommand
  if (plainTextEntry && !copyTextViaExecCommand(plainTextEntry[1])) {
    throw new Error("Error copying to clipboard.");
  }
};

// adapted from https://github.com/zenorocha/clipboard.js/blob/ce79f170aa655c408b6aab33c9472e8e4fa52e19/src/clipboard-action.js#L48
const copyTextViaExecCommand = (text: string | null) => {
  // execCommand doesn't allow copying empty strings, so if we're
  // clearing clipboard using this API, we must copy at least an empty char
  if (!text) {
    text = " ";
  }

  const isRTL = document.documentElement.getAttribute("dir") === "rtl";

  const textarea = document.createElement("textarea");

  textarea.style.border = "0";
  textarea.style.padding = "0";
  textarea.style.margin = "0";
  textarea.style.position = "absolute";
  textarea.style[isRTL ? "right" : "left"] = "-9999px";
  const yPosition = window.pageYOffset || document.documentElement.scrollTop;
  textarea.style.top = `${yPosition}px`;
  // Prevent zooming on iOS
  textarea.style.fontSize = "12pt";

  textarea.setAttribute("readonly", "");
  textarea.value = text;

  document.body.appendChild(textarea);

  let success = false;

  try {
    textarea.select();
    textarea.setSelectionRange(0, textarea.value.length);

    success = document.execCommand("copy");
  } catch (error: any) {
    console.error(error);
  }

  textarea.remove();

  return success;
};

export const isClipboardEvent = (
  event: React.SyntheticEvent | Event,
): event is ClipboardEvent => {
  /** not using instanceof ClipboardEvent due to tests (jsdom) */
  return (
    event.type === EVENT.PASTE ||
    event.type === EVENT.COPY ||
    event.type === EVENT.CUT
  );
};
