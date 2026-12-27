# CLAUDE.md

@AGENTS.md

## Project Structure

This is the MyOC fork of Excalidraw: a **monorepo** with a clear separation between the core library and the test bench:

- **`packages/excalidraw/`** - Main React component library, published as `@myoc/excalidraw`
- **`excalidraw-app/`** - The fork's local test bench (local storage only) that uses the library. It is not excalidraw.com.
- **`packages/`** - Core packages, published as `@myoc/common`, `@myoc/element`, `@myoc/math`, `@myoc/fractional-indexing` (and `@myoc/utils`, released on its own). Source imports keep the `@excalidraw/*` path aliases.
- **`examples/`** - Integration examples (NextJS, browser script)

## Development Workflow

1. **Package Development**: Work in `packages/*` for editor features
2. **Test bench**: Work in `excalidraw-app/` only to try out editor features
3. **Testing**: Always run `yarn test:update` before committing
4. **Type Safety**: Use `yarn test:typecheck` to verify TypeScript

## Development Commands

```bash
yarn test:typecheck  # TypeScript type checking
yarn test:update     # Run all tests (with snapshot updates)
yarn fix             # Auto-fix formatting and linting issues
```

## Architecture Notes

### Package System

- Uses Yarn workspaces for monorepo management
- Internal packages use path aliases (see `vitest.config.mts`)
- Build system uses esbuild for packages, Vite for the app
- TypeScript throughout with strict configuration

## Releases

- Never run `yarn release` (or any `release:*` script) or `npm publish`. Stable releases are done manually by the maintainer, who holds the npm auth. The one publish that an agent may start is the next version, below.
- The next version is published by a push to the `release` branch. An agent may do that push when its work needs the new version to continue (feng, 2026-12-26), after the change is reviewed and lint, typecheck and tests pass. Push a commit that contains the current `master` and `release`, as a fast-forward; never force-push. If its PR is not merged yet, say in the PR that the version is published from it. Each push runs lint, typecheck and tests, then packs snapshot versions (`<next patch>-next-<sha>`) of all `@myoc/*` packages (`yarn release --tag=next --github`) and attaches the tarballs to a GitHub prerelease `v<version>` (`.github/workflows/autorelease-excalidraw.yml`). No npm publish. Internal dependencies in the tarballs point to the tarballs of the same release. Consumers pin the release asset URLs (`https://github.com/myoc-moe/excalidraw/releases/download/v<version>/myoc-<package>-<version>.tgz`). Release assets are immutable: never replace an asset of an existing release. Stable `latest` releases stay manual on npm.
