# Myoc Excalidraw Release Notes

## IMPORTANT

RUN LOGIN BEFORE DOING ANY RELEASE STUFF

This file documents the release workflow for the Myoc fork of Excalidraw.

It is intended for:

- humans working in this repo
- agents making changes or preparing releases

## Scope

This fork publishes packages under the `@myoc` scope.

Important:

- this repo is released from the workspace root
- do not publish `packages/excalidraw` directly with `yarn publish`
- the root release script exists to build packages in order and keep package versions aligned

## Package Relationships

The main package depends on internal workspace packages:

- `@myoc/common`
- `@myoc/math`
- `@myoc/element`
- `@myoc/excalidraw`

These must stay version-aligned for release.

## Normal Workflow

From the repo root:

```powershell
cd D:\Code\myoc\excalidraw
yarn install
yarn build:packages
```

If both succeed, the workspace is in a releasable state.

## Release Workflow

Always run releases from the repo root:

```powershell
cd D:\Code\myoc\excalidraw
```

Internal/test releases:

```powershell
yarn release --tag=test
```

Rolling internal releases:

```powershell
yarn release --tag=next
```

Stable release:

```powershell
yarn release --tag=latest --version=0.19.519
```

What the root release script does:

- runs install
- clears build output
- builds `common`, `math`, `element`, then `excalidraw`
- updates internal package versions for the release
- publishes packages in dependency order
- restores local dependency declarations after publishing

## Do Not Do This

Do not run this from `packages/excalidraw`:

```powershell
yarn publish
```

Why:

- it skips the monorepo release flow
- it does not align internal package versions correctly
- it can publish `@myoc/excalidraw` while `@myoc/common`, `@myoc/math`, and `@myoc/element` are still on older versions

## Changelog Prompt

During `yarn release --tag=latest`, the script may print:

- `Bad commits: [...]`

For this fork, that is usually not important.

Reason:

- the changelog generator expects upstream-style PR commit messages
- Myoc often uses direct commits without upstream PR numbers

If the release is internal, this warning can usually be ignored.

## npm Scope Requirement

Publishing only works if the logged-in npm user has publish access to the `@myoc` scope.

If publish fails with a registry `404` for `@myoc/excalidraw`, check:

- the npm account is logged in correctly
- the account can publish to `@myoc`
- `@myoc` is the intended scope

## Known Repo Notes

- This fork removes or disables AI-specific behavior. If compile errors appear around `aiEnabled`, prefer removing that dependency instead of restoring upstream AI features.
- The browser example in `examples/with-script-in-browser` should use `@myoc/excalidraw`, not `@excalidraw/excalidraw`.
- Internal workspace dependencies must match the version being released.

## Fork UI Policy For Upstream Merges

Preserve these Myoc UI removals when merging upstream Excalidraw:

- The removed paths, exports, actions, key bindings, app state keys, props, UI options, tool types and locale keys are listed in `packages/excalidraw/tests/removedFeatures.data.ts`. The test `MyOC regression: removed features stay removed` (`removedFeatures.test.ts`) fails when one comes back. When you remove a feature, add it to that data file in the same change. Never delete an entry to make a merge pass. The merge steps are in the `upstream-merge` skill (`.claude/skills/upstream-merge/SKILL.md`).

