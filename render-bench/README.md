# Render bench (spike)

A page that runs the editor with Canvas 2D and with a new renderer through the same path, on boards with a fixed seed, and compares speed, memory and pictures.

```bash
npx vite build --config render-bench/vite.config.mts
node render-bench/run.mjs --speed 5     # short check, about a minute
node render-bench/run.mjs --board 1000  # the full second board
npx vite --config render-bench/vite.config.mts  # by hand
```

`--only 0,0` runs the first renderer twice: two runs of Canvas 2D differ in 0.0% of the pixels, so each difference in a report is real.

## To add a renderer

1. Implement `SceneBackend` (`packages/excalidraw/renderer/sceneBackend.ts`): its own canvas, `render(scene)` on each change of the scene or the view, `flush()`, `getStats()`, `destroy()`. The ground (color, dots, grid) stays below it in CSS, so clear to transparent, with premultiplied alpha.
2. Call `registerSceneBackend("name", factory)` and add it to `NEW_BACKENDS` in `src/backends.ts`. Canvas 2D is always the last one of a run.

With a backend, the editor makes no scene canvas and loads no originals into `<img>`: `app.files[id].blob` has the file, and `renderConfig.imageCache` has the thumbnail.

The numbers of a machine with no graphics chip are those of a software renderer. The path, the board and the probes must stay the same in both spikes: tell the other session before you change them.
