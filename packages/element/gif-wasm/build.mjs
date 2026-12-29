/**
 * Builds `src/lib.rs` and writes it to `../src/gifWasm.ts`:
 *
 *   rustup target add wasm32-unknown-unknown
 *   yarn --cwd packages/element build:gif-wasm
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const target = path.join(os.tmpdir(), "myoc-gif-wasm");
execFileSync(
  "cargo",
  [
    "build",
    "--release",
    "--locked",
    "--target",
    "wasm32-unknown-unknown",
    "--target-dir",
    target,
  ],
  {
    cwd: root,
    stdio: "inherit",
    // no path of this machine in the file
    env: {
      ...process.env,
      RUSTFLAGS: `--remap-path-prefix=${
        process.env.CARGO_HOME ?? path.join(os.homedir(), ".cargo")
      }=cargo`,
    },
  },
);
const wasm = fs.readFileSync(
  path.join(target, "wasm32-unknown-unknown/release/gif_wasm.wasm"),
);
fs.writeFileSync(
  path.join(root, "../src/gifWasm.ts"),
  `/**
 * Made by \`gif-wasm/build.mjs\` from \`gif-wasm/src/lib.rs\`. Do not edit.
 *
 * It has the Rust crates \`gif\` (MIT OR Apache-2.0, (c) 2015 nwin) and \`weezl\`
 * (MIT OR Apache-2.0, (c) HeroicKatora).
 */
export const GIF_WASM =
  "${wasm.toString("base64")}";
`,
);
