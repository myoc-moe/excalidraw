import type {
  IMAGE_MIME_TYPES,
  UserIdleState,
  throttleRAF,
  MIME_TYPES,
  ColorTuple,
  EditorInterface,
  StrokeWidthKey,
  ViewpointFlip,
} from "@excalidraw/common";

import type { LinearElementEditor } from "@excalidraw/element";

import type {
  ListMarkerAdvance,
  MaybeTransformHandleType,
} from "@excalidraw/element";

import type {
  PointerType,
  ExcalidrawLinearElement,
  NonDeletedExcalidrawElement,
  NonDeleted,
  TextAlign,
  ExcalidrawElement,
  GroupId,
  ExcalidrawBindableElement,
  ExcalidrawArrowElement,
  Arrowhead,
  FontFamilyValues,
  FileId,
  Theme,
  StrokeRoundness,
  ExcalidrawEmbeddableElement,
  ExcalidrawFrameLikeElement,
  ExcalidrawElementType,
  ExcalidrawIframeLikeElement,
  OrderedExcalidrawElement,
  ExcalidrawNonSelectionElement,
  ArrangeAlgorithms,
  BindMode,
  ExcalidrawTextElement,
  StrokeVariability,
  ExcalidrawGifCache,
} from "@excalidraw/element/types";

import type {
  Merge,
  MaybePromise,
  ValueOf,
  MakeBrand,
} from "@excalidraw/common/utility-types";

import type {
  CaptureUpdateActionType,
  DurableIncrement,
  EphemeralIncrement,
  RenderEnvironment,
  OnDuplicateData,
} from "@excalidraw/element";
import type { GlobalPoint, Radians } from "@excalidraw/math";

import type { Action } from "./actions/types";
import type { Spreadsheet } from "./charts";
import type { ClipboardData } from "./clipboard";
import type App from "./components/App";
import type {
  ContextMenuCustomItem,
  ContextMenuItems,
} from "./components/ContextMenu";
import type { Keymap } from "./keymap";
import type { SnapLine } from "./snapping";
import type { ImportedDataState } from "./data/types";
import type { ViewRotationOptions } from "./components/App.rotate";
import type { SetViewportOptions } from "./viewport";

import type { Language } from "./i18n";
import type { isOverScrollBars } from "./scene/scrollbars";
import type React from "react";
import type { JSX } from "react";

export type { App };
export type { ViewpointFlip } from "@excalidraw/common";

export type SocketId = string & { _brand: "SocketId" };

export type Collaborator = Readonly<{
  pointer?: CollaboratorPointer;
  button?: "up" | "down";
  selectedElementIds?: AppState["selectedElementIds"];
  username?: string | null;
  userState?: UserIdleState;
  color?: {
    background: string;
    stroke: string;
  };
  // Solid color of the collaborator's cursor and name label. The host app sets
  // it so it can show the same color elsewhere. Without it the cursor has a
  // generated fill and an outline in the host's `--app-rule`, then
  // white.
  borderColor?: string;
  // How a collaborator with a `borderColor` is drawn: "filled" (default) is a
  // solid cursor and name label, "outlined" is a surface-colored one with an
  // outline in `borderColor`.
  cursorStyle?: "filled" | "outlined";
  // Stroke width of the cursor and the name label border, in px (default 1.5).
  cursorThickness?: number;
  // The other color of the cursor: the name text when filled, the fill when
  // outlined. A color, or `var(--name)` to read a CSS variable of the host.
  // Defaults to the host's `--app-paper`, then white.
  cursorSecondaryColor?: string;
  // Opacity of the cursor and the name label, 0 to 1 (default 1).
  cursorOpacity?: number;
  // The url of the collaborator's avatar, defaults to username initials
  // if not present
  avatarUrl?: string;
  // Stable user id. A user may have multiple collaborators, one per client.
  id?: string;
  socketId?: SocketId;
  isCurrentUser?: boolean;
  isInCall?: boolean;
  isSpeaking?: boolean;
  isMuted?: boolean;
}>;

export type CollaboratorPointer = {
  x: number;
  y: number;
  tool: "pointer" | "laser";
  /**
   * Whether to render cursor + username. Useful when you only want to render
   * laser trail.
   *
   * @default true
   */
  renderCursor?: boolean;
  /**
   * Explicit laser color.
   *
   * @default string collaborator's cursor color
   */
  laserColor?: string;
};

export type DataURL = string & { _brand: "DataURL" };

export type BinaryFileMetadata = {
  mimeType:
    | ValueOf<typeof IMAGE_MIME_TYPES>
    // future user or unknown file type
    | typeof MIME_TYPES.binary;
  id: FileId;
  fileName: string;
  /** compact image placeholder, also stored on the corresponding image element */
  thumbHash?: string;
  /**
   * Epoch timestamp in milliseconds
   */
  created: number;
  /**
   * Indicates when the file was last retrieved from storage to be loaded
   * onto the scene. We use this flag to determine whether to delete unused
   * files from storage.
   *
   * Epoch timestamp in milliseconds.
   */
  lastRetrieved?: number;
  /**
   * indicates the version of the file. A host can use it to determine whether
   * the file has changed. The editor does not change it.
   */
  version?: number;
};

/**
 * MyOC: the bytes of a file are in `blob` or in `dataURL`. The editor takes
 * both and keeps `blob`, so `getFiles()` and `onChange` give Blobs. JSON (the
 * clipboard, a scene file) holds `dataURL`: write it with
 * `toSerializableFile`. Only a file that came in with a `dataURL` that is
 * not valid stays as it is.
 *
 * The editor reads the Blob again later (copy, GIF playback). A host that gives
 * Blobs of stored files, which can be deleted or replaced, sets `rereadFile`.
 */
export type BinaryFileData = BlobFileData | SerializedFileData;

/** a file as the editor keeps it */
export type BlobFileData = BinaryFileMetadata & {
  blob: Blob;
  dataURL?: undefined;
};

/** a file as JSON holds it */
export type SerializedFileData = BinaryFileMetadata & {
  dataURL: DataURL;
  blob?: undefined;
};

/**
 * MyOC: gets the bytes of a file again, when its Blob cannot be read any more.
 * `null` when the bytes are gone: the image is then left out. A paste after a
 * copy waits for it, so it must settle. The next copy asks again. The
 * editor keeps the Blob only for an image that it loaded from it, as long as
 * that image is cached.
 */
export type RereadFile = (file: BinaryFileData) => Promise<Blob | null>;

/**
 * MyOC: for a host that stores the images. A copy of several elements has the
 * bytes of all its images, so that it can go anywhere. Many images make that
 * slow to paste. With this, the clipboard also has a label with a key of
 * the host and no bytes, and a paste into the same host reads only the label. The host then
 * adds the files, as for a scene that it loads.
 */
export type KnownImageCopies = {
  /** At a copy of images. `null` puts no label on the clipboard. */
  createKey: () => string | null;
  /**
   * At a paste of a label, before the paste event ends. `false` when the copy is
   * not from here: the paste takes the bytes. Else the images that the host does
   * not have any more.
   */
  findMissing: (
    key: string,
    fileIds: readonly FileId[],
  ) => false | Promise<readonly FileId[]>;
  /** After the paste: the elements in the scene have no files yet. */
  onPasted: (fileIds: readonly FileId[]) => void;
};

/**
 * MyOC: medium copies of large images, which the host keeps. A copy shows the whole
 * image with the same proportions, and keeps its transparency.
 */
export type MediumImages = {
  /** the longest side of a copy in pixels */
  maxSide: number;
  /**
   * Gives the copy of a file. The editor asks when a photo is drawn larger than
   * its thumbnail, but not larger than `maxSide`. With `null` or an error it loads
   * the original, and it does so again for a larger size and in the crop editor. It
   * must settle: the photo waits for it. Exports and copies never use a copy.
   * The WebGL renderer asks for it too, also for a larger size: it shows the
   * copy until the original is there, or the original after 3 s without an
   * answer.
   */
  read: (file: BinaryFileData) => Promise<Blob | null>;
};

export type BinaryFiles = Record<ExcalidrawElement["id"], BinaryFileData>;

export type ImageContextMenuItem = ContextMenuCustomItem;

export type ImageStatusStyle = {
  backgroundColor?: string;
  color?: string;
  trackColor?: string;
};

export type ImageDownloadErrorStatus = ImageStatusStyle & {
  /** Optional error message rendered below the error icon. */
  text?: string;
  /** Makes the rendered download error icon actionable when supplied. */
  onClick?: (fileId: FileId) => void;
};

export type ImageUploadProgressStatus = ImageStatusStyle & {
  /**
   * `pending` renders the cloud indicator before upload starts.
   * `uploading` renders the progress ring around the cloud.
   * `error` renders the cloud warning indicator.
   */
  state?: "pending" | "uploading" | "error";
  progress?: number;
  /** Optional upload error message for host-owned UI/toasts. */
  text?: string;
  /** Makes the rendered upload progress indicator actionable when supplied. */
  onClick?: (fileId: FileId) => void;
};

/** Whether a spoilered file is shown or covered in this editor. */
export type SpoilerVisibility = "shown" | "hidden";

/** A button in the bottom right corner of an image that the host can download. */
export type ImageDownloadOffer = {
  /** short, on the button, e.g. the file size */
  label: string;
  /** the full name of the button, e.g. with the file name */
  name: string;
  onClick: (fileId: FileId) => void;
};

export type ImageStatus = {
  downloadOffer?: ImageDownloadOffer | null;
  downloadError?: ImageDownloadErrorStatus | null;
  uploadProgress?: ImageUploadProgressStatus | null;
};

export type RenderCustomizations = {
  /**
   * Host-controlled color for transient canvas traces whose visibility depends
   * on the embedding app background, such as eraser and draw-to-shape trails.
   */
  traceColor?: string;
};

export type ToolType =
  | "selection"
  | "lasso"
  | "rectangle"
  | "diamond"
  | "ellipse"
  | "arrow"
  | "line"
  | "freedraw"
  | "text"
  | "image"
  | "eraser"
  | "hand"
  | "rotateView"
  | "frame"
  | "stickynote"
  | "embeddable"
  | "laser"
  | "autoshape"
  | "bucketfill";

