import type { Difference, RendererResult } from "./runner";

export type TestResult = {
  board: string;
  results: RendererResult[];
  differences: Difference[];
  /** where the page was in the background */
  hiddenSteps?: string[];
};

const getGpu = () => {
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2");
  if (!gl) {
    return "no WebGL2";
  }
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const name = String(
    gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER),
  );
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return name;
};

declare const __BENCH_VERSION__: string;

export const getMachine = () => ({
  "benchmark version": __BENCH_VERSION__,
  browser: navigator.userAgent,
  graphics: getGpu(),
  screen: `${window.innerWidth} x ${window.innerHeight} at ${devicePixelRatio}x`,
  cores: navigator.hardwareConcurrency,
});

const ms = (value: number) => (value < 0 ? "never" : `${Math.round(value)} ms`);
const mb = (value: number) => `${Math.round(value)} MB`;
const percent = (value: number) => `${(value * 100).toFixed(1)}%`;

/** rows of a table with one column for each renderer */
export const getRows = (results: RendererResult[]): [string, ...string[]][] => {
  const row = (name: string, get: (result: RendererResult) => string) =>
    [name, ...results.map(get)] as [string, ...string[]];
  const steps = Object.keys(results[0]?.steps ?? {});
  return [
    row("Open: first pictures", (r) => ms(r.firstPicture)),
    row("Open: sharp on screen", (r) => ms(r.looksSharp)),
    row("Open: all work done", (r) => ms(r.sharp)),
    ...steps.flatMap((step) => [
      row(`${step}: frames per second, median`, (r) =>
        r.steps[step].fps.toFixed(0),
      ),
      row(`${step}: slowest 1%`, (r) => r.steps[step].fpsLow.toFixed(0)),
      row(`${step}: longest frame`, (r) => ms(r.steps[step].longest)),
      row(
        `${step}: main thread per frame, median / slowest 1%`,
        (r) =>
          `${r.steps[step].work.toFixed(1)} / ${r.steps[step].workHigh.toFixed(
            1,
          )} ms`,
      ),
      row(`${step}: draws of the scene`, (r) => String(r.steps[step].draws)),
      row(
        `${step}: frames with a blurry image (under half of its pixels)`,
        (r) => percent(r.steps[step].waiting),
      ),
    ]),
    ...Object.keys(results[0]?.feel ?? {}).flatMap((name) => [
      row(`${name}: blurry part of the screen, mean`, (r) =>
        percent(r.feel[name].blurry),
      ),
      row(`${name}: missing part of the screen, mean`, (r) =>
        percent(r.feel[name].missing),
      ),
      row(`${name}: sharp after the last event`, (r) =>
        ms(r.feel[name].sharpAfter),
      ),
      row(
        `${name}: largest step of the zoom between two frames`,
        (r) => `${((r.feel[name].jump - 1) * 100).toFixed(0)}%`,
      ),
      row(`${name}: frames until an event shows, mean`, (r) =>
        r.feel[name].latency.toFixed(1),
      ),
      row(`${name}: longest frame`, (r) => ms(r.feel[name].longest)),
    ]),
    row("At rest: draws", (r) => `${r.rest.draws} in ${r.rest.seconds} s`),
    row(
      "At rest with GIFs playing: draws",
      (r) => `${r.restGif.draws} in ${r.restGif.seconds} s`,
    ),
    row("Most picture memory", (r) => mb(r.peak.pictures)),
    row("  textures", (r) => mb(r.peak.textures)),
    row("  canvases", (r) => `${mb(r.peak.canvases)} (${r.peak.canvasCount})`),
    row("  bitmaps", (r) => mb(r.peak.bitmaps)),
    row("Picture memory at the end", (r) => mb(r.end.pictures)),
    row("Files held by <img> at the end", (r) => mb(r.end.originals)),
    row("JavaScript heap at the end", (r) =>
      r.end.heap === null ? "not known" : mb(r.end.heap),
    ),
    row("Errors", (r) => String(r.errors.length)),
  ];
};

type Score = {
  name: string;
  unit: string;
  isHighBest: boolean;
  get: (result: RendererResult) => number;
};

