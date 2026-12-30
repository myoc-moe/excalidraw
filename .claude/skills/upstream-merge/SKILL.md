---
name: upstream-merge
description: Merge upstream excalidraw master (the `excalidraw` remote) into this fork without bringing back features the fork removed. Use for "merge upstream", "sync with excalidraw", "pull upstream changes", or any conflict resolution against excalidraw/excalidraw.
---

# Upstream merge

This fork (`myoc-moe/excalidraw`, published as `@myoc/*`) removed many upstream features on purpose. An upstream merge brings them back silently when a conflict is resolved by taking upstream's side, or when upstream adds a new file. Follow these steps for every upstream merge.

## 1. Read the policy first

Read "Fork UI Policy For Upstream Merges" and "Merge validation rules" in `MyocReadme.MD`, and `Memory.MD`. Read `packages/excalidraw/tests/removedFeatures.data.ts`: it lists every removed path, export, action, key binding, app state key, prop, UI option, tool type and locale key.

## 2. Merge

1. `git fetch excalidraw master`.
2. Make a branch from the fork's `master`, for example `merge/upstream-<date>`.
3. `git merge excalidraw/master`. Do not rebase.

## 3. Check each conflict and each new upstream file

For each conflict, and for each file that upstream added or changed in a removed area (`git diff --name-status HEAD...excalidraw/master`):

- Compare it with the policy and the data file. A removed feature stays removed, also when upstream changed or moved it.
- Do not resolve a conflict by keeping upstream's re-added files. If upstream changed a file that the fork deleted, keep it deleted (`git rm`).
- When upstream moved code (for example `App.tsx` into `App.*.ts` modules), port the fork's change to the new place. Do not take upstream's side of the hunk whole.
- When upstream adds a new user-visible error (an `errorMessage`, an error toast or `window.alert`), route it through `App.reportError` with a new `ExcalidrawErrorCode`.
- When upstream adds, removes or updates a font, a wasm module or vendored code, update `packages/excalidraw/THIRD-PARTY-NOTICES.md`.
- If you are not sure whether a change brings back a removed feature, stop and ask feng.

## 4. Verify

Run all of these. Each one must pass before you commit the merge:

1. The guard test: `npx vitest run packages/excalidraw/tests/removedFeatures.test.ts`.
2. The MyOC regression tests: `npx vitest run -t "MyOC regression"`.
3. `npx tsc -p . --noEmit`.
4. `yarn workspace @myoc/excalidraw gen:types`.
5. The full suite: `npx vitest run`.

If the guard test fails, remove what came back. Do not edit the data file to make it pass. Add an entry to the data file only when the fork removes one more feature, and record that removal in the policy section of `MyocReadme.MD`.

## 5. Commit

Commit as `git -c user.name=feng -c user.email=fengsight@gmail.com commit`, with no AI trailer. In the merge message, list the conflicts and how each one was resolved.