export type ElementOrToolType = ExcalidrawElementType | ToolType | "custom";

export type ActiveTool =
  | {
      type: ToolType;
      customType: null;
    }
  | {
      type: "custom";
      customType: string;
    };

export type SidebarName = string;
export type SidebarTabName = string;

export type UserToFollow = {
  socketId: SocketId;
  username: string;
};

type _CommonCanvasAppState = {
  zoom: AppState["zoom"];
  scrollX: AppState["scrollX"];
  scrollY: AppState["scrollY"];
  width: AppState["width"];
  height: AppState["height"];
  viewpointFlip: AppState["viewpointFlip"];
  viewpointRotation: AppState["viewpointRotation"];
  viewModeEnabled: AppState["viewModeEnabled"];
  openDialog: AppState["openDialog"];
  editingGroupId: AppState["editingGroupId"]; // TODO: move to interactive canvas if possible
  selectedElementIds: AppState["selectedElementIds"]; // TODO: move to interactive canvas if possible
  frameToHighlight: AppState["frameToHighlight"]; // TODO: move to interactive canvas if possible
  offsetLeft: AppState["offsetLeft"];
  offsetTop: AppState["offsetTop"];
  theme: AppState["theme"];
};

export type StaticCanvasAppState = Readonly<
  _CommonCanvasAppState & {
    shouldCacheIgnoreZoom: AppState["shouldCacheIgnoreZoom"];
    /** null indicates transparent bg */
    viewBackgroundColor: AppState["viewBackgroundColor"] | null;
    exportScale: AppState["exportScale"];
    selectedElementsAreBeingDragged: AppState["selectedElementsAreBeingDragged"];
    gridSize: AppState["gridSize"];
    gridStep: AppState["gridStep"];
    frameRendering: AppState["frameRendering"];
    currentHoveredFontFamily: AppState["currentHoveredFontFamily"];
    hoveredElementIds: AppState["hoveredElementIds"];
    suggestedBinding: AppState["suggestedBinding"];
    // Cropping
    croppingElementId: AppState["croppingElementId"];
  }
>;

export type InteractiveCanvasAppState = Readonly<
  _CommonCanvasAppState & {
    activeTool: AppState["activeTool"];
    // renderInteractiveScene
    activeEmbeddable: AppState["activeEmbeddable"];
    selectionElement: AppState["selectionElement"];
    selectedGroupIds: AppState["selectedGroupIds"];
    selectedLinearElement: AppState["selectedLinearElement"];
    multiElement: AppState["multiElement"];
    newElement: AppState["newElement"];
    isBindingEnabled: AppState["isBindingEnabled"];
    isMidpointSnappingEnabled: AppState["isMidpointSnappingEnabled"];
    gridModeEnabled: AppState["gridModeEnabled"];
    suggestedBinding: AppState["suggestedBinding"];
    textToolHover: AppState["textToolHover"];
    isRotating: AppState["isRotating"];
    elementsToHighlight: AppState["elementsToHighlight"];
    // Collaborators
    collaborators: AppState["collaborators"];
    // SnapLines
    snapLines: AppState["snapLines"];
    editingTextElement: AppState["editingTextElement"];
    // Cropping
    isCropping: AppState["isCropping"];
    croppingElementId: AppState["croppingElementId"];
    // Search matches
    searchMatches: AppState["searchMatches"];
    activeLockedId: AppState["activeLockedId"];
    // Non-used but needed in binding highlight arrow overdraw
    hoveredElementIds: AppState["hoveredElementIds"];
    frameRendering: AppState["frameRendering"];
    shouldCacheIgnoreZoom: AppState["shouldCacheIgnoreZoom"];
    exportScale: AppState["exportScale"];
    currentItemArrowType: AppState["currentItemArrowType"];
  }
>;

export type ObservedAppState = ObservedStandaloneAppState &
  ObservedElementsAppState;

export type ObservedStandaloneAppState = {
  name: AppState["name"];
  viewBackgroundColor: AppState["viewBackgroundColor"];
};

export type ObservedElementsAppState = {
  editingGroupId: AppState["editingGroupId"];
  selectedElementIds: AppState["selectedElementIds"];
  selectedGroupIds: AppState["selectedGroupIds"];
  selectedLinearElement: {
    elementId: LinearElementEditor["elementId"];
    isEditing: boolean;
  } | null;
  croppingElementId: AppState["croppingElementId"];
  lockedMultiSelections: AppState["lockedMultiSelections"];
  activeLockedId: AppState["activeLockedId"];
};

export type NormaliseMode = "first" | "average";
export type NormaliseMetric = "scale" | "height" | "width" | "size";

export type SmartZoomPreferences = {
  fitToViewport?: boolean;
  animate?: boolean;
  duration?: number;
  respectUIElements?: boolean;
  viewportZoomFactor?: number;
};

export type ArrangePreferences = {
  algorithm?: ArrangeAlgorithms;
  gap?: number;
  /**
   * width / height that the result should lean to, or null for no bias.
   * "bin-packing", "bin-packing-center" and "bin-packing-binary-tree" ignore it.
   */
  aspectRatio?: number | null;
};

export type AlignPreferences = {
  stacking?: boolean;
};

export type NormalisePreferences = {
  mode?: NormaliseMode;
  metric?: NormaliseMetric;
};

export type EditorPreferences = {
  smartZoom?: SmartZoomPreferences;
  align?: AlignPreferences;
  arrange?: ArrangePreferences;
  normalise?: NormalisePreferences;
};

export type BoxSelectionMode = "contain" | "overlap";

/**
 * The pointing device the wheel mappings are tuned for. `auto` is reserved
 * for detecting it from the wheel events; see `resolveInputDevice`.
 */
export type InputDevice = "auto" | "mouse" | "trackpad";

/**
 * A box, in scene coordinates, that pan & zoom are constrained to.
 *
 * This is a private type. For public API, only use specific properties,
 * needed.
 */
export type ScrollConstraints = {
  x: number;
  y: number;
  width: number;
  height: number;
  /** when set, panning is constrained so the viewport stays within the box */
  lockScroll: boolean;
  /** when set, the viewport cannot zoom out below `zoom` */
  lockZoom: boolean;
  /**
   * The zoom resolved after the `setViewport` navigation settled.
   */
  zoom: number;
  /**
   * Pixel amount the viewport may overscroll past its resting clamp before
   * snapping back (rubberband). Screen pixels, zoom-independent. Resolved
   * from `lock.overscroll` at the time the lock was installed (`true` →
   * default give, `false` → 0).
   */
  overscroll: number;
  /**
   * Extra scrollable margin around the box (CSS-style), letting the viewport
   * scroll past each box edge to reveal that much empty space. Values are
   * viewport pixels and zoom-independent (a fixed on-screen distance).
   * Resolved from the `offsets` passed to `setViewport` (see
   * {@link ViewportOffsets}) at the time the lock was installed.
   */
  offsets?: Offsets;
};

export interface AppState {
  contextMenu: {
    items: ContextMenuItems;
    top: number;
    left: number;
  } | null;
  showWelcomeScreen: boolean;
  isLoading: boolean;
  dontResizeLimitMBs: number;
  hideMainMenus: boolean;
  wheelZoomsOnDefault?: boolean;
  viewpointFlip: ViewpointFlip;
  /** clockwise, in radians, in the range (-pi, pi]. Applies after the flip. */
  viewpointRotation: Radians;
  alignConfiguration: {
    stacking: boolean;
  };
  arrangeConfiguration: {
    algorithm: ArrangeAlgorithms;
    gap: number;
  };
  normaliseConfiguration: {
    mode: NormaliseMode;
    metric: NormaliseMetric;
  };
  errorMessage: React.ReactNode;
  activeEmbeddable: {
    element: NonDeletedExcalidrawElement;
    state: "hover" | "active";
  } | null;
  /**
   * for a newly created element
   * - set on pointer down, updated during pointer move, used on pointer up
   */
  newElement: NonDeleted<ExcalidrawNonSelectionElement> | null;
  /**
   * for a single element that's being resized
   * - set on pointer down when it's selected and the active tool is selection
   */
  resizingElement: NonDeletedExcalidrawElement | null;
  /**
   * multiElement is for multi-point linear element that's created by clicking as opposed to dragging
   * - when set and present, the editor will handle linear element creation logic accordingly
   */
  multiElement: NonDeleted<ExcalidrawLinearElement> | null;
  /**
   * decoupled from newElement, dragging selection only creates selectionElement
   * - set on pointer down, updated during pointer move
   */
  selectionElement: NonDeletedExcalidrawElement | null;
  /**
   * tracking current arrow binding editor state (takes into account
   * `bindingPreference` and keyboard modifiers (ctrl/alt)
   */
  isBindingEnabled: boolean;
  /** user box selection preference; defaults to "contain" when unset */
  boxSelectionMode: BoxSelectionMode;
  /** user arrow binding preference */
  bindingPreference: "enabled" | "disabled";
  /** user preference whether arrow snap to midpoints while binding */
  isMidpointSnappingEnabled: boolean;
  /** user preference whether to show contextual hints above the toolbar */
  showHints: boolean;
  /**
   * user preference whether multiline text is pasted split into a text
   * element per line (set from the toast shown after such a paste)
   */
  splitOnPaste: boolean;
  /**
   * user preference for what the wheel does: with a `trackpad` a plain wheel
   * pans; with a `mouse` a plain wheel zooms. Ctrl/cmd+wheel (how a pinch is
   * delivered) zooms with either device. Shift+wheel pans horizontally;
   * ctrl/cmd+shift+wheel pans vertically. `auto` resolves to `trackpad` until
   * device detection exists — see `resolveInputDevice`
   */
  inputDevice: InputDevice;
  /**
   * The bindable element the UI highlights for the user when an arrow is
   * dragged or otherwise its endpoint being close to said element.
   */
  suggestedBinding: {
    element: NonDeleted<ExcalidrawBindableElement>;
    midPoint?: GlobalPoint;
    /**
     * The endpoint binds inside the element where it is (elbow arrows with
     * Alt held), so there are no midpoints to snap to
     */
    inside?: boolean;
  } | null;
  /**
   * What a text-tool click at the hovered position would act on — the text
   * it would edit, the empty container it would label, or the arrow anchor
   * (a free endpoint, or the midpoint for a label) it would attach text to.
   * `null` when the click would create free text, or the tool isn't active.
   * Drives the hover affordance only.
   */
  textToolHover:
    | { type: "text"; elementId: ExcalidrawElement["id"] }
    | { type: "container"; elementId: ExcalidrawElement["id"] }
    | {
        type: "arrow";
        elementId: ExcalidrawArrowElement["id"];
        anchor: "start" | "end" | "label";
      }
    | null;
  frameToHighlight: NonDeleted<ExcalidrawFrameLikeElement> | null;
  frameRendering: {
    enabled: boolean;
    name: boolean;
    outline: boolean;
    clip: boolean;
  };
  /**
   * frame-like element whose name is currently being edited
   */
  editingFrame: ExcalidrawFrameLikeElement["id"] | null;
  /**
   * Elements the UI highlights with a bounding-box outline — those that
   * would get added to a frame being dragged/resized.
   */
  elementsToHighlight: readonly NonDeletedExcalidrawElement[] | null;
  /**
   * set when a new text is created or when an existing text is being edited
   */
  editingTextElement: ExcalidrawTextElement | null;
  activeTool: {
    /**
     * indicates a previous tool we should revert back to if we deselect the
     * currently active tool. At the moment applies to the `eraser`, `hand` and
     * `rotateView` tools.
     */
    lastActiveTool: ActiveTool | null;
    locked: boolean;
    // indicates if the current tool is temporarily switched on from the selection tool
    fromSelection: boolean;
  } & ActiveTool;
  preferredSelectionTool: {
    type: "selection" | "lasso";
    initialized: boolean;
  };

