import { useEffect, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

import { Excalidraw, restoreElements } from "@excalidraw/excalidraw";
import { setSceneBackend } from "@excalidraw/excalidraw/renderer/sceneBackend";
import { configureGifWorkerUrl } from "@excalidraw/element";

import "./style.css";

import { CANVAS_2D, NEW_BACKENDS, type Backend } from "./backends";
import { createBoard, type Board, type BoardName } from "./board";
import { createPictures } from "./pictures";
import { getApp, getBlur, watchCanvases, watchDraws } from "./probe";
import {
  getMachine,
  getRows,
  getSummary,
  toText,
  type TestResult,
} from "./report";
import {
  compareShots,
  mergeRounds,
  openBoard,
  runRenderer,
  sleep,
  type RendererResult,
} from "./runner";

watchCanvases();
// decodes the ten small GIFs on the main thread: a worker file is one more
// thing that a page like this can block
configureGifWorkerUrl(undefined);

/** Where a run was when the page died, e.g. because it used too much memory. */
const RUN_KEY = "render-bench.run";
const store = {
  get: () => {
    try {
      return JSON.parse(localStorage.getItem(RUN_KEY) ?? "null") as {
        step: string;
        done: string;
      } | null;
    } catch {
      return null;
    }
  },
  set: (value: { step: string; done: string } | null) => {
    try {
      if (value) {
        localStorage.setItem(RUN_KEY, JSON.stringify(value));
      } else {
        localStorage.removeItem(RUN_KEY);
      }
    } catch {
      // the report then lacks where the page died
    }
  },
};

const params = new URLSearchParams(location.search);
const speed = Number(params.get("speed")) || 1;

let pictures: ReturnType<typeof createPictures> | null = null;
let editorRoot: Root | null = null;
let handBoard: Board | null = null;

const mountEditor = async (host: HTMLElement, backend: Backend) => {
  setSceneBackend(backend.id);
  editorRoot = createRoot(host);
  await new Promise<void>((resolve) =>
    editorRoot!.render(
      <Excalidraw
        onExcalidrawAPI={(api) => api && setTimeout(resolve, 200)}
        initialData={{ appState: { viewBackgroundColor: "#ffffff" } }}
        imageOptions={{ placeholderTransitionDuration: 0 }}
        validateEmbeddable={() => false}
        dotGrid={{ enabled: true }}
        wheelZoomsOnDefault
      />,
    ),
  );
};

const unmountEditor = () => {
  editorRoot?.unmount();
  editorRoot = null;
};

type Status =
  | { type: "idle" }
  | { type: "running"; text: string }
  | { type: "hand"; backend: Backend; board: BoardName };

/** The frames of the last two seconds: a number that says more than a feeling. */
const Meter = () => {
  const [text, setText] = useState("");
  useEffect(() => {
    let frames: [time: number, ms: number][] = [];
    let last = performance.now();
    let shown = last;
    let id = 0;
    const tick = () => {
      const now = performance.now();
      frames.push([now, now - last]);
      last = now;
      frames = frames.filter(([time]) => now - time < 2000);
      if (now - shown > 500) {
        shown = now;
        const longest = Math.max(...frames.map(([, ms]) => ms));
        const memory = getApp().canvasLayers.backend?.getStats().textureBytes;
        setText(
          `${Math.round(frames.length / 2)} fps, longest ${Math.round(
            longest,
          )} ms${
            memory === undefined
              ? ""
              : `, ${Math.round(memory / 2 ** 20)} MB textures`
          }`,
        );
      }
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, []);
  return <span className="meter">{text}</span>;
};

const Summary = ({ results }: { results: RendererResult[] }) => {
  const { rows, wins } = getSummary(results);
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            <th />
            {results.map(({ label }) => (
              <th key={label}>{label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <b>Best or equal, of {rows.length}</b>
            </td>
            {wins.map((count, index) => (
              <td key={index}>
                <b>{count}</b>
              </td>
            ))}
          </tr>
          {rows.map(({ name, cells, best }) => (
            <tr key={name}>
              <td>{name}</td>
              {cells.map((cell, index) => (
                <td key={index} className={best[index] ? "best" : ""}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

const Page = () => {
  const host = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<Status>({ type: "idle" });
  const [backends, setBackends] = useState<Backend[]>([]);
  const [tests, setTests] = useState<TestResult[]>([]);
  const [lost] = useState(store.get);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");
  const [large, setLarge] = useState("");

  useEffect(() => {
    void Promise.all(
      NEW_BACKENDS.map(async (backend) =>
        (await backend.isAvailable()) ? [backend] : [],
      ),
    ).then((available) => setBackends([...available.flat(), CANVAS_2D]));
  }, []);

  const missing = backends.length
    ? NEW_BACKENDS.filter(({ id }) => backends.every((b) => b.id !== id))
    : [];
  const report =
    toText(tests) +
    missing.map(({ label }) => `\n\n${label}: missing here`).join("") +
    (lost ? `\n\nThe page died before, in: ${lost.step}\n${lost.done}` : "");

  const getBoard = async (name: BoardName) => {
    pictures ??= createPictures((done, total) =>
      setStatus({
        type: "running",
        text: `Making pictures ${done} of ${total}`,
      }),
    );
    return createBoard(name, await pictures);
  };

  /** Two rounds cancel out who runs first: the second one is in the other order. */
  const run = async (name: BoardName, chosen = backends, rounds = 1) => {
    setError("");
    let results: RendererResult[] = [];
    const all = new Map<Backend, RendererResult[]>();
    // no frames come then, so the numbers of that step are wrong
    const hiddenSteps: string[] = [];
    const last = { step: "warm-up (does not count)" };
    const onHidden = () => {
      if (document.hidden) {
        hiddenSteps.push(last.step);
      }
    };
    document.addEventListener("visibilitychange", onHidden);
    try {
      const board = await getBoard(name);
      const wakeLock = await (navigator as any).wakeLock
        ?.request("screen")
        .catch(() => null);
      const order = Array.from({ length: rounds }, (_, round) =>
        round % 2 ? [...chosen].reverse() : chosen,
      ).flat();
      // The first one that opens a board waits for the code and the fonts to get
      // warm, which took up to 0.9 s and would count for it.
      for (const backend of chosen) {
        await runRenderer({
          board,
          label: backend.label,
          mount: () => mountEditor(host.current!, backend),
          unmount: unmountEditor,
          speed,
          onStep: () => setStatus({ type: "running", text: "warm up" }),
          isWarmUp: true,
        });
      }
      for (const [index, backend] of order.entries()) {
        const resultsSoFar = results;
        const result = await runRenderer({
          board,
          label: backend.label,
          mount: () => mountEditor(host.current!, backend),
          unmount: unmountEditor,
          speed,
          onStep: (step) => {
            last.step = `${backend.label}, ${step}`;
            setStatus({
              type: "running",
              text: `${index + 1} of ${order.length}, ${
                backend.label
              }: ${step}`,
            });
            store.set({
              step: `${name} images, ${backend.label}, ${step}`,
              done: toText([
                ...tests,
                { board: name, results: resultsSoFar, differences: [] },
              ]),
            });
          },
        });
        all.set(backend, [...(all.get(backend) ?? []), result]);
        results = chosen.flatMap((other) => {
          const done = all.get(other);
          return done ? [mergeRounds(done)] : [];
        });
      }
      wakeLock?.release();
      setStatus({ type: "running", text: "Comparing the pictures" });
      await sleep(50);
      const old = results[results.length - 1];
      const differences: TestResult["differences"] = [];
      for (const result of results.slice(0, -1)) {
        for (const difference of await compareShots(old.shots, result.shots)) {
          differences.push({
            ...difference,
            name: `${result.label}, ${difference.name}`,
          });
        }
      }
      setTests((tests) => [
        ...tests,
        { board: name, results, differences, hiddenSteps },
      ]);
      (window as any).benchDone = true;
    } catch (error: any) {
      console.error(error);
      setError(String(error?.stack ?? error));
      (window as any).benchDone = true;
    } finally {
      document.removeEventListener("visibilitychange", onHidden);
      store.set(null);
      unmountEditor();
      setStatus({ type: "idle" });
    }
  };

  const openByHand = async (name: BoardName, backend: Backend) => {
    unmountEditor();
    const board = await getBoard(name);
    handBoard = board;
    setStatus({ type: "hand", backend, board: name });
    await mountEditor(host.current!, backend);
    watchDraws();
    const app = getApp();
    app.setState({
      zoom: { value: 0.25 as any },
      scrollX: app.state.width * 2 - board.width / 2,
      scrollY: app.state.height * 2 - board.height / 2,
    });
    await openBoard(board);
  };

  useEffect(() => {
    // for the script that runs the page
    (window as any).bench = {
      run,
      openByHand,
      backends,
      report,
      getApp,
      prepare: getBoard,
      openEmpty: async (backend: Backend) => {
        setStatus({ type: "hand", backend, board: "350" });
        await sleep(50);
        await mountEditor(host.current!, backend);
      },
      restoreElements,
      getBlur: () => (handBoard ? getBlur(handBoard) : 0),
    };
  });

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(report);
      setCopied("Copied");
    } catch {
      setCopied("Not allowed. Select the text below and copy it.");
    }
  };

  const machine = useRef<ReturnType<typeof getMachine>>(null as any);
  machine.current ??= getMachine();

  return (
    <>
      <div className="stage" hidden={status.type === "idle"}>
        <div className="editor" ref={host} />
        {status.type === "running" && (
          <div className="chip" role="status">
            {status.text}. Keep this page in front.
          </div>
        )}
        {status.type === "hand" && (
          <div className="chip">
            {backends.map((backend) => (
              <button
                key={backend.label}
                aria-pressed={backend === status.backend}
                onClick={() => openByHand(status.board, backend)}
              >
                {backend.label}
              </button>
            ))}
            <button
              onClick={() => {
                unmountEditor();
                setStatus({ type: "idle" });
              }}
            >
              Close
            </button>
            <Meter />
          </div>
        )}
      </div>
      {status.type === "idle" && (
        <main>
          <header>
            <h1>Canvas renderer test</h1>
            <p>
              The same board, drawn by{" "}
              {backends.map((b) => b.label).join(" and ")}, moved along the same
              path. All pictures are made on this device.
            </p>
            <p>Benchmark version: {machine.current["benchmark version"]}</p>
          </header>
          {backends.length > 0 &&
            NEW_BACKENDS.filter(({ id }) =>
              backends.every((backend) => backend.id !== id),
            ).map(({ id, label }) => (
              <p key={id} className="warning">
                {label} is missing in this browser. Only the other renderers can
                run here.
              </p>
            ))}
          <section>
            <h2>Everything in one run</h2>
            <p>
              1,000 images, 150 texts, 150 shapes, 100 strokes and 10 GIFs. Each
              renderer runs twice, the second time in the other order, so that
              none gains from its place. About{" "}
              {Math.ceil(backends.length * 2 * 1.8)} minutes. Keep the page in
              front and do not touch it. A laptop has to be plugged in.
            </p>
            <button
              className="main"
              disabled={!backends.length}
              onClick={() => run("1000", backends, 2)}
            >
              Run the full comparison
            </button>
          </section>
          <h2>One round, or by hand</h2>
          <section className="start">
            {(["350", "1000"] as const).map((name) => (
              <div key={name}>
                <h2>{name === "350" ? "350" : "1,000"} images</h2>
                <p>
                  Plus 150 texts, 150 shapes, 100 strokes and 10 GIFs. About{" "}
                  {Math.ceil(backends.length * 2.5)} minutes. Do not touch the
                  page meanwhile.
                </p>
                <button disabled={!backends.length} onClick={() => run(name)}>
                  Run one round
                </button>
                <p className="hand">
                  Try it by hand:{" "}
                  {backends.map((backend) => (
                    <button
                      key={backend.label}
                      onClick={() => openByHand(name, backend)}
                    >
                      {backend.label}
                    </button>
                  ))}
                </p>
              </div>
            ))}
          </section>
          {lost && (
            <p className="warning">
              The page died in the last run, in: {lost.step}. This is in the
              report.
            </p>
          )}
          {error && <pre className="warning">{error}</pre>}
          {tests.map(({ board, results, differences, hiddenSteps }, index) => (
            <section key={index}>
              <h2>Result, {board} images</h2>
              {!!hiddenSteps?.length && (
                <p className="warning">
                  The page was in the background in: {hiddenSteps.join("; ")}.
                  The numbers there are wrong.
                </p>
              )}
              <Summary results={results} />
              <h3>All numbers</h3>
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      <th />
                      {results.map(({ label, ran }) => (
                        <th key={label}>
                          {label}
                          {ran === "Canvas 2D" && !label.startsWith("Canvas")
                            ? " (fell back)"
                            : ""}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {getRows(results).map(([name, ...cells]) => (
                      <tr key={name}>
                        <td>{name}</td>
                        {cells.map((cell, index) => (
                          <td key={index}>{cell}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {differences.map((difference) => (
                <figure key={difference.name}>
                  <figcaption>
                    <b>{difference.name}</b>{" "}
                    {(difference.small * 100).toFixed(1)}% of the pixels differ,{" "}
                    {(difference.large * 100).toFixed(1)}% by much.{" "}
                    {difference.wrongImages.length} of {difference.images}{" "}
                    images differ. Today, new, difference:
                  </figcaption>
                  <div className="shots">
                    {difference.pictures.map((url, index) => (
                      <button key={index} onClick={() => setLarge(url)}>
                        <img
                          src={url}
                          alt={["today", "new", "difference"][index]}
                        />
                      </button>
                    ))}
                  </div>
                </figure>
              ))}
            </section>
          ))}
          <section>
            <h2>Report</h2>
            <button className="main" onClick={copy}>
              Copy the report
            </button>{" "}
            <span role="status">{copied}</span>
            <pre className="report">{report}</pre>
          </section>
          {large && (
            <button className="large" onClick={() => setLarge("")}>
              <img src={large} alt="" />
            </button>
          )}
        </main>
      )}
    </>
  );
};

createRoot(document.getElementById("root")!).render(<Page />);
