#!/usr/bin/env node

/**
 * Measures what GIFs cost, in Chromium with the demo app of a checkout: the
 * memory of the browser's processes and of the frames, the time until a GIF
 * plays, and how evenly the canvas moves. A still image of the same size is there
 * to compare with. Says nothing about WebKit itself.
 *
 *   yarn test:gif-memory [--root <other checkout>] [--desktop] [--only big]
 *
 * With `--file some.gif`, it compares that GIF with its first frame as a PNG.
 */

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { build } from "esbuild";
import { chromium } from "playwright";

const { values: args } = parseArgs({
  options: {
    root: { type: "string" },
    // the limits of a computer. Else those of an iPad
    desktop: { type: "boolean", default: false },
    only: { type: "string" },
    file: { type: "string" },
  },
});

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = path.resolve(args.root ?? HERE);
const MB = 1024 * 1024;
/** more than any iPad gives a page */
const STOP_ABOVE = 6144;

const SCENARIOS = args.file
  ? {
      still: { count: 1, frames: 1, isFile: true },
      gif: { count: 1, frames: 2, isFile: true },
      // the GIF is on the board, but out of view
      gifAway: { count: 1, frames: 2, isFile: true, isAway: true },
    }
  : {
      // no GIF: what the editor and the still images need
      still1: { count: 1, width: 960, height: 540, frames: 1 },
      big: { count: 1, width: 960, height: 540, frames: 230 },
      still15: { count: 15, width: 500, height: 500, frames: 1 },
      gifs5: { count: 5, width: 500, height: 500, frames: 40 },
      gifs15: { count: 15, width: 500, height: 500, frames: 40 },
    };

const setup = async ({ root, scenario }) => {
  const { restoreElements } = await import(
    `/@fs${root}/packages/excalidraw/index.tsx`
  );
  const { createMovingGif } = window.encodeGif;
  const { count, frames } = scenario;
  let { width, height } = scenario;
  let ownBlob;
  if (scenario.isFile) {
    ownBlob = await (await fetch("/own.gif")).blob();
    const bitmap = await createImageBitmap(ownBlob);
    ({ width, height } = bitmap);
    if (frames === 1) {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      canvas.getContext("2d").drawImage(bitmap, 0, 0);
      ownBlob = await new Promise((resolve) => canvas.toBlob(resolve));
      canvas.width = 0;
    }
    bitmap.close();
  }
  const files = [];
  const elements = [];
  const columns = Math.ceil(Math.sqrt(count));
  let fileSize = 0;
  for (let index = 0; index < count; index++) {
    const blob =
      ownBlob ??
      new Blob(createMovingGif(width, height, frames, index), {
        type: "image/gif",
      });
    fileSize = blob.size;
    files.push({
      id: `file${index}`,
      mimeType: blob.type,
      blob,
      created: 1,
    });
    elements.push({
      type: "image",
      id: `gif${index}`,
      fileId: `file${index}`,
      status: "saved",
      x: (index % columns) * 260,
      y: Math.floor(index / columns) * 200,
      width: count === 1 ? width : 240,
      height: count === 1 ? height : (240 * height) / width,
      gifPlayback: { frameIndex: 0, speed: 1, playing: frames > 1 },
    });
  }
  window.start = () => {
    const { app } = window.h;
    app.api.updateScene({ elements: restoreElements(elements, null) });
    const begin = performance.now();
    app.api.addFiles(files);
    return new Promise((resolve) => {
      const check = () => {
        const isPlaying = app.scene
          .getNonDeletedElements()
          .every((element) => app.getGifPlaybackFrameIndex(element) > 0);
        if (isPlaying || performance.now() - begin > 20_000) {
          resolve(isPlaying ? Math.round(performance.now() - begin) : null);
        } else {
          setTimeout(check, 10);
        }
      };
      check();
    });
  };
  window.getFrameBytes = () => {
    let bytes = 0;
    for (const { gif } of window.h.app.imageCache.values()) {
      for (const frame of gif?.frames ?? []) {
        bytes += frame ? frame.width * frame.height * 4 : 0;
      }
    }
    return bytes;
  };
  /** Frames that each GIF showed, and the times between the draws of the page. */
  window.measure = async (duration, isPanning) => {
    const { app } = window.h;
    const shown = new Map();
    const times = [];
    const begin = performance.now();
    let last = begin;
    while (last - begin < duration) {
      await new Promise(requestAnimationFrame);
      const now = performance.now();
      times.push(now - last);
      last = now;
      for (const element of app.scene.getNonDeletedElements()) {
        const frame = app.getGifPlaybackFrameIndex(element);
        const state = shown.get(element.id) ?? { frame, count: 0 };
        if (state.frame !== frame) {
          state.count++;
          state.frame = frame;
        }
        shown.set(element.id, state);
      }
      if (isPanning) {
        app.api.updateScene({
          appState: { scrollX: 100 + 60 * Math.sin(now / 200) },
        });
      }
    }
    const counts = [...shown.values()].map(({ count }) => count);
    times.sort((a, b) => a - b);
    return {
      stepsPerSecond: +(
        (counts.reduce((a, b) => a + b, 0) / counts.length / duration) *
        1000
      ).toFixed(1),
      drawsPerSecond: Math.round((times.length / duration) * 1000),
      longDraws: times.filter((time) => time > 34).length,
      worstDraw: Math.round(times.at(-1)),
    };
  };
  return Math.round((fileSize * count) / 1024 / 102.4) / 10;
};