  // Pen handling
  penMode: boolean;
  penDetected: boolean;

  exportBackground: boolean;
  exportEmbedScene: boolean;
  exportWithDarkMode: boolean;
  exportScale: number;
  currentItemStrokeColor: string;
  currentItemStickynoteStrokeColor: string;
  currentItemStickynoteBackgroundColor: string;
  currentItemBackgroundColor: string;
  currentItemFillStyle: ExcalidrawElement["fillStyle"];
  currentItemStrokeWidthKey: StrokeWidthKey;
  currentItemStrokeStyle: ExcalidrawElement["strokeStyle"];
  currentItemRoughness: number;
  currentItemStrokeVariability: StrokeVariability;
  currentItemOpacity: number;
  currentItemFontFamily: FontFamilyValues;
  currentItemFontSize: number;
  currentItemTextAlign: TextAlign;
  currentItemStartArrowhead: Arrowhead | null;
  currentItemEndArrowhead: Arrowhead | null;
  currentHoveredFontFamily: FontFamilyValues | null;
  currentItemRoundness: StrokeRoundness;
  currentItemArrowType: "sharp" | "round" | "elbow";
  viewBackgroundColor: string;
  scrollX: number;
  scrollY: number;
  scrollConstraints: ScrollConstraints | null;
  cursorButton: "up" | "down";
  scrolledOutside: boolean;
  name: string | null;
  isResizing: boolean;
  isRotating: boolean;
  zoom: Zoom;
  openMenu: "canvas" | null;
  openPopup:
    | "elementBackground"
    | "elementStroke"
    | "fontFamily"
    | "compactTextProperties"
    | "compactStrokeStyles"
    | "compactOtherProperties"
    | "compactArrowProperties"
    | "gifFrameGallery"
    | "gifSpeedPicker"
    | null;
  openSidebar: { name: SidebarName; tab?: SidebarTabName } | null;
  openDialog:
    | null
    | { name: "help" }
    | { name: "settings" }
    | { name: "elementLinkSelector"; sourceElementId: ExcalidrawElement["id"] }
    | { name: "charts"; data: Spreadsheet; rawText: string };
  /**
   * Reflects user preference for whether the default sidebar should be docked.
   *
   * NOTE this is only a user preference and does not reflect the actual docked
   * state of the sidebar, because the host apps can override this through
   * a DefaultSidebar prop, which is not reflected back to the appState.
   */
  defaultSidebarDockedPreference: boolean;

  lastPointerDownWith: PointerType;
  selectedElementIds: Readonly<{ [id: string]: true }>;
  hoveredElementIds: Readonly<{ [id: string]: true }>;
  previousSelectedElementIds: { [id: string]: true };
  selectedElementsAreBeingDragged: boolean;
  shouldCacheIgnoreZoom: boolean;
  toast: {
    message: React.ReactNode;
    closable?: boolean;
    duration?: number;
    /** a link-like button after the message; it closes the toast, too */
    action?: { label: string; onClick: () => void };
  } | null;
  zenModeEnabled: boolean;
  theme: Theme;
  /** grid cell px size */
  gridSize: number;
  gridStep: number;
  gridModeEnabled: boolean;
  viewModeEnabled: boolean;
  viewModeOnly: boolean;

  /** top-most selected groups (i.e. does not include nested groups) */
  selectedGroupIds: { [groupId: string]: boolean };
  /** group being edited when you drill down to its constituent element
    (e.g. when you double-click on a group's element) */
  editingGroupId: GroupId | null;
  width: number;
  height: number;
  offsetTop: number;
  offsetLeft: number;

  collaborators: Map<SocketId, Collaborator>;
  showHyperlinkPopup: false | "info" | "editor";
  selectedLinearElement: LinearElementEditor | null;
  snapLines: readonly SnapLine[];
  originSnapOffset: {
    x: number;
    y: number;
  } | null;
  objectsSnapModeEnabled: boolean;

  /** image cropping */
  isCropping: boolean;
  croppingElementId: ExcalidrawElement["id"] | null;

  /** null if no search matches found / search closed */
  searchMatches: Readonly<{
    focusedId: ExcalidrawElement["id"] | null;
    matches: readonly SearchMatch[];
  }> | null;

  /** the locked element/group that's active and shows unlock popup */
  activeLockedId: string | null;
  // when locking multiple units of elements together, we assign a temporary
  // groupId to them so we can unlock them together;
  // as elements are unlocked, we remove the groupId from the elements
  // and also remove groupId from this map
  lockedMultiSelections: { [groupId: string]: true };
  // Stores the current bind mode which is detemined at various points during
  // a drag operation (like pointer position vs bindable element) but needed
  // globally for calculating the binding strategy
  bindMode: BindMode;
  /** user-customized color-picker top picks (pinned via drag & drop from the
   * color picker popup). `null` means no customization (defaults, or
   * host-supplied `topPicks`, are used). Kept per picker. */
  colorTopPicks: {
    elementStroke: readonly string[] | null;
    elementBackground: readonly string[] | null;
    /** the bucket-fill tool keeps a list separate from `elementBackground`
     * even though both drive `currentItemBackgroundColor` (its defaults and
     * use case differ — no transparent) */
    bucketFill: readonly string[] | null;
    /** sticky notes are their own color domain (own defaults, own picks) */
    stickyNoteStroke: readonly string[] | null;
    stickyNoteBackground: readonly string[] | null;
  };
  /** user-customized font-picker top picks (pinned via drag & drop from the
   * font picker popup). `null` means no customization (defaults are used) */
  fontTopPicks: readonly FontFamilyValues[] | null;
}

export type SearchMatch = {
  id: string;
  focus: boolean;
  matchedLines: {
    offsetX: number;
    offsetY: number;
    width: number;
    height: number;
    showOnCanvas: boolean;
  }[];
};

export type UIAppState = Omit<
  AppState,
  // stripped from the UI-relevant app state so their (often per-frame)
  // updates don't re-render the editor UI — canvas-only concerns.
  // Subscribe via `useExcalidrawStateValue` if you need them in UI.
  | "cursorButton"
  | "scrollX"
  | "scrollY"
  | "zoom"
  | "shouldCacheIgnoreZoom"
  // canvas-interaction transients (snapping, binding & frame
  // highlights) — identity churns per pointermove while interacting
  | "snapLines"
  | "originSnapOffset"
  | "suggestedBinding"
  | "textToolHover"
  | "frameToHighlight"
  | "elementsToHighlight"
>;

export type NormalizedZoomValue = number & { _brand: "normalizedZoom" };

export type Zoom = Readonly<{
  value: NormalizedZoomValue;
}>;

export type PointerCoords = Readonly<{
  x: number;
  y: number;
}>;

export type Gesture = {
  pointers: Map<number, PointerCoords & { type?: string }>;
  lastCenter: { x: number; y: number } | null;
  initialDistance: number | null;
  initialScale: number | null;
};

export declare class GestureEvent extends UIEvent {
  readonly rotation: number;
  readonly scale: number;
}

export type ExcalidrawInitialDataState = ImportedDataState;

export type ExcalidrawInitialState = {
  viewport?: Omit<SetViewportOptions, "animation">;
};

export type OnUserFollowedPayload = {
  userToFollow: UserToFollow;
  action: "FOLLOW" | "UNFOLLOW";
};

export type ViewportStatusFrame = {
  /** the badge (bottom-center pill) */
  label?: {
    label: React.ReactNode;
    icon?: React.ReactNode;
    /** badge background; defaults to var(--color-primary-hover) */
    background?: string;
    /** badge text color; defaults to var(--color-primary-light) */
    color?: string;
    /** makes the badge label interactive */
    onClick?: () => void;
    /** renders a close button when set */
    onClose?: () => void;
  };
  /** viewport-edge border: CSS color, or `false` for none */
  border: false | string;
};

export type CompressImageFileOpts = {
  /** undefined indicates auto */
  outputType?: typeof MIME_TYPES["jpg"];
  maxWidthOrHeight: number;
};

export type CompressImageFile = (
  file: File,
  opts: CompressImageFileOpts,
) => Promise<File>;

/**
 * MyOC: the editor path that wants to insert image files
 * (`onBeforeInsertFiles`).
 *
 * - `drop`: an OS file drop.
 * - `paste`: a paste of image files, image data, SVG code or image URLs.
 * - `imageTool`: the image tool (file picker).
 * - `pasteElements`: a paste of copied elements that holds images.
 * - `library`: elements inserted through `onInsertElements` (a library
 *   insert).
 * - `api`: `ExcalidrawImperativeAPI.addImageElementsToScene`.
 */