- Take ordinary upstream editor changes, but keep Myoc's policy removals: AI/generative behavior, Mermaid/TTD, command palette, and built-in library/publishing surfaces should stay unavailable unless intentionally reintroduced.
- These removals can span actions, types, app state, exports, locales, tests, and UI wiring. Do not rely on removing only the visible import or button.
- Keep zen mode unavailable. Do not restore `actionToggleZenMode`, a main-menu/preferences/context-menu toggle, the `Alt+Z` shortcut, or a public `zenModeEnabled` prop. Restored/imported `appState.zenModeEnabled` should stay forced to `false`. `ExitZenModeButton`, the `showExitZenModeBtn` prop and the unused `components/footer/Footer.tsx` are deleted (feng, 2026-12-19).
- No `magicframe` element type (feng, 2026-12-19): it was the AI frame. Keep it out of element types, `TOOL_TYPE`, restore, renderers, collision, snapping and the element package. A stored `magicframe` element (for example pasted from excalidraw.com) becomes a plain `frame` with the same id, name, size and children: `restoreElement` converts it, and so does `Scene.replaceAllElements` (through `migrateMagicFrames` in `packages/element/src/frame.ts`) for elements that skip restore, such as `updateScene` with remote data. `App.updateScene` converts first so the store sees the same elements. Never let a `magicframe` reach a renderer: `drawElement` throws on an unknown type. `ExcalidrawFrameLikeElement` is now only `ExcalidrawFrameElement`.
- Keep omitted right-click context-menu items omitted: `copyAsPng`, `copyAsSvg`, `copyText`, `copyStyles`, and `pasteStyles`.
- These five actions are deleted too (feng, 2026-12-19), with the `action:copyAsPng` binding (Shift+Alt+C), `actionStyles.ts`, `exportCanvas`, `prepareElementsForExport` and `data/index.ts`. Keep `copy`, `cut`, `paste` and `exportToClipboard`.
- Keep the host image context-menu hook working. `imageContextMenuItems` should receive all selected image ids for all-image selections, the clicked image id for grouped or mixed selections, and should render after `cut` / `copy` / `paste` with a divider above the host image items.
- Keep Myoc image layout actions available for multi-image selections: `arrangeElements` and `normaliseElements` should appear in the image right-click context menu and in the selected-element actions island, alongside selection-level Smart Zoom.
- Keep the app example's simple image right-click `Alert ID` item so this behavior is easy to verify manually.
- The demo app (`excalidraw-app/`) is a local-storage test bench only (feng, 2026-12-19). Keep removed: Firebase (`data/firebase*.ts`, `firebase-project/`), collaboration (`collab/`, Portal, `debugCollaborators.ts`), the share dialog and shareable links (`share/`, `data/index.ts`, the `#json=` backend import, the core `ShareableLinkDialog`), Excalidraw+ (promo banner, sidebar promos, export, iframe export and its `/excalidraw-plus-export` route), Sentry, and the env keys and strings they used. The core helpers that only they used are deleted too: `data/encryption.ts`, `compressData` / `decompressData`, `Card`, `FilledButton`, `LinkButton`, `useCopyStatus`.
- Keep the redraw after a zoom spread over several frames (`packages/excalidraw/renderer/zoomRedraw.ts` and `reducedImages.ts`). Upstream regenerates every visible element bitmap in one render, 300 ms after the last zoom step, which freezes a canvas of large images. It is on in every browser, with no exception for a browser or a device (feng, 2026-12-28). Two things differ: the number of workers, and the check outside Chromium. Each device finds its own number (`imageWorkerLimit.ts`): phones and iPads start with 2 and go up to 4, computers start with 3 and go up to 8, and none goes below its start. One more after 80 ms of smooth zoom while images were decoded (short zooms add up), one less, for good, after a frame above 35 ms, at most once in a second (a wheel makes many short zooms), and back to the start when a job fails or never answers while others run. Only steps that move the last drawing count: a draw of the scene takes long too. No browser tells how fast a device is, so there is no rule by memory or cores (feng, 2026-12-29). The number is shared by the editors of the page and never stored: a page that opens again starts at the beginning. `imageOptions.decodeOneByOne` is the switch for a user who still sees freezes: one worker, and no learning. Measured with a new zoom while photos load, on an iPad Air 4: the longest frame was 17 ms with 2 workers, 45 ms with 3 and 79 ms with 4. On an Android phone (CPH2737) it was 20 to 23 ms with each. A job that failed while others ran is tried once more. On phones and iPads, the images that one editor decodes at the same time and the copies that wait to be drawn take at most 240 MB (160 MB on iOS, where two large PNGs at the same time were too much), or it decodes one image; on computers 768 MB. Each editor of a page has these limits for itself. The nearest image is decoded in a worker too: on the main thread, it made a freeze of about 125 ms after a zoom out on that phone, and about 70 ms without it (feng, 2026-12-29). A new element canvas is drawn to another one to finish it early, so that the time counts in the frame (`flush`), but not on Android. Longest frame after a zoom in: on that phone about 160 ms with it and 45 ms without it, on an iPad Air 4 34 ms with it and 204 ms without it (feng, 2026-12-29). Outside Chromium, the first jobs check with a tiny rotated JPEG that a worker applies the EXIF rotation, and no worker is used when that fails three times. Without workers, the originals are drawn over several frames. Drawing new images without a worker was measured on an iPad (feng, 2026-12-28) and is not worth it: 40 ms for a photo of 12 megapixels, and a frame has 12. Firefox decodes only one image at a time, however many workers there are, so new images turn sharp later there than in Chromium. The reduced copies are made in the way that matches Chromium. On an iPad and in Firefox they are closer to the photo than the original that the browser itself scales, at every size that was measured (feng, 2026-12-28). Copies of twice the size are closer still below about 250 px, but take four times the memory. Its hooks are `zoomRedraw` in the render config, `getElementCanvasStatus` and `canSnapElement` in `renderElement.ts`, `prepare` in `staticScene.ts`, the `blob` that `updateImageCache` puts in the `imageCache` entry (without it, no image goes to a worker), and the zoom center that every caller of `resetShouldCacheIgnoreZoomDebounced` passes. A pinch ends when a finger lifts or the fingers rest, not after 80 ms without a step: on a board of 350 images, a step takes longer in a turned view, and each pause made up to 2,000 new element canvases in one zoom in and out. An export must never set `zoomRedraw`. A large image that this editor never drew shows its placeholder until a worker has decoded it, also after a pan. Edited, duplicated or restored images draw at once, else the placeholder would flash. A large image that has a thumbnail shows it until then, and has no cross-fade: each frame of that drew the original, so a board of large photos froze for half a second or more when it opened (feng, 2026-12-29).
- Keep the late loading of originals (`App.lateImages.ts`; feng, 2026-12-29). The browser keeps the bytes of each `<img>`: 200 photos of 2.4 MB took about 450 MB. So the original of a photo loads only when it is on or near the screen and larger than its thumbnail (`addImagePlaceholder`). Until then its `imageCache` entry stays `isPlaceholder`, also for the whole session, and it can become a placeholder again at any time. Rules:
  - Code that needs the original must check `isPlaceholder`, or read the file. The size of an inserted image comes from the original.
  - With the `mediumImages` prop (feng, 2026-12-30), a medium copy of the host takes the place of the original while its `maxSide` is enough on screen. Its `imageCache` entry is not `isPlaceholder`, so the pixel size of `image` can be that of the copy. Code that needs the size or the bytes of the original reads the file. The crop editor, exports and copies always use the original. The WebGL renderer asks for it too, in place of its own smaller copy.
  - A JPEG always waits. Another file waits only when its thumbnail is not a JPEG: it can be transparent, and the JPEG thumbnail that the host makes in Safari has a white background. GIF and SVG never wait.
  - After a loss of memory (`reload`), the thumbnails come back at once, and the originals after a delay that grows with each loss.
  - Nothing loads in a fast pan. Tried and rejected: with loads, the slowest 5% of the frames took twice as long, and the photos were not sharp sooner on a slow device.
  - Above `MAX_ORIGINAL_BYTES`, originals that are far from the view give way to their thumbnails, with their bitmaps: without that, most of the memory stayed. Chromium takes about 4 ms to clean up each of them, many in one frame: up to 0.56 s in a tour of 200 photos with a limit of 300 MB, and up to 0.78 s with 150 MB. So only iPhones and iPads have the lower limit. The version before had one such frame of 0.65 s in the same tour. To let go of only 8 at a time was tried: the frames were fewer, but longer.
  - A thumbnail is drawn directly on the scene. With a bitmap at the size on screen, a pan on a slow device was up to three times slower.
- Keep the zoom and the pan that move the last drawing instead of drawing each step (feng, 2026-12-27; `renderer/canvasLayers.ts`, `overview.ts`, `viewMatrix.ts`). Three layers lie in the static canvas wrapper: the ground (`ground.ts`: background color, dots, grid), the overview (a small picture of the board for the edges of a zoom out) and the scene (`canvas.static`, with no background). Rules:
  - `_renderStaticScene` calls `CanvasLayers.update` first and draws only when it returns true. Never draw the scene canvas outside of it.
  - When upstream adds something that the static canvas shows, decide in `StaticCanvas.tsx` if it is content (`hasSameContent`), another reason to draw (`hasSameFrame`), or part of the ground (`Ground` and `GROUND_CONFIG_KEYS`). A caller of `imagePlaceholderUpdateEmitter` passes `"frame"` or `"sharpness"` when the picture of no element changed.
  - Each pan by hand (hand tool, space, middle and right button, wheel, trackpad, scrollbars) passes `isPanStep` to `viewport.translate` or `panBy`. Code that moves the view once must not: it has to draw at once. While the pointer is down, a pan ends only after `PAN_HELD_DELAYS`: a draw between slow steps makes a slow device slower. A pan does not set `shouldCacheIgnoreZoom`, which would stop the image workers and stretch the elements.
  - Code that reads the color of the canvas uses `CanvasLayers.getColorAt`, because the scene has no background.
  - The dots move on each step. Dots that grow with the picture, and blank edges, were tried and rejected. The line grid is drawn at 1x during a zoom or a pan, and at full resolution when it ends: more pixels for each step make a phone stutter.
  - In a turned view, draw only what is on the screen (`createViewportBoxTest`), not all that is in the upright box around it. That box also has the corners, where the user sees nothing: 144 photos in place of 104 on the test board.
  - No step may show a picture that is cut off at the edge of the old view (feng, 2026-12-28). When the view leaves the last drawing and the overview cannot fill the edges (it is not made yet, out of date, too small, or lacks an element there that the scene can show), the scene is drawn again. A drawing in the middle of a zoom or a pan shows more than the view (`GROWTH`, `ZOOM_OUT_GROWTH`) on a canvas of the same size, so it is a bit softer and takes no more memory. At rest the drawing is the view. Never move a drawing further than what it really shows. Known limit: on a board with thousands of shapes that were never drawn, such a drawing makes their bitmaps in one frame, which is one long frame in the middle of the zoom instead of at its end. While the overview can fill the edges, a draw for another reason (e.g. a GIF frame) stays the size of the view, so it stays sharp. A large image that was never shown is a placeholder in the overview and on the scene.
  - Run `yarn test:zoom` after a change to any of this. It compares the pictures in Chromium, or in Firefox with `--browser firefox`. Only an iPad, an iPhone or a Mac shows what WebKit does.
