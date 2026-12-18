/**
 * MyOC: features the fork removed on purpose. `removedFeatures.test.ts`
 * fails when an upstream merge brings one of them back.
 *
 * When you remove a feature, add it here. Do not delete an entry to make a
 * merge pass: keep the removal (see "Fork UI Policy For Upstream Merges" in
 * MyocReadme.MD), or ask feng first.
 */
export const REMOVED_FEATURES = {
  /** files and folders, from the repo root */
  paths: [
    // no scene load or save, no export dialogs
    "packages/excalidraw/actions/actionExport.tsx",
    // no AI features
    "packages/excalidraw/components/MagicButton.tsx",
    "packages/excalidraw/components/ImageExportDialog.tsx",
    "packages/excalidraw/components/JSONExportDialog.tsx",
    "packages/excalidraw/components/OverwriteConfirm",
    "packages/excalidraw/components/FileDropOverlay.tsx",
    "packages/excalidraw/components/ProjectName.tsx",
    "packages/excalidraw/data/index.ts",
    "packages/excalidraw/data/resave.ts",
    "packages/excalidraw/data/encryption.ts",
    // no copy as PNG/SVG, copy text or copy/paste styles
    "packages/excalidraw/actions/actionStyles.ts",
    // no collaboration UI, no share dialog
    "packages/excalidraw/components/UserList.tsx",
    "packages/excalidraw/components/Avatar.tsx",
    "packages/excalidraw/components/live-collaboration",
    "packages/excalidraw/components/ShareableLinkDialog.tsx",
    "packages/excalidraw/actions/actionNavigate.tsx",
    // no minimap, no stats, no theme toggle
    "packages/excalidraw/components/Minimap",
    "packages/excalidraw/components/Stats",
    "packages/excalidraw/actions/actionToggleMinimap.tsx",
    "packages/excalidraw/actions/actionToggleStats.tsx",
    "packages/excalidraw/components/DarkModeToggle.tsx",
    // no analytics
    "packages/excalidraw/analytics.ts",
    // no zen mode, no upstream full toolbar or tool drag
    "packages/excalidraw/actions/actionToggleZenMode.tsx",
    "packages/excalidraw/components/ExitZenModeButton.tsx",
    "packages/excalidraw/components/footer/Footer.tsx",
    "packages/excalidraw/components/App.toolDrag.ts",
    "packages/excalidraw/components/LaserPointerButton.tsx",
    // no internal fallback components
    "packages/excalidraw/components/hoc/withInternalFallback.tsx",
    // no library, Mermaid, AI or command palette
    "packages/excalidraw/data/library.ts",
    "packages/excalidraw/components/LibraryMenu.tsx",
    "packages/excalidraw/components/TTDDialog",
    "packages/excalidraw/components/MermaidToExcalidraw.tsx",
    "packages/excalidraw/components/CommandPalette",
    "packages/excalidraw/data/magic.ts",
    // helpers that only removed features used
    "packages/excalidraw/components/Card.tsx",
    "packages/excalidraw/components/FilledButton.tsx",
    "packages/excalidraw/components/LinkButton.tsx",
    "packages/excalidraw/hooks/useCopiedIndicator.ts",
    // fonts we do not ship (license)
    "packages/excalidraw/fonts/Cascadia",
    "packages/excalidraw/fonts/Liberation",
    "public/Cascadia.woff2",
    "scripts/woff2/assets/LiberationSans-Regular.ttf",
    "scripts/woff2/assets/LiberationSans-Regular-2048.ttf",
    // the demo app is a local test bench only
    "firebase-project",
    "excalidraw-app/collab",
    "excalidraw-app/share",
    "excalidraw-app/data/firebase.ts",
    "excalidraw-app/data/index.ts",
    "excalidraw-app/sentry.ts",
    "excalidraw-app/debugCollaborators.ts",
    "excalidraw-app/CustomStats.tsx",
    "excalidraw-app/ExcalidrawPlusIframeExport.tsx",
    "excalidraw-app/components/ExcalidrawPlusPromoBanner.tsx",
    "excalidraw-app/components/ExportToExcalidrawPlus.tsx",
  ],

  /** names that `packages/excalidraw/index.tsx` must not export */
  exports: ["DefaultSidebar", "LiveCollaborationTrigger", "Stats"],

  /** members of `ActionName` (`actions/types.ts`) */
  actions: [
    "copyAsPng",
    "copyAsSvg",
    "copyText",
    "copyStyles",
    "pasteStyles",
    "stats",
    "minimap",
    "changeProjectName",
    "changeExportBackground",
    "changeExportEmbedScene",
    "changeExportScale",
    "saveToActiveFile",
    "saveFileToDisk",
    "loadScene",
    "changeViewBackgroundColor",
    "goToCollaborator",
    "exportWithDarkMode",
    "toggleTheme",
    "elementStats",
    "zenMode",
  ],

  /** ids of `DEFAULT_BINDINGS` (`keymap.ts`) */
  keymapIds: [
    "action:copyAsPng",
    "action:loadScene",
    "action:saveFileToDisk",
    "action:stats",
    "action:toggleTheme",
    "action:zenMode",
  ],

  /** keys of the default app state (`getDefaultAppState()`) */
  appStateKeys: ["myocSimplifiedMode", "fileHandle", "minimapEnabled", "stats"],

  /** members of `ExcalidrawProps` (`types.ts`) */
  props: [
    "onExport",
    "onThemeChange",
    "renderCustomStats",
    "currentUserControls",
    "zenModeEnabled",
    "myocSimplifiedMode",
  ],

  /** members of `UIOptions` (`types.ts`) */
  uiOptions: ["canvasActions"],

  /** element and tool types */
  toolTypes: ["magicframe"],

  /**
   * keys of `locales/en.json`. A key that ends with "." stands for its whole
   * section.
   */
  localeKeys: [
    "stats.",
    "userList.",
    "roomDialog.",
    "exportDialog.",
    "imageExportDialog.",
    "fileDrop.",
    "overwriteConfirm.",
    "labels.copyAsPng",
    "labels.copyAsSvg",
    "labels.copyText",
    "labels.copyStyles",
    "labels.pasteStyles",
    "labels.minimap",
    "labels.liveCollaboration",
    "labels.toggleTheme",
    "labels.tryExcalidrawPlus",
    "labels.plusFreeTrial",
    "buttons.exitZenMode",
    "buttons.load",
    "buttons.saveAs",
    "buttons.exportImage",
    "toast.copyToClipboardAsPng",
    "toast.copyToClipboardAsSvg",
    "toast.copyStyles",
  ],
} as const;