/**
 * MyOC: the stable code of an error the editor reports to the user. With
 * `ExcalidrawProps.onError`, the host gets these instead of the editor's own
 * error dialog or error toast.
 *
 * - `copyFailed`: copy to the system clipboard failed.
 * - `pasteReadFailed`: the paste action could not read the system clipboard.
 * - `pasteParseFailed`: the paste action could not paste what it read.
 * - `pasteFailed`: the pasted clipboard data had an error.
 * - `imageToolDisabled`: images were pasted, but the image tool is disabled.
 * - `imageFetchFailed`: a pasted image URL could not be fetched.
 * - `unsupportedFileType`: a pasted, dropped or inserted file is not a
 *   supported image (a dropped non-image file, a scene file included).
 * - `fileTooBig`: an image is over `imageOptions.maxFileSizeBytes`.
 * - `svgInsertFailed`: the SVG markup of an image is not valid.
 * - `imageInsertFailed`: any other failure to insert an image.
 * - `initialDataFailed`: `initialData` threw or rejected.
 * - `braveMeasureText`: Brave blocks text measuring (fingerprinting setting).
 * - `bucketFillTooComplex`, `bucketFillNoRegion`: bucket fill found no
 *   region it could fill.
 * - `unrecognizedLinkFormat`: an embed link has a format the editor does not
 *   know.
 * - `unableToEmbed`: an embed link is not allowed (`validateEmbeddable`).
 * - `elementLinkNotFound`: the element of an element link is not in the
 *   scene.
 */
export type ExcalidrawErrorCode =
  | "copyFailed"
  | "pasteReadFailed"
  | "pasteParseFailed"
  | "pasteFailed"
  | "imageToolDisabled"
  | "imageFetchFailed"
  | "unsupportedFileType"
  | "fileTooBig"
  | "svgInsertFailed"
  | "imageInsertFailed"
  | "initialDataFailed"
  | "braveMeasureText"
  | "bucketFillTooComplex"
  | "bucketFillNoRegion"
  | "unrecognizedLinkFormat"
  | "unableToEmbed"
  | "elementLinkNotFound";

export type ExcalidrawErrorEvent = {
  code: ExcalidrawErrorCode;
  /** the translated text that the editor shows without `onError` */
  message: string;
  /** the error that caused it, when there is one */
  error?: unknown;
};

export type BeforeInsertFilesSource =
  | "drop"
  | "paste"
  | "imageTool"
  | "pasteElements"
  | "library"
  | "api";

export type BeforeInsertFilesRequest = {
  /**
   * The final ids of the files to insert (after compression or SVG
   * normalization and `generateIdForFile`), without duplicates.
   */
  fileIds: FileId[];
  source: BeforeInsertFilesSource;
  /** Scene position of the insert, read before the hook runs. */
  sceneX: number;
  sceneY: number;
};

export type InteractionConfig = {
  /**
   * Interactions that stay enabled while the editor is otherwise
   * non-interactive. Opt-in: anything omitted or `false` is disabled.
   */
  enabled?: {
    /**
     * Element links render their link icon and stay clickable — clicking
     * anywhere on a linked element opens the link, same as in view mode.
     * When disabled, link icons are not rendered at all.
     *
     * @default false
     */
    links?: boolean;
    /**
     * Embeddable & iframe elements stay interactive — hovering & clicking
     * activates them so their content can be used, same as in view mode.
     *
     * @default false
     */
    embeds?: boolean;
    /**
     * Umbrella for all interactive content on canvas — shorthand for
     * enabling `links` & `embeds` (and future interactive content kinds)
     * together. Additive: `interactiveContent: true` enables them
     * regardless of their individual values.
     *
     * @default false
     */
    interactiveContent?: boolean;
    /**
     * Canvas navigation — panning (pointer drag, wheel, PageUp/PageDown)
     * and zooming (ctrl/cmd + wheel, pinch, and the canvas zoom &
     * zoom-to-fit shortcuts: ctrl/cmd +/-/0, shift+1/2/3), same as in view
     * mode. Respects `appState.scrollConstraints` if set, so it composes
     * with viewport locking. The rest of the keyboard stays disabled. Note
     * the editor consumes wheel & touch input again when enabled, so the
     * page no longer scrolls over the editor.
     *
     * @default false
     */
    navigation?: boolean;
    /**
     * Whether the browser's own zoom remains available over the editor —
     * ctrl/cmd + wheel, pinch, and (while the editor has focus)
     * ctrl/cmd +/-/0 shortcuts. Prevented by default, mirroring the
     * interactive editor. Regular page scrolling stays available either way.
     * With `navigation` enabled, the zoom input (wheel, pinch, keyboard
     * shortcuts) zooms the canvas instead either way, making this moot.
     *
     * @default false
     */
    browserZoom?: boolean;
    /**
     * Tools that stay user-driven while the editor is otherwise
     * non-interactive: pointer input keeps driving the listed tool when it's
     * the active tool. Does not enable user-driven tool *switching* — the
     * keyboard stays disabled and tool selection remains host-driven
     * (`ExcalidrawAPI.setActiveTool`).
     *
     * Composes with `navigation`: the enabled tool wins the primary-pointer
     * drag, while wheel input (and wheel-button drag) still pans/zooms.
     */
    tools?: {
      /**
       * The laser pointer stays usable — pointer strokes draw laser trails
       * and pointer positions keep broadcasting via `onPointerUpdate`, so
       * e.g. collaborators see a presenter's laser & cursor.
       *
       * @default false
       */
      laser?: boolean;
      /**
       * Custom tools (`activeTool.type === "custom"`) stay usable — the
       * editor keeps dispatching `onPointerDown` / `onPointerUp` for them.
       * Tool behavior is host-implemented; activate custom tools with
       * `locked: true` or they revert to the selection tool (and go inert)
       * after the first pointer interaction.
       *
       * @default false
       */
      custom?: boolean;
    };
  };
};

export type UIConfig = {
  /**
   * Default UI controls that stay enabled while the rest of Excalidraw's
   * default UI is hidden. Opt-in: anything omitted or `false` is disabled.
   */
  enabled: {
    /**
     * The zoom controls (zoom out, the zoom level resetting it, zoom in).
     *
     * @default false
     */
    zoom?: boolean;
    /**
     * The button shown when the viewport is scrolled away from all content.
     *
     * @default false
     */
    scrollBackToContent?: boolean;
  };
};

/** A default UI control that `UIConfig` can keep. */
export type UIControl = keyof UIConfig["enabled"];

/** Supported visual changes. Geometry, content, bindings and styles are not overridable. */
export type ElementRenderOverride = Readonly<{
  /** Absolute render opacity (0–100, clamped). Omitted: use element.opacity. */
  opacity?: number;
  /** Translation in scene units. Bound labels inherit their container's offset and ignore this field. */
  offset?: Readonly<{ x: number; y: number }>;
}>;

/** see {@link ExcalidrawImperativeAPI.setElementRenderOverrides} for details */
export type ElementRenderOverrides = ReadonlyMap<
  ExcalidrawElement["id"],
  ElementRenderOverride
>;

/** The translation part of a snapshot: only the entries that carry an offset. */
export type ElementRenderOffsets = ReadonlyMap<
  ExcalidrawElement["id"],
  NonNullable<ElementRenderOverride["offset"]>
>;

export type ExcalidrawUIRegion =
  | "topLeft"
  | "topCenter"
  | "topRight"
  | "middleLeft"
  | "middleRight"
  | "bottomLeft"
  | "bottomCenter"
  | "bottomRight";

export type ExcalidrawUIOrientation = "auto" | "horizontal" | "vertical";

/** Built-in controls that can be independently placed by `uiLayout`. */
export type ExcalidrawUIItem =
  | "mainMenu"
  | "sidebarTrigger"
  | "hostTopLeftUI"
  | "hostTopRightUI"
  | "toolbar"
  | "stylesPanel"
  | "undo"
  | "redo"
  | "smartZoom"
  | "viewMode"
  | "zoom"
  | "penMode"
  | "help";

export type ExcalidrawUIItemLayout = {
  region?: ExcalidrawUIRegion;
  visible?: boolean;
  order?: number;
  orientation?: ExcalidrawUIOrientation;
};

export type ExcalidrawUICustomItem = ExcalidrawUIItemLayout & {
  id: string;
  region: ExcalidrawUIRegion;
  render: (context: {
    api: ExcalidrawImperativeAPI;
    appState: UIAppState;
    /** Current canvas zoom, updated reactively when the viewport zoom changes. */
    zoom: AppState["zoom"];
    editorInterface: EditorInterface;
    region: ExcalidrawUIRegion;
    orientation: Exclude<ExcalidrawUIOrientation, "auto">;
  }) => React.ReactNode;
};

export type ExcalidrawUIFormFactorLayout = {
  items?: Partial<Record<ExcalidrawUIItem, ExcalidrawUIItemLayout>>;
  customItems?: readonly ExcalidrawUICustomItem[];
};

/** Independent host-owned layouts for each responsive editor form factor. */
export type ExcalidrawUILayout = {
  desktop?: ExcalidrawUIFormFactorLayout;
  tablet?: ExcalidrawUIFormFactorLayout;
  mobile?: ExcalidrawUIFormFactorLayout;
};

/** MyOC: the values of the canvas dot grid */
export type DotGridStyle = {
  /** scene units between dots. @default 20 */
  spacing: number;
  /** a bold dot every n-th step, 0 for none. @default 5 */
  boldEvery: number;
  /** dot radius in screen px. @default 1.2 */
  radius: number;
  /** bold dot radius in screen px. @default 1.5 */
  boldRadius: number;
  /** CSS color with alpha. @default var(--color-dot-grid) */
  color: string;
  /** CSS color with alpha. @default var(--color-dot-grid-bold) */
  boldColor: string;
};

/** MyOC: `DotGridStyle` values, or a function of the theme that returns them */
export type DotGridStyleInput =
  | Partial<DotGridStyle>
  | ((theme: Theme) => Partial<DotGridStyle>);

/** MyOC: see `ExcalidrawProps.renderer` */
export type SceneRenderer = "canvas" | "webgl";

