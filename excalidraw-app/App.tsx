import {
  Excalidraw,
  CaptureUpdateAction,
  useEditorInterface,
  ExcalidrawAPIProvider,
  useExcalidrawAPI,
} from "@excalidraw/excalidraw";
import { getDefaultAppState } from "@excalidraw/excalidraw/appState";
import {
  getEffectiveEditorPreferences,
  type ResolvedEditorPreferences,
} from "@excalidraw/excalidraw/editorPreferences";
import {
  APP_NAME,
  EVENT,
  debounce,
  isTestEnv,
  preventUnload,
  resolvablePromise,
  isDevEnv,
} from "@excalidraw/common";
import polyfill from "@excalidraw/excalidraw/polyfill";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  loadFromBlob,
  resizeImageFile,
} from "@excalidraw/excalidraw/data/blob";
import { t } from "@excalidraw/excalidraw/i18n";

import { isElementLink } from "@excalidraw/element";
import {
  restoreAppState,
  restoreElements,
} from "@excalidraw/excalidraw/data/restore";
import { newElementWith } from "@excalidraw/element";
import { isInitializedImageElement } from "@excalidraw/element";

import type { RestoredDataState } from "@excalidraw/excalidraw/data/restore";
import type {
  FileId,
  OrderedExcalidrawElement,
} from "@excalidraw/element/types";
import type {
  AppState,
  BinaryFiles,
  EditorPreferences,
  ExcalidrawInitialDataState,
  ImageContextMenuItem,
} from "@excalidraw/excalidraw/types";
import type { ResolutionType } from "@excalidraw/common/utility-types";
import type { ResolvablePromise } from "@excalidraw/common/utils";

import { Provider, useAtomValue, appJotaiStore } from "./app-jotai";
import { STORAGE_KEYS, SYNC_BROWSER_TABS_TIMEOUT } from "./app_constants";
import { AppFooter } from "./components/AppFooter";
import { AppMainMenu } from "./components/AppMainMenu";
import { AppWelcomeScreen } from "./components/AppWelcomeScreen";
import { TopErrorBoundary } from "./components/TopErrorBoundary";

import { updateStaleImageStatuses } from "./data/FileManager";
import { importFromLocalStorage } from "./data/localStorage";

import { LocalData, localStorageQuotaExceededAtom } from "./data/LocalData";
import { isBrowserStorageStateNewer } from "./data/tabSync";
import { useHandleAppTheme } from "./useHandleAppTheme";
import { getPreferredLanguage } from "./app-language/language-detector";
import { useAppLangCode } from "./app-language/language-state";
import DebugCanvas, {
  debugRenderer,
  isVisualDebuggerEnabled,
  loadSavedDebugState,
} from "./components/DebugCanvas";
import { EditorPreferencesDialog } from "./components/EditorPreferencesDialog";

import "./index.scss";

polyfill();

window.EXCALIDRAW_THROTTLE_RENDER = true;

let isSelfEmbedding = false;

if (window.self !== window.top) {
  try {
    const parentUrl = new URL(document.referrer);
    const currentUrl = new URL(window.location.href);
    if (parentUrl.origin === currentUrl.origin) {
      isSelfEmbedding = true;
    }
  } catch (error) {
    // ignore
  }
}

