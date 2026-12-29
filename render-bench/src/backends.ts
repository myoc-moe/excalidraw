/// <reference types="@webgpu/types" />
import { registerSceneBackend } from "@excalidraw/excalidraw/renderer/sceneBackend";
import {
  createWebGPUScene,
  WebGPUScene,
} from "@excalidraw/excalidraw/renderer/webgpu/webgpuScene";
import {
  hasWebGL2,
  registerWebGLBackend,
} from "@excalidraw/excalidraw/renderer/webgl/webglBackend";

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

WebGPUScene.shrink =
  Number(new URLSearchParams(location.search).get("shrink")) || 1;
registerSceneBackend("webgpu", createWebGPUScene);
registerWebGLBackend();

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
  { id: "webgl", label: "WebGL (new)", isAvailable: hasWebGL2 },
];
