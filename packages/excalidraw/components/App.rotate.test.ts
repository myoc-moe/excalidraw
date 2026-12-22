import type { Radians } from "@excalidraw/math";

import {
  continueTurn,
  getDragDegrees,
  getNextStepRotation,
  getSettledRotation,
  getTurnRotation,
  getTwistThresholdDegrees,
  isRotationLocked,
  startTurn,
  toViewRotation,
} from "./App.rotate";

const toDegrees = (radians: Radians) => (radians * 180) / Math.PI;

/** the angle of the view after a turn by each of the steps, in degrees */
const turnBy = (from: number, steps: number[], isLocked = false) =>
  toDegrees(
    getTurnRotation(
      steps.reduce(continueTurn, startTurn(toViewRotation(from))),
      isLocked,
    ),
  );

describe("MyOC regression: view rotation maths", () => {
  it("turns by half a degree per px, clockwise to the right and up", () => {
    expect(getDragDegrees(40, 0)).toBe(20);
    expect(getDragDegrees(-40, 0)).toBe(-20);
    expect(getDragDegrees(0, -40)).toBe(20);
    expect(getDragDegrees(0, 40)).toBe(-20);
    expect(getDragDegrees(40, 40)).toBe(0);
  });

  it("keeps the angle in the range (-180, 180]", () => {
    expect(turnBy(170, [30])).toBeCloseTo(-160);
    expect(turnBy(-170, [-30])).toBeCloseTo(160);
    expect(toViewRotation(-180)).toBe(Math.PI);
    expect(toViewRotation(90)).toBe(Math.PI / 2);
  });

  it("locks when exactly one of the magnet and Ctrl/Cmd is on", () => {
    expect(isRotationLocked(false, false)).toBe(false);
    expect(isRotationLocked(true, false)).toBe(true);
    expect(isRotationLocked(false, true)).toBe(true);
    expect(isRotationLocked(true, true)).toBe(false);
  });

  it("locks to absolute steps of 15 degrees", () => {
    expect(turnBy(0, [7], true)).toBeCloseTo(0);
    expect(turnBy(0, [8], true)).toBeCloseTo(15);
    expect(turnBy(20, [5], true)).toBeCloseTo(30);
    expect(turnBy(-20, [-5], true)).toBeCloseTo(-30);
  });

  it("does not lose the free angle to a lock", () => {
    expect(turnBy(0, [22])).toBeCloseTo(22);
    expect(turnBy(0, [22], true)).toBeCloseTo(15);
  });

  it.each([0, 90, 180, -90])(
    "snaps within 5 degrees of %s, once it was further away",
    (rightAngle) => {
      const rotation = toDegrees(toViewRotation(rightAngle));
      expect(turnBy(rightAngle + 20, [-16])).toBeCloseTo(rotation);
      expect(turnBy(rightAngle + 20, [-24.9])).toBeCloseTo(rotation);
      expect(turnBy(rightAngle - 20, [16])).toBeCloseTo(rotation);
      expect(turnBy(rightAngle + 20, [-14])).toBeCloseTo(
        toDegrees(toViewRotation(rightAngle + 6)),
      );
    },
  );

  it("allows a small tilt away from a right angle", () => {
    expect(turnBy(0, [3])).toBeCloseTo(3);
    expect(turnBy(0, [3, 1])).toBeCloseTo(4);
    // away and back
    expect(turnBy(0, [6, -3])).toBeCloseTo(0);
  });

  it("needs 25 px of travel around the circle between the fingers", () => {
    for (const distance of [80, 200, 400]) {
      const degrees = getTwistThresholdDegrees(distance);
      expect((degrees / 360) * Math.PI * distance).toBeCloseTo(25);
    }
    expect(getTwistThresholdDegrees(200)).toBeCloseTo(14.32, 2);
  });

  it("settles within 5 degrees of a right angle", () => {
    expect(getSettledRotation(toViewRotation(4.9))).toBe(0);
    expect(getSettledRotation(toViewRotation(86))).toBe(Math.PI / 2);
    expect(getSettledRotation(toViewRotation(-177))).toBe(Math.PI);
    expect(getSettledRotation(toViewRotation(-94))).toBe(-Math.PI / 2);
    expect(getSettledRotation(toViewRotation(5.1))).toBeNull();
    expect(getSettledRotation(toViewRotation(45))).toBeNull();
  });

  it("goes to the next step of 15 degrees", () => {
    const next = (degrees: number, direction: -1 | 1) =>
      toDegrees(getNextStepRotation(toViewRotation(degrees), direction));
    expect(next(0, 1)).toBeCloseTo(15);
    expect(next(0, -1)).toBeCloseTo(-15);
    expect(next(22, 1)).toBeCloseTo(30);
    expect(next(22, -1)).toBeCloseTo(15);
    expect(next(-22, -1)).toBeCloseTo(-30);
    expect(next(180, 1)).toBeCloseTo(-165);
    // each step counts, also where radians are not exact
    let rotation = 0 as Radians;
    for (let step = 1; step <= 24; step++) {
      rotation = getNextStepRotation(rotation, 1);
      expect(rotation).toBeCloseTo(toViewRotation(step * 15), 10);
    }
  });
});