- Buttons on images (feng, 2026-12-30): the download button (`setDownloadOffer`) and "Load Large GIF" are one component, `components/ImageButtons.tsx`. Add a new button on an image there, and nowhere else, so that all look the same. `imageButtonsLayout.ts` places them: in the bottom right corner of the part of the image that shows (also in a frame), never on top of each other (the front image keeps its corner, the ones behind it move up), never outside their image, and never in the strips of the toolbars (`getToolbarStrips`), or in the height that the host needs at the bottom (prop `hostBottomInset`). The properties panel on the left has no strip: a corner behind it hides its button too. A narrow image shows only the icon, a tiny one no button. On a touch screen each button is 44 px, larger than its pill. `yarn test:image-buttons` checks in a browser that nothing covers a button. The canvas gets each press on a button (`pressImageButton`), so that a pinch, a pan or a long press can start there, and only a tap runs it (`handleCanvasPointerUp`). Do not trust that the browser moves a finger to the canvas: the button passes on what it still gets (`followImageButtonPress`), and a click or a touch end ends a press that had no pointer up (feng found dead taps on staging, 2027-01-01). Never stop the pointer events of a button: the second finger of a pinch then moves the image. A button is always on its image, also on a rotated one or in a turned view, and does not show while the image is cropped or when one opaque element covers all of it.
- Keep the limit on the canvases of the elements (`packages/element/src/elementCanvasCache.ts`). Upstream keeps one canvas for each element for as long as the element exists: 200 photos of 800 x 600 took 1.6 GB on the screen of an iPad at 100%, and WebKit then gives no more canvases, so photos disappear and the editor crashed. Rules:
  - Above `ELEMENT_CANVASES_MAX_BYTES` (128 MB on iOS and Android, else 512 MB), a canvas that is off screen shrinks to a stand-in of at most 128 px, the least recently drawn first. Its `zoomValue` is 0, so `ZoomRedraw` treats it as a bitmap of another zoom level: it shows stretched until a worker has decoded the photo. The large canvas is freed 100 ms after the copy (`FREE_DELAY`): freed at once, Safari stops for half a second (515 ms on an iPad Air 4, 25 ms with the delay; feng, 2026-12-29). What waits comes on top of the limit, and is never more than half the limit: above it, the oldest are freed at once, also when Safari then stops. The overview uses the stand-ins too. A canvas that the last draw used never shrinks (`startDraw`). An editor that closes frees its canvases at once (`release`).
  - The images on screen share the limit too on iOS and Android (`getPixelCap`): those that need the most get fewer pixels when all together need more. Without that, a board of overlapping images took 561 MB at its peak (measured in Chromium with iPad settings), and 199 MB with it (2026-12-29). An image keeps its canvas during a pan, so it can stay a bit soft until the next zoom.
  - GIFs (feng, 2026-12-29: small ones stay in memory, large ones get a few frames at a time, those off the screen pause, and nothing gets blurry). Before, each frame of each GIF was a canvas of its own, and one file of 46 MB ended the page on an iPad.
    - `packages/element/src/gifFrames.ts` has one limit for all frames of the page: 96 MB on iOS and Android, 512 MB on computers. It counts the frames in the page, those on their way, and the pictures in the workers. Only an export may go above it, because it has to show the right frame.
    - A GIF on screen gets the frame that shows and the next one or two. It keeps all its frames when they fit in a quarter of the limit and there is room. When a frame is late, the GIF plays slower. When not all fit, as many as possible play, the selected one first and then the small ones. The others stand still. What a GIF gets depends only on what is on screen, never on what is loaded: else two plans undo each other for ever. Frames of GIFs out of view go first.
    - `gif.frames` has a place for each frame, and only those in memory are set. Never expect a frame to be there: ask with `gifFrames.show` or `gifFrames.read`.
    - GIFs out of view do not step and do not draw.
    - Between two frames, a GIF that plays costs nothing (feng, 2026-12-31): `App.gif.ts` sleeps until the first frame is due, and steps all that are due then in one animation frame. Whatever changes when a frame is due must call `ensureLoop` or `schedule`; `onGifFrame` does it for a late frame. The time of a frame counts from when the last one was due, not from when it showed, else a GIF plays up to a tenth too slow. `mayPlay` is the one place that decides whether GIFs may play.
    - `gifDecoder.ts` finds the frames in the file, reads it in parts of 1 MB and puts the frames together. The Rust crate `gif` unpacks each one (`packages/element/gif-wasm`, built into `src/gifWasm.ts` by `yarn --cwd packages/element build:gif-wasm`). `@discourse/gif`, the decoder before, uses the same crate but gives all frames at once. It stays as a dev dependency: a test compares the pixels with it.
    - `ImageDecoder` of the browser is faster for large frames, but it needs the whole file in memory. So it is not used.
    - `yarn test:gif-memory` measures the memory in Chromium, also of another checkout (`--root`) and of your own GIF (`--file`).
  - WebKit can empty all canvases and `ImageBitmap`s with no error, e.g. when other apps or tabs need the memory. feng saw it on an iPad: photos were gone until a reload. The board must stay visible with little memory too (feng, 2026-12-29). `renderer/pictureLoss.ts`, shared by the editors of the page, keeps a small picture that nothing else uses. When that one is empty, all are, and each editor draws everything again at once. The frames of GIFs load again, and their still image shows until then. While the new pictures are empty too, the next repair waits 0.5 s to 5 s. A large image first shows its preview: at most 128 px, made by the worker that decoded it, and kept as pixels in normal memory (64 KB), which a loss does not touch. The sharp pictures follow at once after the first loss, and after 2 to 15 s when losses follow each other. An image without a preview never waits. The limit of the canvases and the bytes of the decodes halve each time, down to 32 MB and 48 MB, and one image is decoded at a time, until the page closes. They stay as they are when the loss shows on the way back from the background, because it does not mean a lack of memory. `components/App.lostPictures.ts` looks every 2 s, every 0.3 s for a minute after a loss, and when the page is visible again: only on iOS, and never in the background. When only the picture of an image is empty, just that image is drawn again, but not during a gesture. It can be transparent, so again after 5 s, 10 s and so on. The host counts losses with `onPicturesLost`: losses that follow each other within a minute are one, and `isReturn` marks a loss that showed on the way back from the background. In the background, iOS and Android keep only what the screen shows; with several editors on a page, that is what the last draw of one of them showed. Measured in Chromium with iPad settings, 60 photos and all canvases emptied every 3 s: photos were blank for 7% of the time, and for 87% when the editor only looked after a change of the canvas.
  - `invalidate` must not free the canvas: a function that computes bounds can call it (through `ShapeCache`) while that canvas is drawn.
  - Free a canvas that is not used any more with `freeCanvas`. WebKit counts it until the garbage collector runs.
  - One image gets at most 8 megapixels on iOS and Android (`IMAGE_CANVAS_MAX_PIXELS`), so that four of them on screen stay within the limit. To draw a large photo directly from the image was measured: later draws are as fast as from a canvas, but the first one decodes the photo on the main thread (about 70 ms for 12 megapixels), and it is not known how often WebKit decodes again.
  - A draw that fails must not throw out of `renderStaticScene` or `renderNewElementScene`: they run in React effects, where an error removes the whole app. An export still throws.
  - Run `yarn test:canvas-memory` after a change to any of this. It moves over a board of 200 photos in Chromium with the screen of an iPad and reports the size of all canvases.
