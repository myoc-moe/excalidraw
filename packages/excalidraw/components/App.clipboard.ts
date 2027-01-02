import {
  DEFAULT_VERTICAL_ALIGN,
  MIME_TYPES,
  getFontString,
  getLevelAngle,
  getLineHeight,
  isWritableElement,
  normalizeEOL,
  normalizeLink,
  viewportCoordsToSceneCoords,
} from "@excalidraw/common";

import {
  convertToExcalidrawElements,
  embeddableURLValidator,
  fixBindingsAfterDeletion,
  getBinaryFileBlob,
  getCommonBoundsInView,
  getEmbedLink,
  getLineHeightInPx,
  getTextAnchorRatios,
  isBoundsInView,
  isInitializedImageElement,
  isTextElement,
  makeNextSelectedElementIds,
  maybeParseEmbedSrc,
  measureText,
  newElementWith,
  newTextElement,
  normalizeText,
  turnBoxAbout,
  wrapText,
} from "@excalidraw/element";

import type { Radians } from "@excalidraw/math";

import type { ExcalidrawElementSkeleton } from "@excalidraw/element";
import type {
  ExcalidrawElement,
  ExcalidrawEmbeddableElement,
  ExcalidrawTextElement,
  FileId,
  NonDeleted,
} from "@excalidraw/element/types";

import { actionCopy, actionCut } from "../actions";
import { tryParseSpreadsheet } from "../charts";
import {
  createPasteEvent,
  getImageFileIds,
  getPendingCopy,
  supersedePendingCopy,
  parseClipboard,
  parseDataTransferEvent,
  readSystemClipboard,
} from "../clipboard";
import { readCopiedImageHTML, readCopyLabel } from "../clipboardHTML";
import {
  ImageURLToFile,
  isSupportedImageFile,
  SVGStringToFile,
} from "../data/blob";
import { Fonts } from "../fonts";
import { updateLineHeightOnFontLoad } from "../fonts/redrawTextOnFontLoad";
import { t } from "../i18n";
import { withBatchedUpdates } from "../reactUtils";
import { scrollBoundsIntoView } from "../viewport";

import type React from "react";

import type {
  ClipboardData,
  ParsedDataTranferList,
  ParsedDataTransferFile,
  PastedMixedContent,
} from "../clipboard";
import type App from "./App";
import type { AppState, ExcalidrawErrorCode, Offsets } from "../types";

let IS_PLAIN_PASTE = false;
let IS_PLAIN_PASTE_TIMER = 0;

type AppClipboardDependencies = {
  getContainer: () => HTMLDivElement | null;
};

/**
 * The clipboard: cut and copy (through their actions), and paste — the
 * pasted data parsed (`pasteFromClipboard`) and inserted as whatever it is
 * (`insertClipboardContent`): images or SVG code, elements, a Mermaid
 * definition, embeddable URLs, a spreadsheet (as a chart), mixed content,
 * or text. Pasted elements go in through `app.addElementsAfterInsertCheck`
 * (`app.addElementsFromPasteOrLibrary` once the host allows their images),
 * as a library item or a drop does.
 */
export class AppClipboard {
  /**
   * The toast offering to have the text pasted last the other way (split
   * into lines, or as one element), while it's offered.
   */
  private pasteToast: AppState["toast"] = null;

  constructor(
    private app: App,
    private dependencies: AppClipboardDependencies,
  ) {}

  // Copy/paste

  public onCut = withBatchedUpdates((event: ClipboardEvent) => {
    if (!this.app.isInteractionEnabled()) {
      return;
    }
    const isExcalidrawActive = this.dependencies
      .getContainer()
      ?.contains(this.app.ownerDocument.activeElement);
    if (!isExcalidrawActive || isWritableElement(event.target)) {
      // the user copies something else, for example text in a field. An event
      // that another editor on the page handled is not for us.
      if (!event.defaultPrevented) {
        supersedePendingCopy();
      }
      return;
    }
    if (!this.app.scene.getSelectedElements(this.app.state).length) {
      return;
    }
    this.app.actionManager.executeAction(actionCut, "keyboard", event);
    event.preventDefault();
    event.stopPropagation();
  });