const initializeScene = async (): Promise<{
  scene: ExcalidrawInitialDataState | null;
}> => {
  const externalUrlMatch = window.location.hash.match(/^#url=(.*)$/);

  const localDataState = importFromLocalStorage();

  const scene: Omit<
    RestoredDataState,
    // we're not storing files in the scene database/localStorage, and instead
    // fetch them async from a different store
    "files"
  > = {
    elements: restoreElements(localDataState?.elements, null, {
      repairBindings: true,
      deleteInvisibleElements: true,
    }),
    appState: restoreAppState(localDataState?.appState, null),
  };

  if (externalUrlMatch) {
    window.history.replaceState({}, APP_NAME, window.location.origin);

    const url = externalUrlMatch[1];
    try {
      const request = await fetch(window.decodeURIComponent(url));
      const data = await loadFromBlob(await request.blob(), null, null);
      if (
        !scene.elements.length ||
        window.confirm(t("alerts.loadSceneOverridePrompt"))
      ) {
        return { scene: data };
      }
    } catch (error: any) {
      return {
        scene: {
          appState: {
            errorMessage: t("alerts.invalidSceneUrl"),
          },
        },
      };
    }
  }

  return { scene };
};

const getDefaultEditorPreferences = (): ResolvedEditorPreferences =>
  getEffectiveEditorPreferences(getDefaultAppState());

const isViewModeOnlyEnabled = () => {
  const value = new URLSearchParams(window.location.search).get("viewModeOnly");

  return value !== null && value !== "false";
};

const mergeEditorPreferences = (
  current: ResolvedEditorPreferences,
  next: EditorPreferences,
): ResolvedEditorPreferences => ({
  smartZoom: {
    ...current.smartZoom,
    ...next.smartZoom,
  },
  align: {
    ...current.align,
    ...next.align,
  },
  arrange: {
    ...current.arrange,
    ...next.arrange,
  },
  normalise: {
    ...current.normalise,
    ...next.normalise,
  },
});

const ExcalidrawWrapper = () => {
  const excalidrawAPI = useExcalidrawAPI();

  const { editorTheme } = useHandleAppTheme();

  const [langCode, setLangCode] = useAppLangCode();

  const editorInterface = useEditorInterface();
  const [editorPreferences, setEditorPreferences] =
    useState<ResolvedEditorPreferences>(getDefaultEditorPreferences);
  const [isEditorPreferencesDialogOpen, setIsEditorPreferencesDialogOpen] =
    useState(false);

  // initial state
  // ---------------------------------------------------------------------------

  const initialStatePromiseRef = useRef<{
    promise: ResolvablePromise<ExcalidrawInitialDataState | null>;
  }>({ promise: null! });
  if (!initialStatePromiseRef.current.promise) {
    initialStatePromiseRef.current.promise =
      resolvablePromise<ExcalidrawInitialDataState | null>();
  }

  const debugCanvasRef = useRef<HTMLCanvasElement>(null);

  const [, forceRefresh] = useState(false);

  useEffect(() => {
    if (isDevEnv()) {
      const debugState = loadSavedDebugState();

      if (debugState.enabled && !window.visualDebug) {
        window.visualDebug = {
          data: [],
        };
      } else {
        delete window.visualDebug;
      }
      forceRefresh((prev) => !prev);
    }
  }, [excalidrawAPI]);

  useEffect(() => {
    if (!isDevEnv() || !excalidrawAPI) {
      return;
    }

    const getDebugImageFileId = () => {
      const selectedElementIds = excalidrawAPI.getAppState().selectedElementIds;
      const elements = excalidrawAPI.getSceneElements();
      const selectedImage = elements.find((element) => {
        return (
          selectedElementIds[element.id] && isInitializedImageElement(element)
        );
      });
      if (selectedImage && isInitializedImageElement(selectedImage)) {
        return selectedImage.fileId;
      }

      const image = elements.find(isInitializedImageElement);

      if (!image) {
        console.warn(
          "myocImageStatusDebug: add or select an image before testing image status overlays.",
        );
        return null;
      }

      return image.fileId;
    };

    window.myocImageStatusDebug = {
      downstream: (progress = 0.35) => {
        const fileId = getDebugImageFileId();
        if (fileId) {
          excalidrawAPI.setDownloadProgress(fileId, progress);
        }
        return fileId;
      },
      upstream: (progress = 0.65) => {
        const fileId = getDebugImageFileId();
        if (fileId) {
          excalidrawAPI.setUploadProgress(fileId, progress, {
            onClick: (clickedFileId) => {
              excalidrawAPI.setToast({
                message: `Clicked upload status for ${clickedFileId}`,
              });
            },
          });
        }
        return fileId;
      },
      pending: () => {
        const fileId = getDebugImageFileId();
        if (fileId) {
          excalidrawAPI.setUploadProgress(fileId, "pending");
        }
        return fileId;
      },
      failed: () => {
        const fileId = getDebugImageFileId();
        if (fileId) {
          excalidrawAPI.setUploadProgress(fileId, "error");
        }
        return fileId;
      },
      error: (text: string | null) => {
        const fileId = getDebugImageFileId();
        if (fileId) {
          if (!text) {
            excalidrawAPI.setDownloadError(fileId, null);
          } else {
            excalidrawAPI.setDownloadError(fileId, {
              text,
              onClick: (clickedFileId) => {
                excalidrawAPI.setToast({
                  message: `Clicked error status for ${clickedFileId}`,
                });
              },
            });
          }
        }
        return fileId;
      },
      clear: () => {
        const fileId = getDebugImageFileId();
        if (fileId) {
          excalidrawAPI.setDownloadProgress(fileId, null);
          excalidrawAPI.setUploadProgress(fileId, null);
          excalidrawAPI.setDownloadError(fileId, null);
        }
        return fileId;
      },
    };

    return () => {
      delete window.myocImageStatusDebug;
    };
  }, [excalidrawAPI]);

  // ---------------------------------------------------------------------------
  // Hoisted loadImages
  // ---------------------------------------------------------------------------
  const loadImages = useCallback(
    (data: ResolutionType<typeof initializeScene>, isInitialLoad = false) => {
      if (!data.scene || !excalidrawAPI || !isInitialLoad) {
        return;
      }

      const fileIds =
        data.scene.elements?.reduce((acc, element) => {
          if (isInitializedImageElement(element)) {
            return acc.concat(element.fileId);
          }
          return acc;
        }, [] as FileId[]) || [];

      if (fileIds.length) {
        LocalData.fileStorage
          .getFiles(fileIds)
          .then(async ({ loadedFiles, erroredFiles }) => {
            if (loadedFiles.length) {
              excalidrawAPI.addFiles(loadedFiles);
            }
            updateStaleImageStatuses({
              excalidrawAPI,
              loadedFiles,
              erroredFiles,
              elements: excalidrawAPI.getSceneElementsIncludingDeleted(),
            });
          });
      }
      // on fresh load, clear unused files from IDB (from previous
      // session)
      LocalData.fileStorage.clearObsoleteFiles({
        currentFileIds: fileIds,
      });
    },
    [excalidrawAPI],
  );

  useEffect(() => {
    if (!excalidrawAPI) {
      return;
    }

    initializeScene().then(async (data) => {
      loadImages(data, /* isInitialLoad */ true);
      initialStatePromiseRef.current.promise.resolve(data.scene);
    });

    const onHashChange = async (event: HashChangeEvent) => {
      event.preventDefault();
      excalidrawAPI.updateScene({ appState: { isLoading: true } });

      initializeScene().then((data) => {
        loadImages(data);
        if (data.scene) {
          const scene = data.scene;

          excalidrawAPI.updateScene({
            elements: restoreElements(scene?.elements, null, {
              repairBindings: true,
            }),
            appState: restoreAppState(scene?.appState, null),
            captureUpdate: CaptureUpdateAction.IMMEDIATELY,
          });
        }
      });
    };

    const syncData = debounce(() => {
      if (isTestEnv()) {
        return;
      }
      if (!document.hidden) {
        // don't sync if local state is newer or identical to browser state
        if (isBrowserStorageStateNewer(STORAGE_KEYS.VERSION_DATA_STATE)) {
          const localDataState = importFromLocalStorage();
          setLangCode(getPreferredLanguage());
          excalidrawAPI.updateScene({
            ...localDataState,
            // a text edit goes on through the sync: its editor takes the
            // synced text, or closes if the text is gone
            appState: localDataState?.appState && {
              ...localDataState.appState,
              editingTextElement:
                excalidrawAPI.getAppState().editingTextElement,
            },
            captureUpdate: CaptureUpdateAction.NEVER,
          });
        }

        if (isBrowserStorageStateNewer(STORAGE_KEYS.VERSION_FILES)) {
          const elements = excalidrawAPI.getSceneElementsIncludingDeleted();
          const currFiles = excalidrawAPI.getFiles();
          const fileIds =
            elements?.reduce((acc, element) => {
              if (
                isInitializedImageElement(element) &&
                // only load and update images that aren't already loaded
                !currFiles[element.fileId]
              ) {
                return acc.concat(element.fileId);
              }
              return acc;
            }, [] as FileId[]) || [];
          if (fileIds.length) {
            LocalData.fileStorage
              .getFiles(fileIds)
              .then(({ loadedFiles, erroredFiles }) => {
                if (loadedFiles.length) {
                  excalidrawAPI.addFiles(loadedFiles);
                }
                updateStaleImageStatuses({
                  excalidrawAPI,
                  loadedFiles,
                  erroredFiles,
                  elements: excalidrawAPI.getSceneElementsIncludingDeleted(),
                });
              });
          }
        }
      }
    }, SYNC_BROWSER_TABS_TIMEOUT);

    const onUnload = () => {
      LocalData.flushSave();
    };

    const visibilityChange = (event: FocusEvent | Event) => {
      if (event.type === EVENT.BLUR || document.hidden) {
        LocalData.flushSave();
      }
      if (
        event.type === EVENT.VISIBILITY_CHANGE ||
        event.type === EVENT.FOCUS
      ) {
        syncData();
      }
    };

    window.addEventListener(EVENT.HASHCHANGE, onHashChange, false);
    window.addEventListener(EVENT.UNLOAD, onUnload, false);
    window.addEventListener(EVENT.BLUR, visibilityChange, false);
    document.addEventListener(EVENT.VISIBILITY_CHANGE, visibilityChange, false);
    window.addEventListener(EVENT.FOCUS, visibilityChange, false);
    return () => {
      window.removeEventListener(EVENT.HASHCHANGE, onHashChange, false);
      window.removeEventListener(EVENT.UNLOAD, onUnload, false);
      window.removeEventListener(EVENT.BLUR, visibilityChange, false);
      window.removeEventListener(EVENT.FOCUS, visibilityChange, false);
      document.removeEventListener(
        EVENT.VISIBILITY_CHANGE,
        visibilityChange,
        false,
      );
    };
  }, [excalidrawAPI, setLangCode, loadImages]);

  useEffect(() => {
    const unloadHandler = (event: BeforeUnloadEvent) => {
      LocalData.flushSave();

      if (
        excalidrawAPI &&
        LocalData.fileStorage.shouldPreventUnload(
          excalidrawAPI.getSceneElements(),
        )
      ) {
        if (import.meta.env.VITE_APP_DISABLE_PREVENT_UNLOAD !== "true") {
          preventUnload(event);
        } else {
          console.warn(
            "preventing unload disabled (VITE_APP_DISABLE_PREVENT_UNLOAD)",
          );
        }
      }
    };
    window.addEventListener(EVENT.BEFORE_UNLOAD, unloadHandler);
    return () => {
      window.removeEventListener(EVENT.BEFORE_UNLOAD, unloadHandler);
    };
  }, [excalidrawAPI]);

  const onChange = (
    elements: readonly OrderedExcalidrawElement[],
    appState: AppState,
    files: BinaryFiles,
  ) => {
    // this check is redundant, but since this is a hot path, it's best
    // not to evaludate the nested expression every time
    if (!LocalData.isSavePaused()) {
      LocalData.save(elements, appState, files, () => {
        if (excalidrawAPI) {
          let didChange = false;

          const elements = excalidrawAPI
            .getSceneElementsIncludingDeleted()
            .map((element) => {
              if (
                LocalData.fileStorage.shouldUpdateImageElementStatus(element)
              ) {
                const newElement = newElementWith(element, { status: "saved" });
                if (newElement !== element) {
                  didChange = true;
                }
                return newElement;
              }
              return element;
            });

          if (didChange) {
            excalidrawAPI.updateScene({
              elements,
              captureUpdate: CaptureUpdateAction.NEVER,
            });
          }
        }
      });
    }

    // Render the debug scene if the debug canvas is available
    if (debugCanvasRef.current && excalidrawAPI) {
      debugRenderer(
        debugCanvasRef.current,
        appState,
        elements,
        window.devicePixelRatio,
      );
    }
  };

  const localStorageQuotaExceeded = useAtomValue(localStorageQuotaExceededAtom);

  const updateEditorPreferences = useCallback((next: EditorPreferences) => {
    setEditorPreferences((current) => mergeEditorPreferences(current, next));
  }, []);
  const onEditorPreferencesDialogOpen = useCallback(() => {
    setIsEditorPreferencesDialogOpen(true);
  }, []);
  const onEditorPreferencesDialogClose = useCallback(() => {
    setIsEditorPreferencesDialogOpen(false);
  }, []);

  // browsers generally prevent infinite self-embedding, there are
  // cases where it still happens, and while we disallow self-embedding
  // by not whitelisting our own origin, this serves as an additional guard
  if (isSelfEmbedding) {
    return (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          textAlign: "center",
          height: "100%",
        }}
      >
        <h1>I'm not a pretzel!</h1>
      </div>
    );
  }

  const getActionsForImageIds = (
    ids: readonly string[],
  ): ImageContextMenuItem[] => {
    const items: ImageContextMenuItem[] = [
      {
        label: "Alert ID",
        key: "alert-id",
        onSelect: () => {
          alert(`Image ID: ${ids.join(", ")}`);
        },
      },
    ];

    if (!excalidrawAPI) {
      return items;
    }

    // Demo only: a host app owns the spoiler flag. This item marks or unmarks
    // the files of the selected images in this tab.
    const idSet = new Set(ids);
    const fileIds = new Set(
      excalidrawAPI
        .getSceneElements()
        .flatMap((element) =>
          idSet.has(element.id) && isInitializedImageElement(element)
            ? [element.fileId]
            : [],
        ),
    );
    if (fileIds.size === 0) {
      return items;
    }
    const spoileredFiles = excalidrawAPI.getSpoileredFiles();
    const allMarked = [...fileIds].every((fileId) =>
      spoileredFiles.has(fileId),
    );
    items.push({
      label: allMarked ? "Unmark spoiler" : "Mark as spoiler",
      key: "toggle-spoiler-mark",
      onSelect: () => {
        for (const fileId of fileIds) {
          excalidrawAPI.markFileSpoilered(fileId, !allMarked);
        }
      },
    });

    return items;
  };

  return (
    <div style={{ height: "100%" }} className="excalidraw-app">
      <Excalidraw
        imageContextMenuItems={getActionsForImageIds}
        showDropEventDebugAlert
        // to try it out: `?renderer=webgl`
        renderer={
          new URLSearchParams(window.location.search).get("renderer") ===
          "webgl"
            ? "webgl"
            : "canvas"
        }
        wheelZoomsOnDefault
        compressImageFile={resizeImageFile}
        onChange={onChange}
        editorPreferences={editorPreferences}
        onEditorPreferencesChange={updateEditorPreferences}
        initialData={initialStatePromiseRef.current.promise}
        langCode={langCode}
        detectScroll={false}
        handleKeyboardGlobally={true}
        autoFocus={true}
        viewModeOnly={isViewModeOnlyEnabled()}
        theme={editorTheme}
        onLinkOpen={(element, event) => {
          if (element.link && isElementLink(element.link)) {
            event.preventDefault();
            excalidrawAPI?.setViewport({
              target: element.link,
              fit: "scale-down",
              animation: true,
            });
          }
        }}
      >
        {!excalidrawAPI?.getAppState().hideMainMenus && (
          <AppMainMenu
            onEditorPreferencesDialogOpen={onEditorPreferencesDialogOpen}
            refresh={() => forceRefresh((prev) => !prev)}
          />
        )}
        <AppWelcomeScreen />
        <AppFooter onChange={() => excalidrawAPI?.refresh()} />
        {localStorageQuotaExceeded && (
          <div className="alert alert--danger">
            {t("alerts.localStorageQuotaExceeded")}
          </div>
        )}
        {isEditorPreferencesDialogOpen && (
          <EditorPreferencesDialog
            editorPreferences={editorPreferences}
            editorInterface={editorInterface}
            onChange={updateEditorPreferences}
            onDesktopUIModeChange={(mode) =>
              excalidrawAPI?.setDesktopUIMode(mode)
            }
            onClose={onEditorPreferencesDialogClose}
          />
        )}

        {isVisualDebuggerEnabled() && excalidrawAPI && (
          <DebugCanvas
            appState={excalidrawAPI.getAppState()}
            scale={window.devicePixelRatio}
            ref={debugCanvasRef}
          />
        )}
      </Excalidraw>
    </div>
  );
};

const ExcalidrawApp = () => {
  return (
    <TopErrorBoundary>
      <Provider store={appJotaiStore}>
        <ExcalidrawAPIProvider>
          <ExcalidrawWrapper />
        </ExcalidrawAPIProvider>
      </Provider>
    </TopErrorBoundary>
  );
};

export default ExcalidrawApp;