export interface ExcalidrawProps {
  /**
   * Host-controlled placement and visibility for editor UI. Each form factor
   * has its own overrides; omitted values retain that form factor's defaults.
   */
  uiLayout?: ExcalidrawUILayout;
  className?: string;
  /**
   * Document that owns Excalidraw's mounted DOM.
   *
   * Set only when it differs from the global `document`, such as when code
   * executing in a parent window mounts Excalidraw into an iframe document.
   * The value must remain stable for the editor's lifetime.
   *
   * @default document
   */
  ownerDocument?: Document;
  /**
   * Host environment used by the renderer and export pipeline to create
   * canvases and images. Supply a custom implementation to redirect canvas
   * creation and image decoding to e.g. a host canvas pool, an
   * `OffscreenCanvas`, or a non-DOM image decoder. When omitted, canvas and
   * image creation fall back to `ownerDocument` / `ownerWindow`.
   *
   * The value must be referentially stable -- every render cache (element
   * canvases, text metrics, char widths, link icons) is keyed by this
   * object's identity, so a new identity is a full cache miss. Passing an
   * inline object literal mints a fresh identity on every React render,
   * which silently re-rasterizes every element on every frame; hoist it to a
   * module constant or memoize it (e.g. `useMemo`) instead.
   *
   * Only `createCanvas` and `createImage` are required. `createPath` (used to
   * fill freedraw strokes) falls back to the global `Path2D`, which every
   * browser has -- a non-browser host without one must supply it. Pass
   * `document` (the owner document) for SVG exports to be built in it rather
   * than in the global `document`, and `textMetrics` to measure the editor's
   * text with your own provider.
   *
   * @default { createCanvas: () => ownerDocument.createElement("canvas"), createImage: () => new ownerWindow.Image(), createPath: (d) => new ownerWindow.Path2D(d), document: ownerDocument }
   */
  renderEnvironment?: RenderEnvironment;
  onChange?: (
    elements: readonly OrderedExcalidrawElement[],
    appState: AppState,
    files: BinaryFiles,
  ) => void;
  /**
   * note: only subscribes if the props.onIncrement is defined on initial render
   */
  onIncrement?: (event: DurableIncrement | EphemeralIncrement) => void;
  initialData?:
    | (() => MaybePromise<ExcalidrawInitialDataState | null>)
    | MaybePromise<ExcalidrawInitialDataState | null>;
  initialState?: ExcalidrawInitialState;
  /**
   * Invoked as soon as the Excalidraw API is available
   * NOTE editor is not yet mounted, and state is not yet initialized
   */
  onExcalidrawAPI?: (api: ExcalidrawImperativeAPI | null) => void;
  /**
   * Invoked once the editor root is mounted.
   */
  onMount?: (payload: ExcalidrawMountPayload) => void;
  /**
   * Invoked when the editor root is unmounted.
   */
  onUnmount?: () => void;
  /**
   * Invoked once the initial scene is loaded.
   */
  onInitialize?: (api: ExcalidrawImperativeAPI) => void;
  isCollaborating?: boolean;
  onPointerUpdate?: (payload: {
    pointer: { x: number; y: number; tool: "pointer" | "laser" };
    button: "down" | "up";
    pointersMap: Gesture["pointers"];
  }) => void;
  onPaste?: (
    data: ClipboardData,
    event: ClipboardEvent | null,
  ) => Promise<boolean> | boolean;
  /**
   * Controls image paste/drop while the editor is in view mode and not
   * `viewModeOnly`.
   *
   * - `exit-view-mode`: leave view mode and insert the image.
   * - `reject`: keep view mode and call `onViewModeImageInsertRejected`.
   *
   * `viewModeOnly` always rejects because view mode is forced.
   *
   * @default "exit-view-mode"
   */
  viewModeImageInsertBehavior?: "exit-view-mode" | "reject";
  onViewModeImageInsertRejected?: (payload: {
    source: "paste" | "drop";
    files: readonly File[];
    data?: ClipboardData;
    event: ClipboardEvent | React.DragEvent<HTMLDivElement> | null;
  }) => void;
  /**
   * MyOC: called before image files go into the scene, once per gesture,
   * with the final file ids. The insert waits for the returned promise.
   * Return `false` (or reject) to cancel the whole insert: no element, no
   * file and no undo entry is created. Not called when a scene is loaded
   * (it replaces the canvas), or when pasted, merged or library elements
   * hold no image.
   */
  onBeforeInsertFiles?: (
    request: BeforeInsertFilesRequest,
  ) => boolean | Promise<boolean>;
  /** MyOC: see {@link RereadFile}. A copy and a GIF that is decoded later use it. */
  rereadFile?: RereadFile;
  /** MyOC: see {@link KnownImageCopies}. */
  knownImageCopies?: KnownImageCopies;
  /**
   * MyOC: the height in CSS px of the host's own UI at the bottom of the editor,
   * for example a notice. No button on an image goes there (`ImageButtons`).
   */
  hostBottomInset?: number;
  /** MyOC: see {@link MediumImages}. Give the same object on each render. */
  mediumImages?: MediumImages;
  /**
   * MyOC: what draws the scene. `"webgl"` is experimental: a pan, a zoom and a
   * turn cost less, and images stay sharper meanwhile. The editor goes back to
   * Canvas 2D when WebGL2 or workers do not work. It can change while the editor
   * is open. Exports always use Canvas 2D.
   *
   * @default "canvas"
   */
  renderer?: SceneRenderer;
  /**
   * MyOC: called when the editor draws with Canvas 2D although `renderer` asks
   * for another one: at once when the browser cannot do it, or later when it
   * stops. The editor does not try again until `renderer` changes.
   */
  onRendererFallback?: () => void;
  /**
   * MyOC: called when the browser has emptied pictures of the canvas and the
   * editor draws them again, so that the host can count it. Only on iPad and
   * iPhone.
   */
  onPicturesLost?: (lost: {
    /** images on screen, or those that were empty and came back when not all
     * pictures were lost */
    images: number;
    /** Whether the browser emptied all pictures. Several of these losses that
     * follow each other count as one. */
    isAll: boolean;
    /** Whether it showed when the page came back from the background. The
     * browser can do it then without a lack of memory. */
    isReturn: boolean;
  }) => void;
  /**
   * MyOC: called for each error the editor would show to the user (error
   * dialog or error toast), with a stable code. When it is set, the editor
   * shows no error UI of its own for these errors: the host shows them.
   */
  onError?: (event: ExcalidrawErrorEvent) => void;
  /**
   * Called when element(s) are duplicated so you can listen or modify as
   * needed.
   *
   * Called when duplicating via mouse-drag, keyboard, paste, etc.
   *
   * Returned elements will be used in place of the next elements
   * (you should return all elements, including deleted, and not mutate
   * the element if changes are made).
   *
   * The duplicates are the elements in `nextElements` which are not in
   * `prevElements` (see also `data.duplicateElements`). When pasting or
   * inserting onto a frame, their `frameId` is already set. To change a
   * duplicate, return a new object with the same `id`. It is shallow-merged
   * into the duplicate (omitted properties are kept), and your changes are
   * part of the duplication itself (same undo entry, same durable increment).
   *
   * To prevent an element from being duplicated, omit its duplicate from the
   * returned array. References to it from the remaining duplicates are
   * cleared, and a bound text isn't duplicated without its container. To
   * prevent the duplication as a whole, return `false`. If no duplicate
   * remains, the duplication is cancelled and the returned elements are
   * ignored (alt-drag then moves the original elements instead).
   */
  onDuplicate?: (
    nextElements: readonly ExcalidrawElement[],
    /** excludes the duplicated elements */
    prevElements: readonly ExcalidrawElement[],
    /** lookups covering just the elements taking part in the duplication */
    data: OnDuplicateData,
  ) => ExcalidrawElement[] | void | false;
  renderTopLeftUI?: (
    isMobile: boolean,
    appState: UIAppState,
  ) => JSX.Element | null;
  renderTopRightUI?: (
    isMobile: boolean,
    appState: UIAppState,
  ) => JSX.Element | null;
  langCode?: Language["code"];
  viewModeEnabled?: boolean;
  viewModeOnly?: boolean;
  /**
   * Whether the editor accepts user input (pointer, keyboard, wheel, touch,
   * clipboard, drag&drop). When `false`, the scene still renders and reacts
   * to programmatic updates (imperative API), but the user cannot affect it
   * in any way. Implies view mode.
   *
   * Pass a config object to keep specific interactions enabled while the
   * editor is otherwise non-interactive (see `InteractionConfig`):
   *
   * ```tsx
   * <Excalidraw interaction={{ enabled: { links: true } }} />
   * ```
   *
   * @default true
   */
  interaction?: boolean | InteractionConfig;
  /**
   * Whether Excalidraw's default UI is rendered — toolbar, default menus,
   * footer controls, sidebars, and canvas popups. Host UI passed through
   * children (including exported components such as `MainMenu` and `Footer`)
   * or render props continues to render, together with any supporting dialogs
   * it opens.
   *
   * Canvas content (elements, text editing surface, frame names, embeds) still
   * renders, and the editor remains interactive unless `interaction` is set to
   * `false`.
   *
   * Pass a config object to keep specific default controls rendered while the
   * rest of the default UI is hidden (see `UIConfig`):
   *
   * ```tsx
   * <Excalidraw ui={{ enabled: { zoom: true } }} />
   * ```
   *
   * NOTE: this is WIP and what default UI is/is not rendered when ui=false
   * may yet change.
   *
   * @default true
   */
  ui?: boolean | UIConfig;
  /**
   * Forces the active editor tool (controlled). While set, user- and
   * API-driven tool switching is ignored — `setActiveTool` refuses with a
   * console warning, non-forced toolbar buttons render disabled — and the
   * editor snaps back if internal flows reset the tool. The forced tool
   * behaves as if locked (see the tool lock / padlock): it doesn't revert to
   * the selection tool after use, and elements drawn with it aren't
   * auto-selected — without mutating `appState.activeTool.locked`, so the
   * user's persisted padlock preference stays untouched. Unset to return
   * tool control to the editor (the current tool stays active).
   *
   * The forced tool must be activatable to take effect: not disabled via
   * `UIOptions.tools`, and — while the editor is non-interactive — allowed
   * via `interaction.enabled.tools`. Otherwise the editor stays on (or, when
   * non-interactive, resets to) the `selection` tool, and the forced tool is
   * applied once it becomes activatable. `image` cannot be forced (its
   * activation opens the file picker).
   */
  activeTool?:
    | { type: Exclude<ToolType, "image"> }
    | { type: "custom"; customType: string };
  gridModeEnabled?: boolean;
  /**
   * MyOC: dots on the canvas, hidden while the line grid shows and never in
   * exports. Dots are on by default, with the floref lander's values.
   * @default { enabled: true, strength: 1 }
   */
  dotGrid?: {
    /** @default true */
    enabled?: boolean;
    /** multiplies the alpha of the dot colors, clamped to 0-1. @default 1 */
    strength?: number;
    /**
     * the dot values, or a function of the theme that returns them. Unset
     * fields use the lander's values (`DEFAULT_DOT_GRID_STYLE`, and the CSS
     * vars `--color-dot-grid` / `--color-dot-grid-bold` for the colors). Keep
     * a function stable (not inline) so the canvas does not render again.
     */
    style?: DotGridStyleInput;
  };
  objectsSnapModeEnabled?: boolean;
  theme?: Theme;
  renderCustomizations?: RenderCustomizations;
  // @TODO come with better API before v0.18.0
  name?: string;
  editorPreferences?: EditorPreferences;
  onEditorPreferencesChange?: (next: EditorPreferences) => void;
  /**
   * User keyboard shortcuts by binding id. A present id replaces all default
   * keys of that binding, `[]` removes them, an absent id keeps the defaults.
   * Combos are modifiers then key, joined by `+`, e.g. `Mod+Shift+Z`. See
   * `getKeymapEntries()` for the bindable ids.
   */
  keymap?: Keymap;
  /**
   * When set, the help dialog shows a "Change shortcuts…" link that closes the
   * dialog and calls this.
   */
  onOpenKeyboardShortcuts?: () => void;
  UIOptions?: Partial<UIOptions>;
  /**
   * dimensions and size constraints for inserted images
   */
  imageOptions?: ImageOptions;
  detectScroll?: boolean;
  handleKeyboardGlobally?: boolean;
  autoFocus?: boolean;
  compressImageFile?: CompressImageFile;
  generateIdForFile?: (file: File) => string | Promise<string>;
  generateLinkForSelection?: (id: string, type: "element" | "group") => string;
  onLinkOpen?: (
    element: NonDeletedExcalidrawElement,
    event: CustomEvent<{
      nativeEvent: MouseEvent | React.PointerEvent<HTMLCanvasElement>;
    }>,
  ) => void;
  /**
   * Called once per API call or user action that changes the spoilered files
   * map (a file marked or unmarked, or a visibility changed). Not called for
   * a no-op. The map is a copy.
   */
  onSpoileredFilesChange?: (
    files: ReadonlyMap<FileId, SpoilerVisibility>,
  ) => void;
  imageContextMenuItems?: (
    imageIds: readonly ExcalidrawElement["id"][],
  ) => readonly ImageContextMenuItem[];
  /** @internal Myoc app-only diagnostics for mobile drag/drop payloads. */
  showDropEventDebugAlert?: boolean;
  onPointerDown?: (
    activeTool: AppState["activeTool"],
    pointerDownState: PointerDownState,
  ) => void;
  onPointerUp?: (
    activeTool: AppState["activeTool"],
    pointerDownState: PointerDownState,
  ) => void;
  onScrollChange?: (scrollX: number, scrollY: number, zoom: Zoom) => void;
  onUserFollow?: (payload: OnUserFollowedPayload) => void;
  children?: React.ReactNode;
  validateEmbeddable?:
    | boolean
    | string[]
    | RegExp
    | RegExp[]
    | ((link: string) => boolean | undefined);
  renderEmbeddable?: (
    element: NonDeleted<ExcalidrawEmbeddableElement>,
    appState: AppState,
  ) => JSX.Element | null;
  /**
   * Host-controlled Google Fonts picker access. Scene fonts load independently
   * of this capability so viewers and non-premium editors can render or reuse
   * families already present in the scene. Google Fonts requires
   * `fonts.googleapis.com` in `connect-src` and `fonts.gstatic.com` in
   * `font-src` in the host's Content Security Policy.
   */
  googleFonts?: GoogleFontsConfig;
  showDeprecatedFonts?: boolean;
  wheelZoomsOnDefault?: boolean;
  /**
   * MyOC: whether the user can turn the view. Default true. When false, the
   * view is always upright, whatever sets its rotation, and the rotate view
   * tool, its commands and its keys are gone. The flip of the view stays.
   */
  viewRotationEnabled?: boolean;
  /**
   * MyOC: how the view turns: speed, snaps, twist threshold and the arrow. A
   * missing or not valid value gives its default
   * (`DEFAULT_VIEW_ROTATION_OPTIONS`). A change applies without a remount.
   */
  viewRotationOptions?: Partial<ViewRotationOptions>;
  strokeColorTopPicks?: ColorTuple;
  backgroundColorTopPicks?: ColorTuple;
  renderScrollbars?: boolean;
  viewportStatusFrame?: ViewportStatusFrame | null;
  /**
   * The user being followed on the canvas, if any. Controlled by the host —
   * the editor never sets it; it emits follow/unfollow intents via
   * `onUserFollow` (prop or imperative API).
   */
  userToFollow?: UserToFollow | null;
}

