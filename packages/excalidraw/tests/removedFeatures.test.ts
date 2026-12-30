import fs from "fs";
import path from "path";

import { TOOL_TYPE } from "@excalidraw/common";

import * as excalidraw from "../index";
import { getDefaultAppState } from "../appState";
import { DEFAULT_BINDINGS } from "../keymap";
import en from "../locales/en.json";

import { REMOVED_FEATURES } from "./removedFeatures.data";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const PACKAGE_ROOT = path.resolve(__dirname, "..");

const readSource = (file: string) =>
  fs.readFileSync(path.join(PACKAGE_ROOT, file), "utf8");

/** the text of a type or interface body, from its declaration to its end */
const getDeclarationBody = (source: string, declaration: string) => {
  const start = source.indexOf(declaration);
  expect(start).toBeGreaterThan(-1);
  const end = source.indexOf("\n}", start);
  return source.slice(start, end === -1 ? undefined : end);
};

/** top-level members (2-space indent) of an interface or object type */
const getMembers = (body: string) =>
  new Set(Array.from(body.matchAll(/^ {2}(\w+)\??:/gm), (match) => match[1]));

const flattenKeys = (value: object, prefix = ""): string[] =>
  Object.entries(value).flatMap(([key, child]) =>
    child && typeof child === "object"
      ? flattenKeys(child, `${prefix}${key}.`)
      : [`${prefix}${key}`],
  );

// MyOC: an upstream merge must not bring back what the fork removed. The
// list is in `removedFeatures.data.ts`; see MyocReadme.MD, "Fork UI Policy
// For Upstream Merges".
describe("MyOC regression: removed features stay removed", () => {
  it.each(REMOVED_FEATURES.paths)("has no %s", (removedPath) => {
    expect(fs.existsSync(path.join(REPO_ROOT, removedPath))).toBe(false);
  });

  it("does not export the removed names", () => {
    const indexSource = readSource("index.tsx");
    for (const name of REMOVED_FEATURES.exports) {
      expect(Object.keys(excalidraw)).not.toContain(name);
      expect(indexSource).not.toMatch(new RegExp(`\\b${name}\\b`));
    }
  });

  it("has none of the removed actions", () => {
    const source = readSource("actions/types.ts");
    const start = source.indexOf("export type ActionName =");
    const actionNames = source.slice(start, source.indexOf(";", start));
    const declaredActions = new Set(
      Array.from(actionNames.matchAll(/\|\s*"(\w+)"/g), (match) => match[1]),
    );
    // the parse works: a kept action is found
    expect(declaredActions.has("copy")).toBe(true);
    for (const action of REMOVED_FEATURES.actions) {
      expect({ [action]: declaredActions.has(action) }).toEqual({
        [action]: false,
      });
    }
  });

  it("has none of the removed key bindings", () => {
    for (const id of REMOVED_FEATURES.keymapIds) {
      expect(Object.keys(DEFAULT_BINDINGS)).not.toContain(id);
    }
  });

  it("has none of the removed app state keys", () => {
    const appState = getDefaultAppState();
    for (const key of REMOVED_FEATURES.appStateKeys) {
      expect(Object.keys(appState)).not.toContain(key);
    }
  });

  it("has none of the removed props and UI options", () => {
    const types = readSource("types.ts");
    const props = getMembers(
      getDeclarationBody(types, "export interface ExcalidrawProps {"),
    );
    // the parse works: a kept prop is found
    expect(props.has("onChange")).toBe(true);
    for (const prop of REMOVED_FEATURES.props) {
      expect({ [prop]: props.has(prop) }).toEqual({ [prop]: false });
    }
    const uiOptions = getDeclarationBody(
      types,
      "export type UIOptions = Partial<{",
    );
    expect(getMembers(uiOptions).has("tools")).toBe(true);
    for (const option of REMOVED_FEATURES.uiOptions) {
      expect({ [option]: getMembers(uiOptions).has(option) }).toEqual({
        [option]: false,
      });
    }
  });

  it("has none of the removed tool types", () => {
    for (const type of REMOVED_FEATURES.toolTypes) {
      expect(Object.values(TOOL_TYPE)).not.toContain(type);
    }
  });

  it("has none of the removed locale keys", () => {
    const keys = flattenKeys(en);
    for (const removed of REMOVED_FEATURES.localeKeys) {
      const found = removed.endsWith(".")
        ? keys.filter((key) => key.startsWith(removed))
        : keys.filter((key) => key === removed);
      expect({ [removed]: found }).toEqual({ [removed]: [] });
    }
  });
});