- The MyOC toolbar is the only toolbar (feng, 2026-12-18): the `myocSimplifiedMode` app state and upstream's full toolbar (shape buttons on the main toolbar, freedraw popover, lock button) are removed, on desktop and mobile. Keep them out when upstream changes `Toolbar.tsx` or `MobileToolbar.tsx`. Tool lists live in `MYOC_MAIN_TOOL_TYPES` and `MYOC_EXTRA_TOOL_TYPES` (`Tools.tsx`); the command catalog lists only those tools. Upstream's drag-a-tool-out-of-the-toolbar (`App.toolDrag.ts`) is removed: it only worked from a main-toolbar sticky note button.
- Preserve the MyOC toolbar shape after upstream toolbar merges:
  - main toolbar tools are hand, rotate view, selection/lasso selector, freedraw, text, stroke eyedropper, image, and eraser
  - draw-to-shape belongs in the more-tools menu above rectangle, diamond, ellipse, arrow, and line
  - after line come sticky note, frame, embed and bucket fill; the laser stays out of the menu (its code stays) until floref handles it for collaboration
  - the image tool stays on the main toolbar (upstream moved it into the more-tools menu)
  - snap-to-objects remains a top-level magnet button to the right of the more-tools menu
  - lock active tool belongs in the more-tools menu
  - smart zoom remains visible in the lower-left controls
  - mobile bottom toolbar controls should stay anchored to the left screen inset, not centered in the viewport
