import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { registerSW } from "virtual:pwa-register";
import { configureGifWorkerUrl } from "@excalidraw/element";
import {
  registerSceneBackend,
  setSceneBackend,
} from "@excalidraw/excalidraw/renderer/sceneBackend";
import { createWebGPUScene } from "@excalidraw/excalidraw/renderer/webgpu/webgpuScene";

import gifWorkerUrl from "../packages/element/src/gif.worker.ts?worker&url";

import ExcalidrawApp from "./App";

configureGifWorkerUrl(gifWorkerUrl);
// SPIKE: `?renderer=webgpu`
registerSceneBackend("webgpu", createWebGPUScene);
setSceneBackend(new URLSearchParams(location.search).get("renderer"));
// the entry's JavaScript and CSS loaded and ran (`scripts/stats/perf.mjs`)
performance.mark("excalidraw:app-start");

window.__EXCALIDRAW_SHA__ = import.meta.env.VITE_APP_GIT_SHA;
const rootElement = document.getElementById("root")!;
const root = createRoot(rootElement);
registerSW();
root.render(
  <StrictMode>
    <ExcalidrawApp />
  </StrictMode>,
);
