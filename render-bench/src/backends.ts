/// <reference types="@webgpu/types" />
import { registerSceneBackend } from "@excalidraw/excalidraw/renderer/sceneBackend";
import { createWebGPUScene } from "@excalidraw/excalidraw/renderer/webgpu/webgpuScene";

/**
 * The renderers that the page can test, besides Canvas 2D. The branch of each
 * spike registers its own here with `registerSceneBackend`.
 */
export type Backend = {
  /** the name for `setSceneBackend`. `null`: Canvas 2D */
  id: string | null;
  label: string;
  isAvailable: () => boolean | Promise<boolean>;
};

export const CANVAS_2D: Backend = {
  id: null,
  label: "Canvas 2D (today)",
  isAvailable: () => true,
};

registerSceneBackend("webgpu", createWebGPUScene);

export const NEW_BACKENDS: Backend[] = [
  {
    id: "webgpu",
    label: "WebGPU",
    isAvailable: async () => {
      try {
        return !!(await navigator.gpu?.requestAdapter());
      } catch {
        return false;
      }
    },
  },
];