  public onCopy = withBatchedUpdates((event: ClipboardEvent) => {
    if (!this.app.isInteractionEnabled()) {
      return;
    }
    const isExcalidrawActive = this.dependencies
      .getContainer()
      ?.contains(this.app.ownerDocument.activeElement);
    if (!isExcalidrawActive || isWritableElement(event.target)) {
      // the user copies something else, for example text in a field. An event
      // that another editor on the page handled is not for us.
      if (!event.defaultPrevented) {
        supersedePendingCopy();
      }
      return;
    }
    if (!this.app.scene.getSelectedElements(this.app.state).length) {
      return;
    }
    this.app.actionManager.executeAction(actionCopy, "keyboard", event);
    event.preventDefault();
    event.stopPropagation();
  });

  // TODO: Cover with tests
  private async insertClipboardContent(
    data: ClipboardData,
    dataTransferFiles: ParsedDataTransferFile[],
    isPlainPaste: boolean,
    exitViewMode = false,
    keepFiles = false,
  ) {
    const { x: sceneX, y: sceneY } = viewportCoordsToSceneCoords(
      {
        clientX: this.app.viewport.lastPosition.x,
        clientY: this.app.viewport.lastPosition.y,
      },
      this.app.state,
    );

    // ------------------- Error -------------------
    if (data.errorMessage) {
      this.app.reportError({ code: "pasteFailed", message: data.errorMessage });
      return;
    }

    // ------------------- Mixed content with no files -------------------
    if (dataTransferFiles.length === 0 && !isPlainPaste && data.mixedContent) {
      await this.addElementsFromMixedContentPaste(data.mixedContent, {
        isPlainPaste,
        sceneX,
        sceneY,
        exitViewMode,
      });
      return;
    }

    // ------------------- Spreadsheet -------------------

    if (!isPlainPaste && data.text) {
      const result = tryParseSpreadsheet(data.text);
      if (result.ok) {
        // MyOC: the chart goes in after the dialog, in edit mode
        this.app.leaveViewModeForInsert(exitViewMode);
        this.app.setState({
          openDialog: {
            name: "charts",
            data: result.data,
            rawText: data.text,
          },
        });
        return;
      }
    }

    // ------------------- Elements -------------------
    // MyOC: single-image copy intentionally writes both a native image and
    // Excalidraw JSON. Prefer the editable Excalidraw representation so image
    // properties such as rotation and crop survive paste back into Excalidraw.
    if (data.elements) {
      const elements = (
        data.programmaticAPI
          ? convertToExcalidrawElements(
              data.elements as ExcalidrawElementSkeleton[],
              { renderEnvironment: this.app.renderEnvironment },
            )
          : data.elements
      ) as readonly ExcalidrawElement[];
      // TODO: remove formatting from elements if isPlainPaste
      // MyOC: the host is asked first when the elements hold images
      return this.app.addElementsAfterInsertCheck(
        "pasteElements",
        {
          elements,
          files: data.files || null,
          position:
            this.app.editorInterface.formFactor === "desktop"
              ? "cursor"
              : "center",
          retainSeed: isPlainPaste,
          preserveFrameChildrenOrder: true,
        },
        exitViewMode,
      );
    }

    // ------------------- Images or SVG code -------------------
    const imageFiles = dataTransferFiles.map((data) => data.file);

    if (imageFiles.length === 0 && data.text && !isPlainPaste) {
      const trimmedText = data.text.trim();
      if (trimmedText.startsWith("<svg") && trimmedText.endsWith("</svg>")) {
        // ignore SVG validation/normalization which will be done during image
        // initialization
        imageFiles.push(SVGStringToFile(trimmedText));
      }
    }

    if (imageFiles.length > 0) {
      if (this.app.isToolSupported("image")) {
        await this.app.insertImages(imageFiles, sceneX, sceneY, undefined, {
          source: "paste",
          exitViewMode,
          keepFiles,
        });
      } else {
        this.app.reportError({
          code: "imageToolDisabled",
          message: t("errors.imageToolNotSupported"),
        });
      }
      return;
    }

    // ------------------- Only textual stuff remaining -------------------
    if (!data.text) {
      return;
    }

    // ------------------- Pure embeddable URLs -------------------
    const nonEmptyLines = normalizeEOL(data.text)
      .split(/\n+/)
      .map((s) => s.trim())
      .filter(Boolean)
      // some embed codes (e.g. Instagram) put the provider's loader <script>
      // on a separate line, which isn't an embed by itself
      .filter(
        (s) =>
          !/^<script\b[^>]*>\s*<\/script\b[^>]*>\s*$/i.test(s) ||
          maybeParseEmbedSrc(s) !== s,
      );
    const embbeddableUrls = nonEmptyLines
      .map((str) => maybeParseEmbedSrc(str))
      .filter(
        (string) =>
          embeddableURLValidator(string, this.app.props.validateEmbeddable) &&
          (/^(http|https):\/\/[^\s/$.?#].[^\s]*$/.test(string) ||
            getEmbedLink(string)?.type === "video"),
      );

    if (
      !isPlainPaste &&
      embbeddableUrls.length > 0 &&
      embbeddableUrls.length === nonEmptyLines.length
    ) {
      const embeddables: NonDeleted<ExcalidrawEmbeddableElement>[] = [];
      for (const url of embbeddableUrls) {
        const prevEmbeddable: ExcalidrawEmbeddableElement | undefined =
          embeddables[embeddables.length - 1];
        const embeddable = this.app.insertEmbeddableElement({
          sceneX: prevEmbeddable
            ? prevEmbeddable.x + prevEmbeddable.width + 20
            : sceneX,
          sceneY,
          link: normalizeLink(url),
        });
        if (embeddable) {
          embeddables.push(embeddable);
        }
      }
      if (embeddables.length) {
        this.app.store.scheduleCapture();
        this.app.setState({
          selectedElementIds: Object.fromEntries(
            embeddables.map((embeddable) => [embeddable.id, true]),
          ),
        });
      }
      return;
    }

    // ------------------- Text -------------------
    void this.addTextFromPaste(data.text, isPlainPaste);
  }

  /**
   * Ctrl/Cmd+V: whether the paste event that follows is a plain one (with
   * Shift)
   */
  public onPasteShortcut = (event: React.KeyboardEvent | KeyboardEvent) => {
    IS_PLAIN_PASTE = event.shiftKey;
    clearTimeout(IS_PLAIN_PASTE_TIMER);
    // reset (100ms to be safe that we it runs after the ensuing
    // paste event). Though, technically unnecessary to reset since we
    // (re)set the flag before each paste event.
    IS_PLAIN_PASTE_TIMER = this.app.ownerWindow.setTimeout(() => {
      IS_PLAIN_PASTE = false;
    }, 100);
  };

  public clearPlainPaste = () => {
    clearTimeout(IS_PLAIN_PASTE_TIMER);
    IS_PLAIN_PASTE_TIMER = 0;
    IS_PLAIN_PASTE = false;
  };

  private containsImagePaste(
    data: ClipboardData,
    dataTransferFiles: ParsedDataTransferFile[],
    isPlainPaste: boolean,
  ) {
    if (dataTransferFiles.some((data) => isSupportedImageFile(data.file))) {
      return true;
    }

    if (
      !isPlainPaste &&
      data.mixedContent?.some((node) => node.type === "imageUrl")
    ) {
      return true;
    }

    if (isPlainPaste || !data.text) {
      return false;
    }

    const trimmedText = data.text.trim();
    return trimmedText.startsWith("<svg") && trimmedText.endsWith("</svg>");
  }

  /**
   * The label of a copy (see `KnownImageCopies`) when it is from this host, and
   * its images that are gone since.
   */
  private readKnownCopy = (html: string) => {
    const { knownImageCopies } = this.app.props;
    const label = knownImageCopies && readCopyLabel(html);
    if (!label) {
      return null;
    }
    const fileIds = getImageFileIds(label.elements);
    const missing = knownImageCopies.findMissing(label.key, fileIds);
    return missing
      ? { elements: label.elements, missing: missing.catch(() => fileIds) }
      : null;
  };

  /** Whether a paste needs only this HTML of the clipboard. */
  public isKnownCopy = async (html: string) =>
    (await this.readKnownCopy(html)?.missing)?.length === 0;

  /**
   * Reads what is pasted. Call it in the paste event: some browsers clear its
   * data after it.
   */
  private readPastedData = async (
    event: ClipboardEvent,
    isPlainPaste: boolean,
  ): Promise<{
    data: ClipboardData;
    files: ParsedDataTransferFile[];
    /** the host adds the files of these images after the paste */
    knownFileIds?: FileId[];
    /** `files` go in with their bytes and names unchanged */
    keepFiles?: boolean;
    /** the one image of a copy that goes in as its element */
    copiedFile?: File;
  }> => {
    const parse = async (list: ParsedDataTranferList) => ({
      data: await parseClipboard(list, isPlainPaste),
      files: list.getFiles(),
    });

    const pendingCopy = getPendingCopy();
    const html =
      (!isPlainPaste &&
        !pendingCopy &&
        event?.clipboardData?.getData(MIME_TYPES.html)) ||
      "";

    const copiedImage = readCopiedImageHTML(html);
    let copiedFile: File | null = null;
    try {
      const blob = copiedImage && getBinaryFileBlob(copiedImage.file);
      copiedFile =
        blob &&
        new File([blob], copiedImage!.file.fileName, { type: blob.type });
    } catch (error: any) {
      // cut-off bytes: paste the rest of the clipboard
      console.warn(error);
    }
    if (copiedImage && copiedFile) {
      const { elements, file } = copiedImage;
      return elements.length
        ? {
            data: { elements, files: { [file.id]: file } },
            files: [],
            copiedFile,
          }
        : {
            data: {},
            files: [
              {
                type: file.mimeType as ParsedDataTransferFile["type"],
                kind: "file",
                file: copiedFile,
              },
            ],
            keepFiles: true,
          };
    }

    const knownCopy = this.readKnownCopy(html);
    if (knownCopy) {
      const missing = new Set<string>(await knownCopy.missing);
      if (missing.size) {
        // the data of the event is gone by now
        try {
          const types = await readSystemClipboard();
          const pasted = await parse(
            await parseDataTransferEvent(createPasteEvent({ types })),
          );
          if (!pasted.data.elements) {
            throw new Error("The clipboard gave no elements");
          }
          return pasted;
        } catch (error: any) {
          this.app.reportError({
            code: "pasteReadFailed",
            message: t("errors.asyncPasteFailedOnRead"),
            error,
          });
        }
      }
      const elements = knownCopy.elements.filter(
        (element) =>
          !isInitializedImageElement(element) || !missing.has(element.fileId),
      );
      return {
        data: { elements },
        files: [],
        knownFileIds: getImageFileIds(elements),
      };
    }

    const eventData = parseDataTransferEvent(event);
    const pendingJSON = await pendingCopy?.catch(() => null);
    return parse(
      pendingJSON
        ? await parseDataTransferEvent(
            createPasteEvent({
              types: { [MIME_TYPES.excalidrawClipboard]: pendingJSON },
            }),
          )
        : await eventData,
    );
  };

  public pasteFromClipboard = withBatchedUpdates(
    async (event: ClipboardEvent) => {
      if (!this.app.isInteractionEnabled()) {
        return;
      }

      const isPlainPaste = !!IS_PLAIN_PASTE;

      // #686
      const target = this.app.ownerDocument.activeElement;
      const isExcalidrawActive = this.dependencies
        .getContainer()
        ?.contains(target);
      if (event && !isExcalidrawActive) {
        return;
      }

      const elementUnderCursor = this.app.ownerDocument.elementFromPoint(
        this.app.viewport.lastPosition.x,
        this.app.viewport.lastPosition.y,
      );
      if (
        event &&
        (!(
          elementUnderCursor instanceof this.app.ownerWindow.HTMLCanvasElement
        ) ||
          isWritableElement(target))
      ) {
        return;
      }

      // must be called in the same frame (thus before any awaits) as the paste
      // event else some browsers (FF...) will clear the clipboardData
      // (something something security)
      const {
        data,
        files: filesList,
        knownFileIds,
        keepFiles,
        copiedFile,
      } = await this.readPastedData(event, isPlainPaste);

      // MyOC: in view mode only an image paste goes through. It leaves view
      // mode only when the insert is allowed (`exitViewMode`), unless the
      // host rejects it here
      const exitViewMode = this.app.state.viewModeEnabled;
      if (exitViewMode) {
        if (
          !copiedFile &&
          !this.containsImagePaste(data, filesList, isPlainPaste)
        ) {
          return;
        }

        if (
          !this.app.shouldInsertImageInViewMode({
            source: "paste",
            files: copiedFile
              ? [copiedFile]
              : filesList.map((file) => file.file),
            data,
            event,
          })
        ) {
          event?.preventDefault();
          return;
        }
      }

      // the offer for the text pasted before is for the last paste only
      if (this.pasteToast && this.app.state.toast === this.pasteToast) {
        this.app.setToast(null);
      }
      this.pasteToast = null;

      if (this.app.props.onPaste) {
        try {
          if ((await this.app.props.onPaste(data, event)) === false) {
            return;
          }
        } catch (error: any) {
          console.error(error);
        }
      }

      const inserted = await this.insertClipboardContent(
        data,
        filesList,
        isPlainPaste,
        exitViewMode,
        keepFiles,
      );
      if (knownFileIds && inserted !== false) {
        this.app.props.knownImageCopies?.onPasted(knownFileIds);
      }

      this.app.setActiveTool(
        { type: this.app.state.preferredSelectionTool.type },
        { keepSelection: true },
      );
      event?.preventDefault();
    },
  );

  // TODO rewrite this to paste both text & images at the same time if
  // pasted data contains both
  private async addElementsFromMixedContentPaste(
    mixedContent: PastedMixedContent,
    {
      isPlainPaste,
      sceneX,
      sceneY,
      exitViewMode,
    }: {
      isPlainPaste: boolean;
      sceneX: number;
      sceneY: number;
      exitViewMode: boolean;
    },
  ) {
    if (
      !isPlainPaste &&
      mixedContent.some((node) => node.type === "imageUrl") &&
      this.app.isToolSupported("image")
    ) {
      const imageURLs = mixedContent
        .filter((node) => node.type === "imageUrl")
        .map((node) => node.value);
      const responses = await Promise.all(
        imageURLs.map(async (url) => {
          try {
            return { file: await ImageURLToFile(url) };
          } catch (error: any) {
            let errorMessage = error.message;
            let code: ExcalidrawErrorCode = "imageFetchFailed";
            if (error.cause === "FETCH_ERROR") {
              errorMessage = t("errors.failedToFetchImage");
            } else if (error.cause === "UNSUPPORTED") {
              errorMessage = t("errors.unsupportedFileType");
              code = "unsupportedFileType";
            }
            return { errorMessage, code, error };
          }
        }),
      );

      const imageFiles = responses
        .filter((response): response is { file: File } => !!response.file)
        .map((response) => response.file);
      await this.app.insertImages(imageFiles, sceneX, sceneY, undefined, {
        source: "paste",
        exitViewMode,
      });
      const failed = responses.find((response) => !!response.errorMessage);
      if (failed?.errorMessage && failed.code) {
        this.app.reportError({
          code: failed.code,
          message: failed.errorMessage,
          error: failed.error,
        });
      }
    } else {
      const textNodes = mixedContent.filter((node) => node.type === "text");
      if (textNodes.length) {
        this.app.leaveViewModeForInsert(exitViewMode);
        void this.addTextFromPaste(
          textNodes.map((node) => node.value).join("\n\n"),
          isPlainPaste,
        );
      }
    }
  }

  private async addTextFromPaste(text: string, isPlainPaste = false) {
    const { x, y } = viewportCoordsToSceneCoords(
      {
        clientX: this.app.viewport.lastPosition.x,
        clientY: this.app.viewport.lastPosition.y,
      },
      this.app.state,
    );

    const { currentItemFontFamily } = this.app.state;
    if (!Fonts.hasMetrics(currentItemFontFamily)) {
      await this.app.fonts.waitForMetrics(currentItemFontFamily, text);
      if (this.app.unmounted) {
        return;
      }
    }

    const angle = getLevelAngle(this.app.state);
    const textElementProps = {
      x,
      y,
      angle,
      strokeColor: this.app.state.currentItemStrokeColor,
      backgroundColor: this.app.state.currentItemBackgroundColor,
      fillStyle: this.app.state.currentItemFillStyle,
      strokeWidth: this.app.getCurrentItemStrokeWidth("text"),
      strokeStyle: this.app.state.currentItemStrokeStyle,
      roundness: null,
      roughness: this.app.state.currentItemRoughness,
      opacity: this.app.state.currentItemOpacity,
      text,
      fontSize: this.app.state.currentItemFontSize,
      fontFamily: this.app.state.currentItemFontFamily,
      textAlign: this.app.state.currentItemTextAlign,
      verticalAlign: DEFAULT_VERTICAL_ALIGN,
      locked: false,
    };
    const fontString = getFontString({
      fontSize: textElementProps.fontSize,
      fontFamily: textElementProps.fontFamily,
    });
    const lineHeight = getLineHeight(textElementProps.fontFamily);

    const originalText = normalizeText(text).trim();
    // a phone shows no toast, to have a text the other way from
    const isPhone = this.app.editorInterface.formFactor === "phone";
    // as last chosen from the toast after a paste (kept by the host, with
    // the app state it stores)
    const asLines = !isPlainPaste && !isPhone && this.app.state.splitOnPaste;
    /** the text as one element, as laid out last: what its lines are of */
    let singleTextElement: ExcalidrawTextElement | null = null;
    // MyOC: the box on screen, in a turned view
    const getBounds = (elements: readonly ExcalidrawTextElement[]) =>
      getCommonBoundsInView(
        elements,
        this.app.scene.getNonDeletedElementsMap(),
        this.app.state,
      );
    // one element, centered at the pointer — or, as chosen from the toast
    // before, its lines, as splitting it lays them out (either can be had
    // the other way after, from the toast)
    const createTextElements = (maxTextWidth: number) => {
      if (!originalText.length) {
        return [];
      }
      const wraps =
        measureText(
          originalText,
          fontString,
          lineHeight,
          this.app.renderEnvironment,
        ).width > maxTextWidth;
      const wrappedText = wraps
        ? wrapText(
            originalText,
            fontString,
            maxTextWidth,
            this.app.renderEnvironment,
          )
        : originalText;
      const metrics = measureText(
        wrappedText,
        fontString,
        lineHeight,
        this.app.renderEnvironment,
      );
      const topLayerFrame = this.app.getTopLayerFrameAtSceneCoords({ x, y });
      // a text's placed at its anchor: its left edge, center or right edge,
      // as it's aligned
      const { x: anchorRatio } = getTextAnchorRatios(textElementProps);
      const textElement = newTextElement({
        ...textElementProps,
        x: x + metrics.width * (anchorRatio - 0.5),
        y: y - metrics.height / 2,
        text: wrappedText,
        originalText,
        lineHeight,
        autoResize: !wraps,
        frameId: topLayerFrame ? topLayerFrame.id : null,
        renderEnvironment: this.app.renderEnvironment,
      });
      singleTextElement = textElement;
      const lines = asLines && this.layoutTextLines(textElement, angle);
      if (!lines) {
        return [textElement];
      }
      // the lines are centered at the pointer as what they take themselves:
      // less than the text does, with blank lines between them
      const bounds = getBounds(lines);
      const center = isBoundsInView(bounds)
        ? bounds.center
        : { x: (bounds[0] + bounds[2]) / 2, y: (bounds[1] + bounds[3]) / 2 };
      return (
        this.layoutTextLines(
          newElementWith(textElement, {
            x: textElement.x + x - center.x,
            y: textElement.y + y - center.y,
          }),
          angle,
        ) ?? lines
      );
    };

    // long texts wrap as a typed one does; wrapped to fit the view, all of
    // it is brought in view, too — by moving it there (as far as the view
    // would have to scroll), not the view
    const pasteWithin = (offsets: Required<Offsets>) => {
      const textElements = createTextElements(
        this.app.text.getMaxTextWidth(offsets, angle),
      );
      const scroll =
        textElements.length && textElements.some((el) => !el.autoResize)
          ? scrollBoundsIntoView({
              bounds: getBounds(textElements),
              appState: this.app.state,
              offsets,
            })
          : null;
      if (!scroll) {
        return textElements;
      }
      const dx = scroll.scrollX - this.app.state.scrollX;
      const dy = scroll.scrollY - this.app.state.scrollY;
      return textElements.map((element) => {
        const nextX = element.x + dx;
        const nextY = element.y + dy;
        // at the point it's pasted at: its center
        const topLayerFrame = this.app.getTopLayerFrameAtSceneCoords({
          x: nextX + element.width / 2,
          y: nextY + element.height / 2,
        });
        return newElementWith(element, {
          x: nextX,
          y: nextY,
          frameId: topLayerFrame ? topLayerFrame.id : null,
        });
      });
    };
    const offsets = this.app.text.getTextViewportOffsets();
    const textElements = pasteWithin(offsets);
    if (textElements.length === 0) {
      return;
    }
    const getSelectedElementIds = () =>
      makeNextSelectedElementIds(
        Object.fromEntries(textElements.map((el) => [el.id, true])),
        this.app.state,
      );

    this.app.insertNewElements(textElements);
    this.app.store.scheduleCapture();
    this.app.setState({ selectedElementIds: getSelectedElementIds() });
    updateLineHeightOnFontLoad(this.app, textElements);

    if (isPlainPaste || isPhone) {
      return;
    }
    const single: ExcalidrawTextElement | null = singleTextElement;
    if (textElements.length > 1 && single) {
      const lineIds = textElements.map((element) => element.id);
      this.showPasteToast(
        t("toast.pastedAsTextElements"),
        t("toast.pasteAsSingleText"),
        () => {
          this.app.setState({ splitOnPaste: false });
          this.replaceTextLines(lineIds, single);
        },
      );
    } else if (getTextLines(textElements[0]).length > 1) {
      const [{ id }] = textElements;
      this.showPasteToast(
        t("toast.pastedAsSingleText"),
        t("toast.splitIntoTextElements"),
        () => {
          this.app.setState({ splitOnPaste: true });
          this.splitTextIntoLines(id, angle);
        },
      );
    }
  }

  /** the toast offering to have the text just pasted the other way */
  private showPasteToast(message: string, label: string, onClick: () => void) {
    this.pasteToast = {
      message,
      action: {
        label,
        onClick: () => {
          onClick();
          // the button's gone with the toast, and the focus with it
          this.app.focusContainer();
        },
      },
      duration: 8000,
    };
    this.app.setToast(this.pasteToast);
  }

  /** splits a text into an element per line, in its place (one step to undo) */
  private splitTextIntoLines(
    elementId: ExcalidrawTextElement["id"],
    /** the angle it was pasted with */
    angle: Radians,
  ) {
    const element = this.app.scene.getElement(elementId);
    if (
      !element ||
      element.isDeleted ||
      !isTextElement(element) ||
      element.containerId
    ) {
      return;
    }
    const lines = this.layoutTextLines(element, angle);
    if (lines) {
      this.replaceTextElements([element], lines);
    }
  }

  /**
   * A text's lines (blank ones dropped) as elements of their own, laid out
   * as in it: each line where it was across, indented and wrapped as it
   * was, and stacked top to bottom from its top, half a line height apart.
   * None for a text of one line.
   *
   * MyOC: with an angle (level text in a turned view), the lines are laid out
   * as if they had none, then turned about the center of the text.
   */
  private layoutTextLines(element: ExcalidrawTextElement, angle: Radians) {
    const lines = getTextLines(element);
    if (lines.length < 2) {
      return null;
    }

    const fontString = getFontString(element);
    const { lineHeight } = element;
    const lineGap = getLineHeightInPx(element.fontSize, lineHeight) / 2;
    // a text's placed at its anchor: its left edge, center or right edge,
    // as it's aligned (and its top, middle or bottom)
    const anchorRatios = getTextAnchorRatios(element);
    const anchorX = element.x + element.width * anchorRatios.x;
    let currentY = element.y;
    const center = {
      x: element.x + element.width / 2,
      y: element.y + element.height / 2,
    };
    return lines.map(({ originalText, text }) => {
      const { width, height } = measureText(
        text,
        fontString,
        lineHeight,
        this.app.renderEnvironment,
      );
      // moved down by the gaps, a line may've left the frame: each is in
      // the one at its center, as a pasted text is
      const topLayerFrame = this.app.getTopLayerFrameAtSceneCoords(
        turnBoxAbout(
          {
            x: anchorX + width * (0.5 - anchorRatios.x),
            y: currentY + height / 2,
            width: 0,
            height: 0,
          },
          center,
          angle,
        ),
      );
      const textElement = newTextElement({
        x: anchorX,
        y: currentY + height * anchorRatios.y,
        angle,
        text,
        originalText,
        autoResize: !text.includes("\n"),
        fontSize: element.fontSize,
        fontFamily: element.fontFamily,
        textAlign: element.textAlign,
        verticalAlign: element.verticalAlign,
        lineHeight,
        strokeColor: element.strokeColor,
        backgroundColor: element.backgroundColor,
        fillStyle: element.fillStyle,
        strokeWidth: element.strokeWidth,
        strokeStyle: element.strokeStyle,
        roughness: element.roughness,
        roundness: element.roundness,
        opacity: element.opacity,
        groupIds: element.groupIds,
        frameId: topLayerFrame ? topLayerFrame.id : null,
        locked: element.locked,
        renderEnvironment: this.app.renderEnvironment,
      });
      currentY += height + lineGap;
      return newElementWith(
        textElement,
        turnBoxAbout(textElement, center, angle),
      );
    });
  }

  /**
   * Replaces the lines a text was pasted split into with the text as one
   * element — the very one it'd have been pasted as — where they are now:
   * at the first one's top, as aligned. One step to undo.
   */
  private replaceTextLines(
    lineIds: readonly ExcalidrawTextElement["id"][],
    /** the text as one element, as laid out when pasted */
    single: ExcalidrawTextElement,
  ) {
    const lines: ExcalidrawTextElement[] = [];
    for (const id of lineIds) {
      const line = this.app.scene.getElement(id);
      if (!line || line.isDeleted || !isTextElement(line) || line.containerId) {
        return;
      }
      lines.push(line);
    }

    const [first] = lines;
    const { x: anchorRatio } = getTextAnchorRatios(first);
    // MyOC: laid out from the first line as if they had no angle, then turned
    // about the center of that line
    const { x, y } = turnBoxAbout(
      {
        x: first.x + (first.width - single.width) * anchorRatio,
        y: first.y,
        width: single.width,
        height: single.height,
      },
      { x: first.x + first.width / 2, y: first.y + first.height / 2 },
      single.angle,
    );
    const topLayerFrame = this.app.getTopLayerFrameAtSceneCoords({
      x: x + single.width / 2,
      y: y + single.height / 2,
    });
    this.replaceTextElements(lines, [
      newElementWith(single, {
        x,
        y,
        frameId: topLayerFrame ? topLayerFrame.id : null,
      }),
    ]);
  }

  /**
   * Replaces texts with others, selected: in the first one's place in the
   * layer order (but for those in another frame, which join its children),
   * arrows bound to the replaced ones let go of. One step to undo.
   */
  private replaceTextElements(
    previous: readonly ExcalidrawTextElement[],
    next: readonly ExcalidrawTextElement[],
  ) {
    const [first] = previous;
    fixBindingsAfterDeletion(this.app.scene.getNonDeletedElements(), previous);
    for (const element of previous) {
      this.app.scene.mutateElement(element, { isDeleted: true });
    }
    const [inPlace, inOtherFrame] = next.reduce(
      (acc: [ExcalidrawTextElement[], ExcalidrawTextElement[]], element) => {
        acc[
          element.frameId === null || element.frameId === first.frameId ? 0 : 1
        ].push(element);
        return acc;
      },
      [[], []],
    );
    this.app.scene.insertElementsAtIndex(
      inPlace,
      this.app.scene.getElementIndex(first.id),
    );
    this.app.insertNewElements(inOtherFrame);
    this.app.store.scheduleCapture();
    updateLineHeightOnFontLoad(this.app, next);
    this.app.setState({
      selectedElementIds: makeNextSelectedElementIds(
        Object.fromEntries(next.map((element) => [element.id, true])),
        this.app.state,
      ),
    });
  }
}

/**
 * A text's lines (blank ones dropped), each as it's wrapped in the text:
 * the rows it takes there are told by what's in them, as wrapping drops
 * nothing but whitespace. Wrapping a line anew may break it elsewhere (the
 * text's width is what its rows measure, not what they were wrapped to).
 */
const getTextLines = (element: ExcalidrawTextElement) => {
  // normalized, as text is for wrapping (a row may be shorter than what
  // it's of in the line)
  const getLength = (text: string) =>
    text.replace(/\s/g, "").normalize("NFC").length;
  const rows = element.text.split("\n");
  let rowIndex = 0;
  return element.originalText.split("\n").flatMap((line) => {
    const length = getLength(line);
    let text = rows[rowIndex++] ?? "";
    while (rowIndex < rows.length && getLength(text) < length) {
      text += `\n${rows[rowIndex++]}`;
    }
    return length
      ? [{ originalText: line.trimEnd(), text: text.trimEnd() }]
      : [];
  });
};