export interface GoogleFontsConfig {
  /** The user's font library, rendered in host order (never sorted). */
  libraryFonts: readonly {
    family: string;
    weights: readonly number[];
    enabled: boolean;
  }[];
  /**
   * Whether the user's plan can apply Google fonts. When `false`, scene Google
   * fonts are shown but unselectable. A library font's own `enabled` flag only
   * governs its "My fonts" row (the host decides).
   */
  canApplyGoogleFonts: boolean;
  /** Lets the host edit a family's weights (e.g. a "More weights…" link). */
  onEditWeights?: (family: string) => void;
  /**
   * Whether a scene Google family missing from the library can be added:
   * `locked` shows a lock and still calls `onAddToLibrary` so the host can
   * show its upgrade prompt, `unavailable` hides the button.
   */
  addToLibrary: "available" | "locked" | "unavailable";
  onAddToLibrary?: (family: string) => void;
  /** Opens the host's font browser. */
  onBrowse?: () => void;
  /** Optional host-rendered action shown below the font list. */
  upgradeAction?: React.ReactNode;
  /**
   * CSS2 base URLs (without query) to load a family's `@font-face` rules from,
   * tried in order; a failing source is skipped for the rest of the session.
   * The fork sets the `family` (`<Family>:wght@<weight>`) and `display`
   * params. Defaults to `https://fonts.googleapis.com/css2`, also for an empty
   * list. All editors on the page share their font loads: of the mounted
   * editors with this function, the one that got it last is used.
   */
  fontCssUrls?: (family: string) => readonly string[];
}

export type SceneData = {
  /** Expects normalized elements; restore imported data before updating the scene. */
  elements?: readonly ExcalidrawElement[] | null;
  appState?: ImportedDataState["appState"];
  collaborators?: Map<SocketId, Collaborator>;
  captureUpdate?: CaptureUpdateActionType;
};

export type ImageOptions = Partial<{
  maxWidthOrHeight: number;
  maxFileSizeBytes: number;
  /** GIF files larger than this are inserted as static images until manually loaded */
  gifAutoDecodeMaxFileSizeBytes: number;
  /** duration of the placeholder-to-full-image crossfade in milliseconds. A
   * large image that a worker decodes has none. */
  placeholderTransitionDuration: number;
  /**
   * MyOC: decode one large image at a time. Default false: then the editor finds
   * the number that keeps a zoom smooth. For a user who still sees freezes.
   */
  decodeOneByOne: boolean;
}>;

export type UIOptions = Partial<{
  dockedSidebarBreakpoint: number;
  tools: {
    image: boolean;
  };
  /**
   * Optionally control the editor form factor and desktop UI mode from the host app.
   * If not provided, we will take care of it internally.
   */
  getFormFactor?: (
    editorWidth: number,
    editorHeight: number,
  ) => EditorInterface["formFactor"];
  /** @deprecated does nothing. Will be removed in 0.15 */
  welcomeScreen?: boolean;
}>;

export type AppProps = Merge<
  ExcalidrawProps,
  {
    UIOptions: UIOptions;
    imageOptions: Required<ImageOptions>;
    detectScroll: boolean;
    handleKeyboardGlobally: boolean;
    isCollaborating: boolean;
    children?: React.ReactNode;
    wheelZoomsOnDefault?: boolean;
    viewRotationEnabled: boolean;
  }
>;

/** A subset of App class properties that we need to use elsewhere
 * in the app, eg Manager. Factored out into a separate type to keep DRY. */