const port = await new Promise((resolve) => {
  const server = net.createServer().listen(0, () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});
const server = spawn(
  path.join(HERE, "node_modules/.bin/vite"),
  ["--port", String(port), "--strictPort"],
  {
    cwd: path.join(ROOT, "excalidraw-app"),
    stdio: "ignore",
    // the config opens a browser
    env: { ...process.env, BROWSER: "none" },
  },
);

/** a process and all that it started */
const getTree = (main) => {
  const tree = [main];
  const all = execFileSync("ps", ["-eo", "pid,ppid"], { encoding: "utf8" })
    .split("\n")
    .map((line) => line.trim().split(/\s+/));
  for (const pid of tree) {
    tree.push(...all.filter((it) => it[1] === pid).map((it) => it[0]));
  }
  return tree;
};

/** memory of a process and all that it started, in MB: shared pages count once */
const getMemoryOf = (main) => {
  let kilobytes = 0;
  for (const pid of getTree(main)) {
    try {
      const rollup = fs.readFileSync(`/proc/${pid}/smaps_rollup`, "utf8");
      kilobytes += Number(/^Pss:\s+(\d+)/m.exec(rollup)?.[1] ?? 0);
    } catch {
      // it has ended
    }
  }
  return Math.round(kilobytes / 1024);
};

/** ms of CPU time that a process and all that it started have used */
const getCpuOf = (main) => {
  const [ticks] = getTree(main).reduce(
    ([sum], pid) => {
      try {
        const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
        const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
        return [sum + Number(fields[11]) + Number(fields[12])];
      } catch {
        return [sum];
      }
    },
    [0],
  );
  return ticks * 10;
};

// in the page as a script: another checkout does not have it
const encoder = await build({
  entryPoints: [path.join(HERE, "packages/element/tests/encodeGif.ts")],
  bundle: true,
  format: "iife",
  globalName: "encodeGif",
  write: false,
});

const results = {};
try {
  const url = `http://localhost:${port}`;
  for (let attempt = 0; ; attempt++) {
    try {
      await fetch(url);
      break;
    } catch (error) {
      if (attempt > 100) {
        throw error;
      }
      await sleep(200);
    }
  }
  for (const [name, scenario] of Object.entries(SCENARIOS)) {
    if (args.only && !args.only.split(",").includes(name)) {
      continue;
    }
    const marker = `--gif-check=${process.pid}-${name}`;
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH,
      args: [marker],
    });
    const [main] = execFileSync("pgrep", ["-f", "--", marker], {
      encoding: "utf8",
    })
      .trim()
      .split("\n");
    const getMemory = () => getMemoryOf(main);
    const page = await browser.newPage({
      viewport: { width: 1180, height: 820 },
      deviceScaleFactor: 2,
      ...(!args.desktop && {
        hasTouch: true,
        userAgent:
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
      }),
    });
    await page.goto(url);
    await page.waitForFunction(() => window.h?.app?.api);
    if (args.file) {
      await page.route("**/own.gif", (route) =>
        route.fulfill({ path: args.file, contentType: "image/gif" }),
      );
    }
    await page.addScriptTag({ content: encoder.outputFiles[0].text });
    const fileMB = await page.evaluate(setup, {
      root: ROOT,
      scenario,
    });
    await sleep(1500);
    const before = getMemory();
    let peak = 0;
    let isTooMuch = false;
    const timer = setInterval(() => {
      peak = Math.max(peak, getMemory());
      if (peak > STOP_ABOVE) {
        isTooMuch = true;
        browser.close();
      }
    }, 40);
    try {
      const playsAfter =
        scenario.frames > 1
          ? await page.evaluate(() => window.start())
          : await page.evaluate(() => void window.start());
      await sleep(2000);
      if (scenario.isAway) {
        await page.evaluate(() =>
          window.h.app.api.updateScene({ appState: { scrollX: 20_000 } }),
        );
        await sleep(1000);
      }
      const cpuBefore = getCpuOf(main);
      await sleep(3000);
      const cpu = Math.round((getCpuOf(main) - cpuBefore) / 3 / 10);
      const playing = await page.evaluate(() => window.measure(3000, false));
      const panning = await page.evaluate(() => window.measure(3000, true));
      results[name] = {
        fileMB,
        playsAfter,
        cpuPercent: cpu,
        memoryPeak: peak - before,
        memoryPlaying: getMemory() - before,
        frames: Math.round(
          (await page.evaluate(() => window.getFrameBytes())) / MB,
        ),
        playing,
        panning,
      };
    } catch (error) {
      results[name] = {
        fileMB,
        failed: isTooMuch
          ? `above ${STOP_ABOVE} MB`
          : String(error).slice(0, 200),
      };
    }
    clearInterval(timer);
    await browser.close().catch(() => {});
    console.info(name, JSON.stringify(results[name]));
  }
} finally {
  server.kill();
}
