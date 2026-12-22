import { rotateViewIcon, rotateViewLeftIcon } from "../components/icons";

import { register } from "./register";

import type { Action } from "./types";

const isViewRotationEnabled: Action["predicate"] = (
  _elements,
  _appState,
  appProps,
) => appProps.viewRotationEnabled !== false;

// MyOC: the turns animate, so `app.rotate` changes the state, not the actions.
// The host runs them with `executeCommand`: they have no key.

export const actionRotateViewLeft = register({
  name: "rotateViewLeft",
  label: "labels.rotateViewLeft",
  icon: rotateViewLeftIcon,
  viewMode: true,
  navigation: true,
  isCommand: true,
  predicate: isViewRotationEnabled,
  perform: (_elements, _appState, _value, app) => {
    app.rotate.turnToNextStep(-1);
    return false;
  },
});

export const actionRotateViewRight = register({
  name: "rotateViewRight",
  label: "labels.rotateViewRight",
  icon: rotateViewIcon,
  viewMode: true,
  navigation: true,
  isCommand: true,
  predicate: isViewRotationEnabled,
  perform: (_elements, _appState, _value, app) => {
    app.rotate.turnToNextStep(1);
    return false;
  },
});

export const actionResetViewRotation = register({
  name: "resetViewRotation",
  label: "labels.resetViewRotation",
  viewMode: true,
  navigation: true,
  isCommand: true,
  predicate: isViewRotationEnabled,
  perform: (_elements, _appState, _value, app) => {
    app.rotate.turnToUpright();
    return false;
  },
});