export type AppClassProperties = {
  props: AppProps;
  state: AppState;
  readonly ownerDocument: Document;
  readonly ownerWindow: Window & typeof globalThis;
  renderEnvironment: RenderEnvironment;
  api: App["api"];
  interactiveCanvas: HTMLCanvasElement | null;
  /** static canvas */
  canvas: HTMLCanvasElement;
  focusContainer(): void;
  imageCache: Map<
    FileId,
    {
      image: HTMLImageElement | Promise<HTMLImageElement>;
      /** MyOC: the file that `image` was loaded from. The URL of `image` is
       * revoked after the load, so a worker can only decode this. */
      blob?: Blob;
      mimeType: ValueOf<typeof IMAGE_MIME_TYPES>;
      isPlaceholder?: boolean;
      /** the file of the thumbnail, for a worker */
      thumbnailBlob?: Blob;
      placeholderImage?: HTMLImageElement;
      transitionStart?: number;
      gifDecodeStatus?: "pending" | "success" | "error" | "deferred";
      gif?: ExcalidrawGifCache;
    }
  >;
  imageLoadingProgress: App["imageLoadingProgress"];
  imageLoadingProgressEmitter: App["imageLoadingProgressEmitter"];
  imageStatus: App["imageStatus"];
  imageStatusEmitter: App["imageStatusEmitter"];
  pressImageButton: App["pressImageButton"];
  clickImageButton: App["clickImageButton"];
  followImageButtonPress: App["followImageButtonPress"];
  endImageButtonTouch: App["endImageButtonTouch"];
  imagePlaceholderUpdateEmitter: App["imagePlaceholderUpdateEmitter"];
  canvasLayers: App["canvasLayers"];
  lateImages: App["lateImages"];
  zoomRedraw: App["zoomRedraw"];
  spoilers: App["spoilers"];
  files: BinaryFiles;
  editorInterface: App["editorInterface"];
  scene: App["scene"];
  syncActionResult: App["syncActionResult"];
  reportError: App["reportError"];
  reportErrorToast: App["reportErrorToast"];
  fonts: App["fonts"];
  clipboard: App["clipboard"];
  id: App["id"];
  onInsertElements: App["onInsertElements"];
  viewport: App["viewport"];
  rotate: App["rotate"];
  lastViewportPosition: App["lastViewportPosition"];
  scrollToViewport: App["scrollToViewport"];
  scrollToContent: App["scrollToContent"];
  wheel: App["wheel"];
  addFiles: App["addFiles"];
  scheduleCapture: App["scheduleCapture"];
  scheduleUpdate: App["scheduleUpdate"];
  ensureGifPlaybackLoop: App["ensureGifPlaybackLoop"];
  loadDeferredGif: App["loadDeferredGif"];
  getGifPlaybackFrameIndex: App["getGifPlaybackFrameIndex"];
  setGifPlaybackFrameIndex: App["setGifPlaybackFrameIndex"];
  addElementsFromPaste: App["addElementsFromPaste"];
  togglePenMode: App["togglePenMode"];
  toggleLock: App["toggleLock"];
  openEyeDropper: App["openEyeDropper"];
  setActiveTool: App["setActiveTool"];
  setOpenDialog: App["setOpenDialog"];
  insertEmbeddableElement: App["insertEmbeddableElement"];
  getName: App["getName"];
  dismissLinearEditor: App["dismissLinearEditor"];
  flowchart: App["flowchart"];
  drawShape: App["drawShape"];
  arrowText: App["arrowText"];
  text: App["text"];
  textTool: App["textTool"];
  cursor: App["cursor"];
  bucketFill: App["bucketFill"];
  duplicate: App["duplicate"];
  activeResizeHandle: App["activeResizeHandle"];
  selectionTool: App["selectionTool"];
  wrap: App["wrap"];
  modifiers: App["modifiers"];
  isToolLocked: App["isToolLocked"];
  getEffectiveGridSize: App["getEffectiveGridSize"];
  visibleElements: App["visibleElements"];
  excalidrawContainerValue: App["excalidrawContainerValue"];

  onPointerUpEmitter: App["onPointerUpEmitter"];
  updateEditorAtom: App["updateEditorAtom"];
  onPointerDownEmitter: App["onPointerDownEmitter"];
  onEvent: App["onEvent"];
  onStateChange: App["onStateChange"];

  lastPointerMoveCoords: App["lastPointerMoveCoords"];
  lastPointerMoveEvent: App["lastPointerMoveEvent"];
  bindModeHandler: App["bindModeHandler"];

  emitUserFollowIntent: App["emitUserFollowIntent"];
  requestUnfollow: App["requestUnfollow"];

  setAppState: App["setAppState"];
  setDesktopUIMode: App["setDesktopUIMode"];

  isInteractionEnabled: App["isInteractionEnabled"];
  isNavigationEnabled: App["isNavigationEnabled"];
  isUIControlEnabled: App["isUIControlEnabled"];
};

export type PointerDownState = Readonly<{
  // The first position at which pointerDown happened
  origin: Readonly<{ x: number; y: number }>;
  // Same as "origin" but snapped to the grid, if grid is on
  originInGrid: Readonly<{ x: number; y: number }>;
  // Scrollbar checks
  scrollbars: ReturnType<typeof isOverScrollBars>;
  // The previous pointer position
  lastCoords: { x: number; y: number };
  // original element frozen snapshots so we can access the original
  // element attribute values at time of pointerdown
  originalElements: Map<string, NonDeleted<ExcalidrawElement>>;
  resize: {
    // Handle when resizing, might change during the pointer interaction
    handleType: MaybeTransformHandleType;
    // This is determined on the initial pointer down event
    isResizing: boolean;
    // This is determined on the initial pointer down event
    offset: { x: number; y: number };
    // This is determined on the initial pointer down event
    arrowDirection: "origin" | "end";
    // This is a center point of selected elements determined on the initial pointer down event (for rotation only)
    center: { x: number; y: number };
  };
  hit: {
    // The element the pointer is "hitting", is determined on the initial
    // pointer down event
    element: NonDeleted<ExcalidrawElement> | null;
    // The elements the pointer is "hitting", is determined on the initial
    // pointer down event
    allHitElements: NonDeleted<ExcalidrawElement>[];
    // This is determined on the initial pointer down event
    wasAddedToSelection: boolean;
    // The element an alt-click selects instead: the one below the selected
    // one, cycling through the elements under the pointer (determined on the
    // initial pointer down event)
    cycleTarget: NonDeleted<ExcalidrawElement> | null;
    // Whether selected element(s) were duplicated, might change during the
    // pointer interaction
    hasBeenDuplicated: boolean;
    // The list markers advanced by duplicating the selected element(s)
    // (alt-drag)
    advancedListMarkers: readonly ListMarkerAdvance[];
    // The text whose editing the pointer down ended (alt-pressing it in the
    // text editor), swapped with its duplicate when duplicated, which is
    // then edited on drop
    editedTextId: ExcalidrawTextElement["id"] | null;
    // Whether the pointer is hitting the common bounding box of selected
    // elements, which is useful for discriminating between selecitng
    // the entire selection vs a specific element
    hasHitCommonBoundingBoxOfSelectedElements: boolean;
    // Whether the pointer went down on the selected arrow's label, which
    // makes the gesture a label drag along the arrow rather than a point drag
    arrowLabel: boolean;
  };
  // This is determined on the initial pointer down event to
  // set various interaction modalities
  withCmdOrCtrl: boolean;
  drag: {
    // Might change during the pointer interaction
    hasOccurred: boolean;
    // Might change during the pointer interaction
    offset: { x: number; y: number } | null;
    // by default same as PointerDownState.origin. On alt-duplication, reset
    // to current pointer position at time of duplication.
    origin: { x: number; y: number };
    // The offset from origin (axis-locked with shift) as of the previous
    // pointer move in the crop editor, which moves the image by the change
    lastOffset: { x: number; y: number };
    // explicit flag for specific scenarios such as:
    // - after lasso selection until the next pointer down
    blockDragging: boolean;
  };
  // We need to have these in the state so that we can unsubscribe them
  eventListeners: {
    // It's defined on the initial pointer down event
    onMove: null | ReturnType<typeof throttleRAF>;
    // It's defined on the initial pointer down event
    onUp: null | ((event: PointerEvent) => void);
    // It's defined on the initial pointer down event
    onKeyDown: null | ((event: KeyboardEvent) => void);
    // It's defined on the initial pointer down event
    onKeyUp: null | ((event: KeyboardEvent) => void);
  };
  boxSelection: {
    // If the box selection tool is activated on pointer down
    hasOccurred: boolean;
  };
}>;

export type UnsubscribeCallback = () => void;

export type ExcalidrawMountPayload = {
  excalidrawAPI: ExcalidrawImperativeAPI;
  /*
   *Excalidraw container.
   * should never be null, but just to be safe
   */
  container: HTMLDivElement | null;
};

export type ExcalidrawImperativeAPIEventMap = {
  "editor:mount": [payload: ExcalidrawMountPayload];
  "editor:initialize": [api: ExcalidrawImperativeAPI];
  "editor:unmount": [];
};

export type ExcalidrawCommandCatalogEntry = {
  id: `action:${string}` | `tool:${string}`;
  kind: "action" | "tool";
  label: string;
  icon?: React.ReactNode;
  keywords?: readonly string[];
  shortcut?: string;
};

