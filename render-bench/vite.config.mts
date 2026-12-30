import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import svgrPlugin from "vite-plugin-svgr";

const root = path.resolve(__dirname, "..");
const pkg = (name: string) => path.join(root, "packages", name);

/** The latin files of the fonts of the board go into the script. The others are
 * left out: the page has no text that needs them. */
const fonts = () => ({
  name: "bench-fonts",
  enforce: "pre" as const,
  load(id: string) {
    const file = id.split("?")[0];
    if (!file.endsWith(".woff2")) {
      return null;
    }
    const isUsed = /Excalifont|Nunito|ComicShanns/.test(file);
    const data = isUsed ? fs.readFileSync(file).toString("base64") : "";
    return `export default "data:font/woff2;base64,${data}"`;
  },
});

/** the page is in English */
const locales = () => ({
  name: "bench-locales",
  enforce: "pre" as const,
  load(id: string) {
    return /locales\/(?!en\.json|percentages\.json)[\w-]+\.json$/.test(id)
      ? "{}"
      : null;
  },
});

/** Which code the page has: a report has to say what it measured. */
const getVersion = () => {
  const git = (...args: string[]) => {
    try {
      return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    } catch {
      return "unknown";
    }
  };
  const last = (folder: string) =>
    git(
      "log",
      "-1",
      "--format=%h",
      "--",
      `packages/excalidraw/renderer/${folder}`,
    );
  const isChanged = !!git(
    "status",
    "--porcelain",
    "--",
    "packages",
    "render-bench/src",
  );
  const date = new Date().toISOString().slice(0, 16).replace("T", " ");
  return `${date} UTC, commit ${git("rev-parse", "--short", "HEAD")}${
    isChanged ? " with later changes" : ""
  } (WebGPU ${last("webgpu")}, WebGL ${last("webgl")})`;
};

export default defineConfig({
  define: { __BENCH_VERSION__: JSON.stringify(getVersion()) },
  root: __dirname,
  // works in any folder, also as an artifact
  base: "./",
  envDir: root,
  publicDir: false,
  server: { open: false },
  optimizeDeps: { exclude: ["@discourse/gif"] },
  resolve: {
    alias: [
      ...[
        "common",
        "element",
        "math",
        "utils",
        "fractional-indexing",
        "laser-pointer",
      ].flatMap((name) => [
        {
          find: new RegExp(`^@excalidraw/${name}$`),
          replacement: path.join(pkg(name), "src/index.ts"),
        },
        {
          find: new RegExp(`^@excalidraw/${name}/(.*?)`),
          replacement: `${pkg(name)}/src/$1`,
        },
      ]),
      {
        find: /^@excalidraw\/excalidraw$/,
        replacement: path.join(pkg("excalidraw"), "index.tsx"),
      },
      {
        find: /^@excalidraw\/excalidraw\/(.*?)/,
        replacement: `${pkg("excalidraw")}/$1`,
      },
    ],
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    chunkSizeWarningLimit: 20000,
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
        entryFileNames: "bench.js",
        assetFileNames: "assets/[name][extname]",
      },
    },
  },
  worker: { format: "es" },
  plugins: [fonts(), locales(), react(), svgrPlugin()],
});
