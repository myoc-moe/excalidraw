# GIF frames in WebAssembly

A small entry point for the Rust crate [`gif`](https://crates.io/crates/gif) that unpacks one frame of a GIF. `../src/gifDecoder.ts` finds the frames in the file and puts them together.

Build it again after a change here:

```bash
rustup target add wasm32-unknown-unknown
yarn --cwd packages/element build:gif-wasm
```

This writes `../src/gifWasm.ts`, which is in the repo so that nobody else needs Rust. The file in the repo was built with:

- rustc 1.100.1 (20ddd0171 2026-11-25)
- `gif` 0.14.2 and `weezl` 0.1.12, see `Cargo.lock`

The licences of both crates (MIT OR Apache-2.0, used under MIT) are next to this file.