/** What a user feels, without the details. */
const getScores = (results: RendererResult[]): Score[] => {
  const steps = Object.keys(results[0]?.steps ?? {});
  const feels = Object.keys(results[0]?.feel ?? {});
  const mean = (values: number[]) =>
    values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
  const score = (
    name: string,
    unit: string,
    isHighBest: boolean,
    get: Score["get"],
  ): Score => ({ name, unit, isHighBest, get });
  return [
    ...steps.map((step) =>
      score(
        `${step}: slowest 1% of the frames`,
        "fps",
        true,
        (r) => r.steps[step].fpsLow,
      ),
    ),
    score("All moves: longest frame", "ms", false, (r) =>
      Math.max(
        ...steps.map((step) => r.steps[step].longest),
        ...feels.map((name) => r.feel[name].longest),
      ),
    ),
    ...feels.flatMap((name) => [
      score(
        `${name}: blurry or missing part of the screen`,
        "%",
        false,
        (r) => 100 * (r.feel[name].blurry + r.feel[name].missing),
      ),
      score(`${name}: sharp after the end`, "ms", false, (r) =>
        r.feel[name].sharpAfter < 0 ? Infinity : r.feel[name].sharpAfter,
      ),
    ]),
    score("Lag: frames until an event shows", "", false, (r) =>
      mean(feels.map((name) => r.feel[name].latency)),
    ),
    score("Largest step of a wheel zoom", "%", false, (r) =>
      Math.max(...feels.map((name) => 100 * (r.feel[name].jump - 1))),
    ),
    score("Open: sharp on screen", "ms", false, (r) => r.looksSharp),
    score(
      "Most memory for pictures, with image files",
      "MB",
      false,
      (r) => r.peak.pictures + r.peak.originals,
    ),
  ];
};

/** Less than this apart is chance. */
const TIE = 0.05;

export type SummaryRow = { name: string; cells: string[]; best: boolean[] };

/** The best one of each row, and how many rows each renderer wins. */
export const getSummary = (results: RendererResult[]) => {
  const rows: SummaryRow[] = getScores(results).map(
    ({ name, unit, isHighBest, get }) => {
      const values = results.map(get);
      const best = isHighBest ? Math.max(...values) : Math.min(...values);
      return {
        name,
        cells: values.map((value) =>
          Number.isFinite(value)
            ? `${value.toFixed(value < 10 ? 1 : 0)} ${unit}`.trim()
            : "never",
        ),
        best: values.map((value) =>
          value === best
            ? true
            : Math.abs(value - best) <=
              Math.max(Math.abs(best) * TIE, unit ? 0.5 : 0.1),
        ),
      };
    },
  );
  return {
    rows,
    wins: results.map(
      (_, index) => rows.filter(({ best }) => best[index]).length,
    ),
  };
};

export const toText = (tests: TestResult[]) => {
  const machine = getMachine();
  return [
    "Canvas renderer test",
    ...Object.entries(machine).map(([key, value]) => `${key}: ${value}`),
    ...tests.flatMap(({ board, results, differences, hiddenSteps }) => [
      "",
      `## ${board} images`,
      ...(hiddenSteps?.length
        ? [
            `PAGE WAS IN THE BACKGROUND, wrong numbers in: ${hiddenSteps.join(
              "; ",
            )}`,
            "",
          ]
        : []),
      `| | ${results
        .map(({ label, ran }) =>
          ran === "Canvas 2D" && !label.startsWith("Canvas")
            ? `${label} (FELL BACK to Canvas 2D)`
            : label,
        )
        .join(" | ")} |`,
      `| --- |${results.map(() => " ---: |").join("")}`,
      ...(() => {
        const { rows, wins } = getSummary(results);
        return [
          `| **Best or equal, of ${rows.length}** | ${wins
            .map((count) => `**${count}**`)
            .join(" | ")} |`,
          ...rows.map(
            ({ name, cells, best }) =>
              `| ${name} | ${cells
                .map((cell, index) => (best[index] ? `**${cell}**` : cell))
                .join(" | ")} |`,
          ),
          `| **All numbers** |${results.map(() => " |").join("")}`,
        ];
      })(),
      ...getRows(results).map((cells) => `| ${cells.join(" | ")} |`),
      "",
      ...differences.map(
        ({ name, small, large, wrongImages, images }) =>
          `${name}: ${percent(small)} of the pixels differ, ${percent(
            large,
          )} by much; ${wrongImages.length} of ${images} images differ${
            wrongImages.length ? ` (${wrongImages.slice(0, 8).join(", ")})` : ""
          }`,
      ),
      ...results.flatMap(({ label, extra, errors }) => [
        ...Object.entries(extra).map(
          ([key, value]) => `${label}, ${key}: ${value}`,
        ),
        ...errors.slice(0, 5).map((error) => `${label}, error: ${error}`),
      ]),
    ]),
  ].join("\n");
};