- Preserve Myoc view-mode controls: `viewModeOnly` must force view mode and hide/disable the view-mode toggle, mobile view mode must not add a separate top-right pencil edit button, and the existing lower-left view-mode toggle should show the pencil icon while currently in view mode. Pasting or dropping images while in view mode should be allowed for non-`viewModeOnly` editors by default by leaving view mode and inserting the image; hosts can opt into rejection via `viewModeImageInsertBehavior="reject"` and handle `onViewModeImageInsertRejected`.
- Preserve the MyOC desktop UI size preference in Main Menu → Preferences: show the explicitly MyOC-labelled Full/Compact selector on desktop only, persist it under `excalidraw.desktopUIMode`, and leave tablet and phone layouts automatic. Keep its layout update immediate when changed.
- Preserve Myoc shortcut policy:
  - number keys `1` through `0`, including shifted number combinations, are reserved for Myoc/Floref and must not select drawing tools or trigger zoom-to-fit actions
  - `P` selects pen/freedraw
  - Keep the `V` shortcut visible on the selection/lasso popover in compact desktop mode, matching other desktop toolbar shortcuts; phone controls must continue to hide keyboard-only hints.
  - `X` selects draw-to-shape without Shift
  - `B` must not activate bucket/background fill
  - `K` must not activate laser
  - `I` opens the stroke eyedropper
  - `Shift+I` opens the background eyedropper
  - `Shift+G` must not open the background eyedropper
  - `Alt+S` toggles snap-to-objects
  - `Q` toggles lock active tool
  - with no selection, plain left/right arrows cycle through individual images with Smart Zoom in spatial reading order (top-to-bottom, then left-to-right), regardless of grouping
  - `wheelZoomsOnDefault` should make plain mousewheel zoom by default, including while the eyedropper is active. It is implemented as the default of upstream's input-device preference: `resolveInputDevice("auto", wheelZoomsOnDefault)` is `"mouse"`, upstream's wheel code is used unchanged, and a Mouse/Trackpad choice in Preferences overrides it. Shift+wheel pans horizontally as upstream does.
  - every action with a key is a keymap binding (`DEFAULT_BINDINGS` in `keymap.ts`), so users can rebind it: when upstream adds a `keyTest`, add a binding with the key test's state conditions as its `guard` (e.g. `action:toggleWrap` `W`, `action:autoResize` `Alt+W`) and read labels from the keymap, not hard-coded keys. A default Alt+letter combo matches by letter, and by physical key where Alt yields a non-Latin character (macOS)
  - the zoom menu and other upstream key labels show the user keymap; no number-key labels (e.g. upstream's `Shift+0` / `Shift+1`)
  - save to the active file has no key (Ctrl+S is left to the host), also while editing text
- Nothing replaces the scene (feng, 2026-12-18; myoc-moe/excalidraw#29). Keep removed: scene loading by file drop (a dropped `.excalidraw` file changes nothing, with or without Shift, and is reported to `onError` as `unsupportedFileType`; a PNG/SVG with an embedded scene inserts as a plain image), the file-drop overlay (`FileDropOverlay`, its "Drop to replace content" UI, the `fileDrop.*` strings in every locale and the "Content replaced" toast), the `launchQueue` consumer and `loadFileToCanvas`, and Load scene (`actionLoadScene`, `MainMenu.DefaultItems.LoadScene`, `WelcomeScreen.Center.MenuItemLoadScene`, the `action:loadScene` binding Mod+O, `UIOptions.canvasActions.loadScene`). When upstream changes `handleAppOnDrop`, the overlay, Load scene or the launch queue, keep them out; only `loadFromBlob` stays, as a read-only helper. Also keep removed: `loadFromJSON`, `fileSave`, `getFileHandle`, `Blob.handle`, the `fileHandle` of parsed data transfer items and `AppState.fileHandle` (nothing reads them). A future import is the host's job (a new canvas from a file), not the editor's.
- No default main menu and no file export UI (feng, 2026-12-19). Keep removed: the fallback `DefaultMainMenu` in `LayerUI.tsx`; the `MainMenu.DefaultItems` `SaveToActiveFile`, `Export`, `SaveAsImage`, `Socials`, `LiveCollaborationTrigger`, `ChangeCanvasBackground` and `ToggleTheme`; `JSONExportDialog`, `ImageExportDialog`, `OverwriteConfirmDialog`, `ProjectName`; the actions in `actionExport.tsx` and `changeViewBackgroundColor`; the `action:saveFileToDisk` binding (Mod+Shift+S) and the Mod+Shift+E image export key; the `onExport` prop; the `export`, `saveAsImage`, `saveToActiveFile` and `changeViewBackgroundColor` canvas actions. Keep the `MainMenu` component and its `Help`, `SearchMenu` and `Preferences` items for hosts. Keep `exportScene`, the `exportTo*` wrappers and the export app-state keys (`exportScale`, `exportBackground`, `exportEmbedScene`, `exportWithDarkMode`).
- No analytics (feng, 2026-12-19). Keep removed: `analytics.ts`, every `trackEvent(...)` call, the `trackEvent` field of actions and its type, the action tracker in `actions/manager.tsx`, `window.sa_event` / `gtag` / `fathom` types, the demo app's Simple Analytics script and the `VITE_APP_ENABLE_TRACKING` flag. When upstream adds an action, drop its `trackEvent` field. `packages/excalidraw/vite-env.d.ts` declares only the env keys that the packages read.
- No collaboration UI in the editor (feng, 2026-12-19): the host draws presence. Keep removed: `UserList`, `Avatar`, `LiveCollaborationTrigger` (component, export, `MainMenu` and `WelcomeScreen.Center` items), `actionGoToCollaborator`, the `currentUserControls` prop, the `collaborators` `uiLayout` item, and the laser button shown while collaborating. The more-tools trigger shows and highlights the active laser the same way in and out of collaboration: do not bring back `isCollaborating` checks in `Toolbar.tsx`. Keep remote cursors, `appState.collaborators`, `userToFollow`, `onUserFollow`, `onPointerUpdate`, `isCollaborating` and follow mode.
- No Excalidraw-branded links (feng, 2026-12-19): the Brave text-measure error keeps its first two lines and has no docs, GitHub or Discord links; the help dialog has no docs, blog or GitHub header; `link.excalidraw.com` is not in the default embed allowlist (`packages/element/src/embeddable.ts`).
- No minimap, no stats panel and no theme toggle (feng, 2026-12-19). Keep removed: `components/Minimap/` (with its worker chunks), `actionToggleMinimap`, `appState.minimapEnabled`, `ui={{ disabled: { minimap } }}` (`UIConfig` has only `enabled`), the minimap gesture `viewport.beginGesture`; `components/Stats/` (`Collapsible` moved to `components/`), `actionToggleStats` (`Alt+/`), `appState.stats`, `STATS_PANELS`, the `renderCustomStats` prop, the `Stats` export, the `stats` `uiLayout` item and viewport side panel; `actionToggleTheme` (`Shift+Alt+D`), the `onThemeChange` prop and `UIOptions.canvasActions`. Their Preferences and context-menu items are gone too. The default UI keeps the zoom menu; the reduced UI (`ui={{ enabled: { zoom: true } }}`) keeps the zoom buttons. Keep the `theme` prop and `appState.theme`.
- Public exports (feng, 2026-12-19): `DefaultSidebar`, `LiveCollaborationTrigger` and `Stats` are not exported. The editor still renders its own default sidebar. Keep the `Footer` export: hosts and the demo app put content in its outlet. Keep `packages/utils`: the element package and tests import it.
- No Cascadia Code and no Liberation Sans font files (feng, 2026-12-19): their licenses (Microsoft font terms, GPLv2 with font exception) are not ones we ship. Keep removed: `fonts/Cascadia/`, `fonts/Liberation/`, `public/Cascadia.woff2`, the Cascadia `registerFont` in `index-node.ts`, and the Liberation TTFs and fallback merge in `scripts/woff2/`. Keep `FONT_FAMILY.Cascadia` (3) and `FONT_FAMILY["Liberation Sans"]` (9) and their metadata (with `local: true`), registered in `Fonts.init` with no faces, so old elements restore, measure and draw with the generic fallback (`monospace`, `sans-serif`). When upstream changes these fonts, do not bring the files back. Tests: `fonts/removedFonts.test.ts`.
- License files (feng, 2026-12-19): each published package (`common`, `element`, `excalidraw`, `math`, `utils`) has a copy of the root `LICENSE`. `packages/excalidraw/THIRD-PARTY-NOTICES.md` (in its `files`) lists every bundled font and vendored code or WebAssembly with copyright, license and source. When a merge adds, removes or updates a font, a wasm module or vendored code, update that file.
- Image files are Blobs (feng, 2026-12-26). `BinaryFileData` has the bytes in `blob` or in `dataURL`; `addFiles`, paste and `initialData` take both, and the editor keeps `blob` (`toBlobFile` in `addMissingFiles`). When upstream adds code that reads `file.dataURL`, use `getBinaryFileBlob(file)`, or `toSerializableFile(file)` for JSON (`packages/element/src/binaryFile.ts`). Rules that are easy to break:
  - An object URL lives only during one image load: `createImageSource` makes it, and `release` revokes it when the load ends. Never store one in a file record or in JSON.
  - An SVG is shown from a `data:` URL: Chromium taints a canvas that draws an SVG with `foreignObject` from an object URL, and then no export works. The record keeps the original SVG; `getDisplayBlob` normalises it for display and for SVG export.
  - A keyboard copy runs at keydown and reads the Blobs in the background (`readSerializableFile`). Only a `copy` or `cut` event needs its data at once: there `toSerializableFile` reads with a synchronous request, which blocks the page (10 photos took over a second before this split). The JSON keeps `dataURL`, so older versions can paste it.
  - A host can give Blobs of stored files, which cannot be read after the file is deleted, moved or replaced. It then sets the `rereadFile` prop. A copy, an image that loads and a GIF that is decoded later ask it for the bytes again; a host export uses `getReadableFiles`. An image whose bytes are gone is left out.
  - A newer copy stops an older one that still reads its images (`supersedePendingCopy`), and a paste uses a copy that the clipboard does not have yet (`getPendingCopy`). A copy in another app or tab during that time is not seen.
  - A host with a Content-Security-Policy must allow `blob:` in `img-src` and `connect-src`.
  - Tests: `tests/imageBlobs.test.tsx`.
- Image status icons (`renderImageStatusOverlays`) are drawn above all elements, so they are clipped against the opaque images and solid shapes on top of their image. The hit test in `App.tsx` (`isImageOverlayOccludedAtPoint`) uses the same shapes: a covered icon takes no clicks.
- Experimental WebGL renderer (feng, 2026-12-30): the `renderer` prop, `"canvas"` by default. `"webgl"` draws the static scene in a canvas of its own (`renderer/webgl/`, made by `createSceneBackend`); the ground, the interactive canvas and all exports stay Canvas 2D. Rules:
  - When upstream changes what `drawElement`, `renderSceneElements` or the clip of a frame draws, check the WebGL renderer too: it takes shapes and texts from `renderElement`, and draws images, frames, links and dots itself.
  - It loads the files of images in its own workers, so `AppLateImages` does nothing while it is on. Never add a load of an original in an `<img>` for it.
  - With the `mediumImages` prop, it takes the medium copy of the host in place of a copy of its own, which needs the whole photo in memory once. Only a size above `maxSide` comes from the original.
  - On iOS, stability comes before speed: one photo in memory at a time, workers that end after 3 photos, and shorter limits. With more, Safari ended the page. Do not raise these numbers without runs on an iPad.
  - An image with no picture shows the blur of its ThumbHash, and the grey box with the icon only without one (feng, 2026-12-30). The blurs are in textures of their own (`hashTextures.ts`), 4 MB for 900 images, and stay when pictures have to go.
  - A hidden spoiler (`cover`) draws nothing but its blur, or the plain color, in each frame, and never waits for a picture. All hidden images share the pictures of the icon and the button, which keep their size and stay level. Never put the cover or the button in a picture for each element: they flashed at each zoom (feng, 2026-12-30).
  - State behind an object that stays the same (hidden files, overrides, erased elements, embeds) must be compared for each element in `sync`.
  - A phone or an iPad that takes the context away has too little memory for all pictures together (`lossGuard.ts`). From then on, the limits for the textures of images and GIFs are half as high until the page closes (so are the atlas on Android and the frames of GIFs on iOS, down to what one GIF of 1920 x 1080 needs), and large pictures wait 3 s. After a second loss within 2 minutes, Canvas 2D draws. Before, everything came back at once: on an iPad with 331 images, the context was lost again after 27 s, and Safari ended the page 2 s later (feng, 2026-12-30). A loss in the background does not count.
  - A texture of an image up to 256 px has mipmaps only while some element shows it smaller than it is (`needsMipmaps`). The graphics driver took 0.2 to 0.5 MB for each texture with mipmaps, also for one of 64 px (Intel Arc, 2026-12-31). In floref with 300 photos, all of Chrome took 881 MB without them and 1013 MB with them (middle of 5 runs). Tried and rejected there: fewer px for the images around a view at rest (saves about as much, but the next pan shows soft images), and uploads in one piece (no difference).
  - GIFs have textures only in the view, with no more px than the screen needs, and a limit for all of them. On iOS, their frames in memory have half of the limit of Canvas 2D (`gifFrames.limitTo`).
  - It must draw nothing at rest, and must not decide on two sizes of a texture that take turns.
  - It falls back to Canvas 2D (and calls `onRendererFallback`) without WebGL2, `OffscreenCanvas` or workers (a Content-Security-Policy needs `blob:` in `worker-src`), and when a lost context does not come back.
  - `updatePromptly` (`reactUtils.ts`) shows a gesture one frame earlier, only while an editor with this renderer is open.
  - Tests: `tests/webglRenderer.test.tsx`.
  - Nothing may change for a host that leaves it off (feng, 2026-12-30). With it, two fingers move the content exactly as far as they go, from the state before each step (`updateMultiTouchGesture`). With Canvas 2D the code of upstream stays: it multiplies the pan by 2, to make up for the first of two events that gets lost before a render. Test: `rotateView.test.tsx`.
- Host error callback (feng, 2026-12-19): every error the editor shows to the user goes through `App.reportError` / `App.reportErrorToast` with a stable `ExcalidrawErrorCode` (exported from `index.tsx`, listed in `types.ts`). With the `onError` prop the host gets `{ code, message, error? }` and the editor shows no error dialog or error toast of its own; without it the editor behaves as before. A dropped file that is not an image reports `unsupportedFileType` (only to `onError`). When an upstream merge adds a new `errorMessage`, error toast or `window.alert`, route it through `reportError` with a new code. Tests: `tests/onError.test.tsx`.
- Keep Excalidraw's app-level end-to-end encryption shield and tooltip out of the Myoc UI.
- Preserve Myoc alignment behavior: the shared Stacking editor preference defaults off, so left/right/top/bottom alignment compacts selected groups without bounding-box overlap using the Arrange gap; enabling Stacking restores exact-edge overlap, while center alignment remains unchanged.
- Library, Mermaid and AI stay out of upstream additions too: e.g. the drop handler has no library import, and Mermaid build plumbing (lazy chunk caching) is not kept in the app.
- Keep the host pre-insert hook `onBeforeInsertFiles`: every editor insert of image files (OS file drop, paste of image files, image data or image URLs, the image tool, paste of copied image elements, a library insert through `onInsertElements`, and `addImageElementsToScene`) prepares the files first (compression or SVG normalization, then `generateIdForFile`, once per file in `prepareImageFile`), then awaits the hook with the final ids, then creates the placeholders (`insertImages`). `false` or a rejection cancels the whole gesture: no element, no file, no undo entry; the image tool resets to the selection tool, and `addImageElementsToScene` resolves to `false`. The hook runs after the view-mode check, and an image paste or drop in view mode leaves view mode only after the hook allows it (`shouldInsertImageInViewMode` checks, `leaveViewModeForInsert` exits), so a cancel keeps view mode. Pasted and library elements call it at the callers (`addElementsAfterInsertCheck`), not inside `addElementsFromPasteOrLibrary`, and only when they hold an image; the scene position is read before the await. A full scene load does not call it. Without the prop, inserts work as before.
- Keep the insert of many images in steps (`insertImages`, `startInsertedImages` and `finishInsertedImages` in `App.tsx`; feng, 2026-12-30). Upstream prepares and loads all files at once, and the images show when the last one is ready. Rules:
  - The files are prepared one after the other. Then all images go in at once, with their files and their final size and place, as one undo step that is complete (`flushSync`) before anything else changes them. So an undo at any time takes back the whole insert, and a host has the bytes of each element that it gets.
  - Each file is loaded once, and the load starts before the elements are in the scene: a draw also loads what is missing (`scheduleImageRefresh`). A second load would take the original for its own thumbnail (`placeholderImage`), and the overview of the board would decode all originals in one block.
  - The bitmap of a placeholder goes when its file loads. Else the image does not count as new, and the main thread decodes it, not a worker.
  - The `thumbHash` comes last, one image after the other. Only that goes into the store snapshot, not the whole element, which can be in the middle of a drag or moved with the arrow keys. The elements keep their object, so they keep their bitmap. An undo during the load and then a redo leaves the images without a `thumbHash`, and brings back one that could not be loaded.
- Image paste and drop keep working in view mode (see `viewModeImageInsertBehavior`): the paste listener is attached in view mode too, and the drop handler is attached whenever the editor is interactive, filtering to images in view mode.
- Exports: the object-style `exportToCanvas` / `exportToBlob` / `exportToSvg` stay exported from `@myoc/excalidraw` and `@myoc/utils` as deprecated wrappers over upstream's `exportScene` (`scene/exportLegacy.ts`). `spoileredFileIds` is an `exportScene` config option. `getDimensions` only sets the scale. The default canvas background is transparent, so exports paint no background unless one is set.
- No code from strings (`new Function`, `eval`) in the font module, `packages/excalidraw/subset/woff2/woff2-bindings.ts`: the host blocks that with its Content-Security-Policy. Then Google fonts take the metrics of another font, and an SVG export on the main thread embeds the whole font, both without an error on screen. Upstream's file uses `new Function`: keep ours in a merge. Test: `subset/woff2/woff2-loader.test.ts`.
- Viewpoint flip and rotation (`appState.viewpointFlip`, `appState.viewpointRotation`): when upstream adds code that positions DOM over the canvas, pans by pointer deltas, fits or reveals something, or picks a resize cursor, apply the view through the view transform helpers in `packages/common/src/viewTransform.ts` and `getViewpointAwareResizeCursor` in `App.cursor.ts`. Use `viewport.panBy` for a pan by a screen vector, `viewportVectorToSceneVector` for another pointer delta, `getViewOrientationCSS` for DOM that turns with the canvas, `sceneBoundsToViewportBox` for DOM that stays level and for "is it in the view", and `viewportBoxToSceneBounds` for culling. Never write a flip sign, a sine or a cosine at the call site. The scroll is that of the upright view, and side insets are sides of the screen: convert them with `getUprightOffsets` in `viewport.ts`. The view flips, then turns, after an element's own rotation; an inverse does the opposite order.
- Rotate view (`components/App.rotate.ts`, tests in `tests/rotateView.test.tsx`): the tool `rotateView` (binding `tool:rotateView`, no default key), Shift+Space and drag, and the two-finger twist turn the view. They work in view mode too. Keep these when upstream changes the space key, the pinch or the pan. The numbers are `DEFAULT_VIEW_ROTATION_OPTIONS` there. A press on the canvas ends an animated turn at its target first (`rotate.finishAnimation`), so that nothing is drawn while the view turns. For the host:
  - `setViewport({ target, fit: "contain", viewpoint: { rotation, flip } })` restores a saved view. `target` is then the upright view box, as `getVisibleSceneBounds` returns it, and `rotation` is `appState.viewpointRotation` (radians, clockwise).
  - The prop `viewRotationEnabled` (default true) switches all of this off: the view is then always upright (`App.getDerivedStateFromProps`), and Shift+Space pans.
  - The prop `viewRotationOptions` changes how it feels, for example from a user setting. Each field is optional: `dragSpeed` (0.5 degrees per px), `lockStep` (15 degrees, also for the turn actions and in the hint), `snapRange` (5 degrees, 0 = no snap at right angles), `twistThreshold` (25 px), `showIndicator` (true), `indicatorFadeDuration` (500 ms). A value that is not valid gives its default. `DEFAULT_VIEW_ROTATION_OPTIONS` is exported.
  - `executeCommand` with `action:rotateViewLeft`, `action:rotateViewRight` (next lock step) and `action:resetViewRotation`. They have no key: `isCommand` lists them in the command catalog.
  - The CSS variable `--view-rotation-indicator-bottom`, on `.excalidraw`, sets how far the indicator is from the bottom. Default 1.25rem, on phones 6.5rem.
- Level drawing in a turned view: new shapes, text, sticky notes and the selection box are level on screen: give what upstream adds the angle `getLevelAngle(appState)`, lay it out as if it had none, then move it with `turnBoxAbout` (`packages/element/src/bounds.ts`). Images, frames, elbow arrows, arrow labels, embeds, charts and flowchart nodes keep the axes of the canvas. Use `getElementOrientation` for the corner of an element with its own angle. Tests: `tests/levelDrawing.test.tsx`, `tests/levelText.test.tsx`.
- Label tests that protect fork-specific toolbar or shortcut behavior with `MyOC regression:` so future upstream merges do not mistake them for generic upstream expectations.

Merge validation rules:

- Do not treat a conflict-free tree as mergeable by itself. Whole-file resolutions in central contracts like `packages/excalidraw/types.ts`, `packages/excalidraw/components/App.tsx`, `packages/excalidraw/index.tsx`, `packages/excalidraw/appState.ts`, and element types can silently combine callers from one branch with contracts from the other.
- Before choosing upstream or fork behavior for disputed symbols, verify ownership with history, for example `git log -S<symbol>` plus ancestry checks. Myoc-owned image placeholder/compression behavior, including `thumbHash` / blur / smooth-blur APIs from commit `9ab00a057`, should be preserved unless proven obsolete.
- Upstream now splits `App.tsx` into `App.*.ts` modules (clipboard, pan, wheel, selectionTool, text, textTool, …). A merge conflict where upstream's side of an `App.tsx` hunk is empty usually means the code moved: port the fork's diff of that hunk (base → fork) into the module instead of keeping the old code in `App.tsx`.
- Before committing or publishing a merge, run `yarn workspace @myoc/excalidraw gen:types`. This validates the package declarations at `dist/types/excalidraw/index.d.ts`; if it fails, the checkout is not safe for future builds even if existing published consumers are unaffected.

## Before Finishing a Release

Check:

```powershell
yarn build:packages
```

If `yarn.lock` was regenerated or had previous merge conflicts, make sure it is staged before committing:

```powershell
git add yarn.lock
```

## Quick Checklist

- run commands from repo root
- use `yarn install`
- use `yarn build:packages`
- use `yarn release --tag=test|next|latest`
- do not use direct `yarn publish` in `packages/excalidraw`
- keep all `@myoc/*` package versions aligned
- ignore `Bad commits` unless changelog quality matters for the release

## Google Fonts

- Font ids are `google:<Family>@<weight>`; no suffix means 400. Use `parseGoogleFontId` / `formatGoogleFontId` (exported from `@myoc/excalidraw`) instead of slicing the id. Each (family, weight) is registered as its own internal CSS family (`Montserrat`, `Montserrat@700`), so rendering, measurement and export need no weight property. CSS2 requests use `wght@<weight>`.
- `GoogleFontsConfig.fontCssUrls?: (family) => readonly string[]` returns CSS2 base URLs (no query) tried in order, e.g. a relay first and `https://fonts.googleapis.com/css2` second. The fork sets `family` and `display`. A source that fails (CSS request, or its faces fail to load) is skipped for the rest of the session. Absent, the Google CSS2 URL is used. Font loads are shared by all editors on the page: the sources that were added last are used (an empty list means the Google CSS2 URL, not the sources of another editor), an editor without `fontCssUrls` changes nothing, and an unmount removes only the sources of that editor. Test: `tests/googleFontSources.test.tsx`.
- `parseGoogleFontFaceCss` is exported so a host (e.g. an offline download queue) parses `@font-face` CSS identically.
- The font popover is fed by `GoogleFontsConfig.libraryFonts` (rendered in host order). Sections: In this scene, My fonts, Built-in, then a "Browse Google Fonts…" row (`onBrowse`) with a prompt when the library is empty. A scene Google family missing from the library gets an "Add to library" button per `addToLibrary` (`available` / `locked` still calls `onAddToLibrary` / `unavailable` hides it). With `googleFonts` set, scene Google fonts are unselectable (and skipped by keyboard nav) only when `canApplyGoogleFonts` is `false`; a library font's `enabled: false` only disables its "My fonts" row, the host decides. Non-400 weights show as `<Family> <weight>`. The popover never removes fonts. `canBrowse` and `loadCatalog` were removed.
- The text style panel shows a Weight row under Font (`FontWeightPicker`, desktop and compact bar) when the selected text, or the current item font, is a Google font whose library entry has more than one weight. It lists only the library's weights (Thin…Black, numeric fallback), each rendered in its weight, and applies `google:<Family>@<weight>` through `actionChangeFontFamily`, so it is undoable. Mixed weights of one family show the row with no active weight. Picking another family from the popover keeps the current weight when that family has it added, else the picked entry's weight (Regular, or the lowest). "More weights…" calls `GoogleFontsConfig.onEditWeights(family)`; the row is hidden for built-in fonts and fonts not in the library.

## Dot grid

- A dot grid shows behind the scene, with the floref lander's values by default: a dot every 20 scene units, and a bold dot every 5th step (100 units) drawn on top, as the lander stacks its two gradients. The dots are aligned to scene 0,0 and move and zoom with the canvas; their radius stays in screen px (1.2, bold 1.5: the middle of the lander's 1.1-1.3 and 1.4-1.6 px gradient edges).
- The host controls it with `dotGrid?: { enabled?: boolean; strength?: number; style?: DotGridStyleInput }`. Defaults: `enabled: true`, `strength: 1`. `strength` multiplies the alpha of the dot colors (clamped to 0-1, 0 draws nothing).
- `style` is a `Partial<DotGridStyle>` (`spacing`, `boldEvery` (0 = no bold dots), `radius`, `boldRadius`, `color`, `boldColor`) or a function `(theme) => Partial<DotGridStyle>`. A host keeps its values in one function (e.g. a definition it shares with its website) and changes them with no fork release. Keep the function stable (not inline): a new function renders the canvas again; a style object is compared by value. Unset fields use `DEFAULT_DOT_GRID_STYLE`.
- Colors carry their alpha. Without a style color the fork reads the CSS vars `--color-dot-grid` and `--color-dot-grid-bold` on `.excalidraw` (Light `rgba(28, 30, 32, 0.12)` / `0.2`, Dark `rgba(241, 238, 232, 0.09)` / `0.16`, the lander's values).
- A layer of dots does not show when its step × zoom is less than 6 screen px, so when zoomed far out only the bold dots stay.
- The dots are CSS, a repeated `radial-gradient` with the transform of the view, and the background color is CSS too (feng, 2026-12-29; `renderer/dotGrid.ts` and `ground.ts`). Never draw them on a canvas: a canvas of the size of the view took about 90 MB on a 1440 x 900 view at 2x. The line grid still needs one, which exists only while it shows. The tiles have a whole number of device pixels, because a browser can round them, and the dots would drift from the scene. At a high zoom each dot is an image of its own, because a browser can keep a picture of a large tile. The eyedropper gives the background color on a dot. In a turned view the dots have a layer of their own (`will-change: transform`). Without it, Safari paints them at an angle on each step of a zoom: 17 frames a second on an iPad Air 4, with any board, and 58 with it. Without dots it is 60 (feng, 2026-12-29). A ready-made image as the tile was as slow. The element with the dots covers the upright box around the view and up to 66 px more, and starts in steps of 64 px, so that most steps of a pan change only its transform. A layer costs memory: at 45 degrees it is about 1720 x 1720 px for a 1440 x 900 view, up to 47 MB at 2x. So an upright view, which does not need it, has none.
- The interactive canvas has 1 x 1 px while it is empty (feng, 2026-12-31; `renderAtNeededSize` in `renderer/interactiveScene.ts`). At the full size, Chrome keeps up to 3 copies of it, about 22 MB each in a window of 1589 x 922 at pixel ratio 2. React sets only its CSS size. Never read the size of the view from `canvas.width` there: use `appState.width` and `appState.height`. A new way to draw on it must be in the list of `watchInk`, or the canvas stays small and the drawing does not show.
- `StaticCanvas` and `InteractiveCanvas` set their canvas to 0 x 0 px when they unmount (feng, 2026-12-31). A host can hold on to a closed editor, for example through its API, and Chrome kept 112 MB of canvases of it in a window of 1589 x 922 at pixel ratio 2. Do it in a `useEffect` cleanup, not in `componentWillUnmount` of the editor: React also calls that when a Suspense boundary only hides the editor, and the drawing would then stay blank.
- On iPads and iPhones, the dots of a turned view are hidden while the view zooms or turns (`updateDots` in `ground.ts`). Each step gives their layer another size, and so a new picture: about 60 of them in one gesture, up to 34 MB each on an iPad Air 4. Safari then emptied all pictures of the page, on a board of 22 images too, and not without the dots (feng, 2026-12-30). A move with one finger only moves the layer and keeps the dots. Two fingers nearly always zoom a little too, so the dots go away then.
- The dots do not show while the Excalidraw line grid shows (`gridModeEnabled`), and they never go into an export.

## Selection style

This list is the one place for the variables and their defaults (`theme.scss` only points here).

- The local selection border reads these CSS variables from the same element as `--color-selection`, in the same computed-style read (`getSelectionColorAndStyle` in `renderer/helpers.ts`). All sizes are in screen px, a number with or without `px`:
  - `--color-selection-width`: outline width. Default `1`.
  - `--color-selection-offset`: gap between the element box and the inner edge of the outline. Default: none, so the outline stays centred on the old padding (4, 0 for images). It has no upper limit.
  - `--color-selection-ring`: colour of a ring in the gap. Default: none. Any value that `CSS.supports("color", value)` takes (e.g. `oklch(...)`, `color-mix(...)`, `rgb(r g b / a)`); where `CSS.supports` does not exist, any non-empty value.
  - `--color-selection-ring-width`: ring width from the element box outward. Default `0` (no ring).
  - `--color-selection-fill`: fill of the box that a drag on empty space draws. Default: none, so the box keeps the old faint blue. It takes the same values as the ring colour and is drawn as given, with no dark mode filter, so set it for each theme.
- A missing or not valid value gives its default, so with none set the border looks as before. A ring needs both a colour and a width above 0.
- The ring is stroked first, then the outline, with the element's angle. The style applies only to this client's solid border of each selected element (images included). Locked elements, remote collaborators' dashed selections, an active embeddable, the cropping element, group boxes, the dashed multi-selection box, transform handles, crop handles and the lasso keep the old look.
- Transform handles do not move with `--color-selection-offset`: they stay on the old margin. Keep the offset small (the app uses 2px) so that the handles still sit across the outline.