export interface ExcalidrawImperativeAPI {
  /** Whether the editor has been unmounted and the API is no longer usable. */
  isDestroyed: boolean;
  updateScene: InstanceType<typeof App>["updateScene"];
  applyDeltas: InstanceType<typeof App>["applyDeltas"];
  mutateElement: InstanceType<typeof App>["mutateElement"];
  resetScene: InstanceType<typeof App>["resetScene"];
  getSceneElementsIncludingDeleted: InstanceType<
    typeof App
  >["getSceneElementsIncludingDeleted"];
  getSceneElementsMapIncludingDeleted: InstanceType<
    typeof App
  >["getSceneElementsMapIncludingDeleted"];
  history: {
    clear: InstanceType<typeof App>["resetHistory"];
  };
  /**
   * Selects elements (or their ids — one or many), adds them to or removes
   * them from the selection, or clears it — as the editor does: an element is
   * selected with its group (unless `deep`), a frame and its children aren't
   * selected at the same time, and locked elements are skipped (unless
   * `includeLocked`). Text editing and cropping end, and the link popup of a
   * lone selected element shows. Missing and deleted elements are skipped.
   *
   * By default the change is recorded for undo along with the next undoable
   * change — pass `captureUpdate` as for `updateScene()` otherwise. Like
   * `updateScene()`, it applies on the next render: read it back through
   * `onChange()` or `getAppState()` after that. Works in view mode too, where
   * the selection shows without transform handles.
   */
  selection: Pick<
    InstanceType<typeof App>["selection"],
    "select" | "add" | "remove" | "clear"
  >;
  getSceneElements: InstanceType<typeof App>["getSceneElements"];
  getAppState: () => InstanceType<typeof App>["state"];
  getFiles: () => InstanceType<typeof App>["files"];
  getName: InstanceType<typeof App>["getName"];
  scrollToViewport: InstanceType<typeof App>["scrollToViewport"];
  scrollToContent: InstanceType<typeof App>["scrollToContent"];
  setViewport: InstanceType<typeof App>["viewport"]["setViewport"];
  getViewportOffsets: InstanceType<typeof App>["viewport"]["getOffsets"];
  /**
   * Atomically replaces all transient visual overrides. Values are copied;
   * omitted IDs/fields use document values, except for inherited label offsets.
   * null clears the snapshot.
   * Repaints without document changes, history entries or onChange events;
   * an equivalent snapshot may still repaint (clearing an already clear
   * snapshot does not), so submit only when something changed.
   * Finite opacity is clamped to 0–100; non-finite values reject the snapshot.
   * Unknown/deleted IDs are ignored when rendering. Reset/unmount clears it.
   * Bound labels inherit their container's offset; offsets targeting them are
   * ignored. Label opacity remains independent. Target frame children explicitly.
   * Frame opacity still multiplies child opacity. Decorations follow their owner.
   * Exports and interactive geometry (hit tests, selection, editing) use document
   * values, including while authoring an animation preview in edit mode.
   */
  setElementRenderOverrides: InstanceType<
    typeof App
  >["setElementRenderOverrides"];
  registerAction: (action: Action) => void;
  getCommandCatalog: () => ExcalidrawCommandCatalogEntry[];
  executeCommand: (id: string) => boolean;
  refresh: InstanceType<typeof App>["refresh"];
  setToast: InstanceType<typeof App>["setToast"];
  addFiles: (data: BinaryFileData[]) => void;
  addImagePlaceholder: (fileId: FileId, file: File) => Promise<void>;
  /**
   * Marks (`true`) or unmarks (`false`) a file as a spoiler. A new mark takes
   * the default visibility. Marking a marked file changes nothing. The file
   * does not need to be in the scene yet.
   */
  markFileSpoilered: (fileId: FileId, spoilered: boolean) => void;
  /** Changes one marked file. No effect on an unmarked file. */
  setSpoileredFileVisibility: (
    fileId: FileId,
    visibility: SpoilerVisibility,
  ) => void;
  /**
   * Changes every marked file and the default for new marks. The default
   * changes also when no file is marked. The reset rule (no shown file sets
   * the default to hidden) does not apply to this call.
   */
  setAllSpoileredFilesVisibility: (visibility: SpoilerVisibility) => void;
  /** Returns a copy of the spoilered files map. */
  getSpoileredFiles: () => ReadonlyMap<FileId, SpoilerVisibility>;
  /**
   * MyOC: shows a download button on the images of a file. It hides while the
   * file has a download progress or a download error, and on a covered spoiler.
   */
  setDownloadOffer: (fileId: FileId, offer: ImageDownloadOffer | null) => void;
  setDownloadProgress: (fileId: FileId, progress: number | null) => void;
  setDownloadError: (
    fileId: FileId,
    error: boolean | ImageDownloadErrorStatus | null,
  ) => void;
  setUploadProgress: (
    fileId: FileId,
    progress: number | "pending" | "error" | null,
    status?: Omit<ImageUploadProgressStatus, "progress"> | null,
  ) => void;
  /**
   * Resolves to `false` when no image was inserted, e.g. when
   * `onBeforeInsertFiles` cancelled the insert.
   */
  addImageElementsToScene: (
    imageFiles: { file: File; customData: Record<string, any> }[],
    sceneX: number,
    sceneY: number,
  ) => Promise<boolean>;
  id: string;
  setActiveTool: InstanceType<typeof App>["setActiveTool"];
  setCursor: InstanceType<typeof App>["cursor"]["set"];
  resetCursor: InstanceType<typeof App>["cursor"]["reset"];
  toggleSidebar: InstanceType<typeof App>["toggleSidebar"];
  setDesktopUIMode: InstanceType<typeof App>["setDesktopUIMode"];
  getEditorInterface: () => EditorInterface;
  /**
   * Disables rendering of frames (including element clipping), but currently
   * the frames are still interactive in edit mode. As such, this API should be
   * used in conjunction with view mode (props.viewModeEnabled).
   */
  updateFrameRendering: InstanceType<typeof App>["updateFrameRendering"];
  onChange: (
    callback: (
      elements: readonly ExcalidrawElement[],
      appState: AppState,
      files: BinaryFiles,
    ) => void,
  ) => UnsubscribeCallback;
  onIncrement: (
    callback: (event: DurableIncrement | EphemeralIncrement) => void,
  ) => UnsubscribeCallback;
  onPointerDown: (
    callback: (
      activeTool: AppState["activeTool"],
      pointerDownState: PointerDownState,
      event: React.PointerEvent<HTMLElement>,
    ) => void,
  ) => UnsubscribeCallback;
  onPointerUp: (
    callback: (
      activeTool: AppState["activeTool"],
      pointerDownState: PointerDownState,
      event: PointerEvent,
    ) => void,
  ) => UnsubscribeCallback;
  onScrollChange: (
    callback: (scrollX: number, scrollY: number, zoom: Zoom) => void,
  ) => UnsubscribeCallback;
  onUserFollow: (
    callback: (payload: OnUserFollowedPayload) => void,
  ) => UnsubscribeCallback;
  onStateChange: InstanceType<typeof App>["onStateChange"];
  onEvent: InstanceType<typeof App>["onEvent"];
}

export type FrameNameBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type FrameNameBoundsCache = {
  get: (frameElement: ExcalidrawFrameLikeElement) => FrameNameBounds | null;
  _cache: Map<
    string,
    FrameNameBounds & {
      zoom: AppState["zoom"]["value"];
      viewpointFlip: AppState["viewpointFlip"];
      viewpointRotation: AppState["viewpointRotation"];
      versionNonce: ExcalidrawFrameLikeElement["versionNonce"];
    }
  >;
};

export type KeyboardModifiersObject = {
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
};

export type Primitive =
  | number
  | string
  | boolean
  | bigint
  | symbol
  | null
  | undefined;

export type JSONValue = string | number | boolean | null | object;

export type EmbedsValidationStatus = Map<
  ExcalidrawIframeLikeElement["id"],
  boolean
>;

export type ElementsPendingErasure = Set<ExcalidrawElement["id"]>;

export type PendingExcalidrawElements = NonDeletedExcalidrawElement[];

/** Runtime gridSize value. Null indicates disabled grid. */
export type NullableGridSize =
  | (AppState["gridSize"] & MakeBrand<"NullableGridSize">)
  | null;

export type Offsets = Partial<{
  top: number;
  right: number;
  bottom: number;
  left: number;
}>;

/**
 * Value of the `data-viewport-ui` attribute, marking a DOM node as a UI
 * surface that occludes the canvas. Such nodes are measured by
 * `getViewportOffsets` to compute the default per-side viewport offsets:
 *
 * - `top` / `bottom` — offsets that side by the node's bottom/top edge
 * - `side` — a panel hugging the left or right edge. Which side is not
 *   declared but resolved geometrically: if the node's horizontal center
 *   lies in the left half of the viewport it counts against the left
 *   offset (by its right edge), otherwise against the right offset (by
 *   `viewportWidth - left edge`). Measuring the rendered position instead
 *   of declaring a side means RTL layouts and host-configurable docking
 *   (e.g. sidebar side) are handled for free — but it assumes the surface
 *   actually hugs one edge; don't mark a centered/near-full-width node as
 *   `side` (its midpoint would classify it to one side and the offset
 *   would swallow most of the viewport).
 *
 * The attribute should only be present while the surface is actually
 * rendered — omit it (don't just hide the node) when the surface shouldn't
 * push the viewport around.
 */
export type ViewportUIDock = "top" | "bottom" | "side";

/**
 * Options for `getViewportOffsets` (and the `ui` key of
 * {@link ViewportOffsets}), controlling how offsets are derived from the
 * currently rendered editor UI.
 *
 * NOTE unlike the physical sides of {@link Offsets}, the horizontal values
 * here are logical, i.e. flipped in RTL layouts (`left` refers to the
 * reading-direction start side).
 */
export type ViewportOffsetsOptions = {
  /** padding added to each measured side (default 24) */
  padding?: number;
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  /** final value for the given side, replacing the measured UI size
   * (padding is not added on top) */
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
  /**
   * Reserve space for the given conditionally-rendered surfaces even while
   * they're hidden, so the resulting offsets don't shift when they
   * (dis)appear. Uses the surface's last-measured footprint, falling back
   * to an approximate default if it hasn't been rendered yet. Ignored on
   * phones (where these surfaces never occlude the canvas).
   */
  reserve?: {
    /** styles panel (rendered when a tool or selection is active) */
    stylesPanel?: boolean;
    /** sidebar (e.g. library) */
    sidebar?: boolean;
  };
};

/**
 * Viewport offsets accepted by the `setViewport`-family APIs (`setViewport`,
 * `props.initialState.viewport`), insetting the usable viewport area per
 * side so the target isn't fitted/centered underneath overlaid UI.
 *
 * Two (combinable) ways to specify:
 *
 * - **Static sides** (`top`/`right`/`bottom`/`left`) — absolute pixel
 *   values, used as-is: physical (not flipped in RTL), zoom-independent,
 *   no padding added. Sides not specified default to `0` (unless `ui` is
 *   set, see below).
 *
 * - **`ui`** — derive the offsets from the editor UI (toolbar, styles
 *   panel, sidebar...) as rendered at the time the viewport is set,
 *   equivalent to calling `getViewportOffsets()`. Pass `true` for the
 *   defaults, or options ({@link ViewportOffsetsOptions}) to customize
 *   padding or reserve space for currently-hidden surfaces.
 *
 * When both are given, a static side always wins for that side — it
 * replaces whatever `ui` would yield (including `ui`'s own side overrides,
 * which — unlike the physical static sides — are RTL-relative). The
 * remaining sides fall back to the `ui`-derived values.
 *
 * @example
 * { top: 40 }                              // top 40px, other sides 0
 * { ui: true }                             // measured UI + default padding
 * { ui: { reserve: { stylesPanel: true } } } // + keep space for hidden panel
 * { top: 40, ui: true }                    // top exactly 40px, rest from UI
 */
export type ViewportOffsets = Offsets & {
  ui?: true | ViewportOffsetsOptions;
};

/**
 * Value of the `data-viewport-ui-name` attribute, identifying a
 * conditionally-rendered surface (marked with `data-viewport-ui`) so that
 * it can be measured on its own, and so that `getViewportOffsets` can
 * reserve space for it while it's hidden (see the `reserve` option).
 * Whenever a named surface is rendered, its measured footprint is
 * remembered; reserving uses that remembered footprint, or an approximate
 * default if the surface hasn't been rendered yet.
 */
export type ViewportUIName = "sidebar" | "stylesPanel";
