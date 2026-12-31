import { MIME_TYPES } from "@excalidraw/common";

import type { ExcalidrawElement } from "@excalidraw/element/types";

import type { BinaryFileData } from "./types";

// MyOC: the HTML that a copy puts beside its text or its picture. A paste event
// reads HTML in every browser with no permission, and apart from the other types.
// It comes from any page, so each reader checks what it gets.

type Contents = {
  elements: ExcalidrawElement[];
  files?: Record<string, BinaryFileData>;
};

const COPY_KEY_ATTRIBUTE = "data-myoc-copy-key";
const COPY_ELEMENTS_ATTRIBUTE = "data-myoc-copy-elements";
const COPIED_IMAGE_ATTRIBUTE = "data-myoc-copied-image";

const createHTML = (tagName: string, attributes: Record<string, string>) => {
  // not in the page, which would load the image
  const element = document.implementation
    .createHTMLDocument()
    .createElement(tagName);
  for (const [name, value] of Object.entries(attributes)) {
    element.setAttribute(name, value);
  }
  return element.outerHTML;
};

const findElement = (html: string, attribute: string) =>
  html.includes(attribute)
    ? new DOMParser()
        .parseFromString(html, MIME_TYPES.html)
        .querySelector(`[${attribute}]`)
    : null;

const parseContents = (json: string | null | undefined): Contents | null => {
  try {
    const contents = JSON.parse(json ?? "null");
    return Array.isArray(contents?.elements) ? contents : null;
  } catch {
    return null;
  }
};

/**
 * See `KnownImageCopies`: the elements of a copy and no bytes. It shows nothing
 * in other apps.
 */
export const createCopyLabel = (key: string, json: string) =>
  createHTML("span", {
    [COPY_KEY_ATTRIBUTE]: key,
    [COPY_ELEMENTS_ATTRIBUTE]: json,
  });

export const readCopyLabel = (
  html: string,
): { key: string; elements: ExcalidrawElement[] } | null => {
  const label = findElement(html, COPY_KEY_ATTRIBUTE);
  const key = label?.getAttribute(COPY_KEY_ATTRIBUTE);
  const contents = parseContents(label?.getAttribute(COPY_ELEMENTS_ATTRIBUTE));
  return key && contents ? { key, elements: contents.elements } : null;
};

/**
 * A copy of one image: an image with the original bytes, which other apps can
 * show, and the rest of the copy in an attribute. A host makes the same HTML,
 * with no elements, for an image of its own list.
 */
export const createCopiedImageHTML = (json: string) => {
  const contents = JSON.parse(json);
  const [file] = Object.values<{ dataURL: string }>(contents.files);
  const { dataURL } = file;
  file.dataURL = "";
  return createHTML("img", {
    src: dataURL,
    [COPIED_IMAGE_ATTRIBUTE]: JSON.stringify(contents),
  });
};

export const readCopiedImageHTML = (
  html: string,
): { elements: ExcalidrawElement[]; file: BinaryFileData } | null => {
  const image = findElement(html, COPIED_IMAGE_ATTRIBUTE);
  const contents = parseContents(image?.getAttribute(COPIED_IMAGE_ATTRIBUTE));
  const [file] = Object.values(contents?.files ?? {});
  const dataURL = image?.getAttribute("src");
  return contents && file?.id && dataURL?.startsWith("data:")
    ? {
        elements: contents.elements,
        file: {
          ...file,
          fileName: file.fileName || file.id,
          dataURL,
        } as BinaryFileData,
      }
    : null;
};
