import type { Radians } from "@excalidraw/math";

import {
  continueTurn,
  DEFAULT_VIEW_ROTATION_OPTIONS,
  getDragDegrees,
  getNextStepRotation,
  getSettledRotation,
  getTurnRotation,
  getTwistThresholdDegrees,
  isRotationLocked,
  resolveViewRotationOptions,
  startTurn,
  toViewRotation,
} from "./App.rotate";

const { dragSpeed, lockStep, snapRange, twistThreshold } =
  DEFAULT_VIEW_ROTATION_OPTIONS;

const toDegrees = (radians: Radians) => (radians * 180) / Math.PI;

/** the angle of the view after a turn by each of the steps, in degrees */
const turnBy = (
  from: number,
  steps: number[],
  isLocked = false,
  options = DEFAULT_VIEW_ROTATION_OPTIONS,
) =>
  toDegrees(
    getTurnRotation(
      steps.reduce(
        (turn, step) => continueTurn(turn, step, options.snapRange),
        startTurn(toViewRotation(from), options.snapRange),
      ),
      isLocked,
      options,
    ),
  );

describe("MyOC regression: view rotation maths", () => {
  it("turns by half a degree per px, clockwise to the right and up", () => {
    expect(getDragDegrees(40, 0, dragSpeed)).toBe(20);
    expect(getDragDegrees(-40, 0, dragSpeed)).toBe(-20);
    expect(getDragDegrees(0, -40, dragSpeed)).toBe(20);
    expect(getDragDegrees(0, 40, dragSpeed)).toBe(-20);
    expect(getDragDegrees(40, 40, dragSpeed)).toBe(0);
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
      const degrees = getTwistThresholdDegrees(distance, twistThreshold);
      expect((degrees / 360) * Math.PI * distance).toBeCloseTo(25);
    }
    expect(getTwistThresholdDegrees(200, twistThreshold)).toBeCloseTo(14.32, 2);
  });

  it("settles within 5 degrees of a right angle", () => {
    expect(getSettledRotation(toViewRotation(4.9), snapRange)).toBe(0);
    expect(getSettledRotation(toViewRotation(86), snapRange)).toBe(Math.PI / 2);
    expect(getSettledRotation(toViewRotation(-177), snapRange)).toBe(Math.PI);
    expect(getSettledRotation(toViewRotation(-94), snapRange)).toBe(
      -Math.PI / 2,
    );
    expect(getSettledRotation(toViewRotation(5.1), snapRange)).toBeNull();
    expect(getSettledRotation(toViewRotation(45), snapRange)).toBeNull();
  });

  it("goes to the next step of 15 degrees", () => {
    const next = (degrees: number, direction: -1 | 1) =>
      toDegrees(
        getNextStepRotation(toViewRotation(degrees), direction, lockStep),
      );
    expect(next(0, 1)).toBeCloseTo(15);
    expect(next(0, -1)).toBeCloseTo(-15);
    expect(next(22, 1)).toBeCloseTo(30);
    expect(next(22, -1)).toBeCloseTo(15);
    expect(next(-22, -1)).toBeCloseTo(-30);
    expect(next(180, 1)).toBeCloseTo(-165);
    // each step counts, also where radians are not exact
    let rotation = 0 as Radians;
    for (let step = 1; step <= 24; step++) {
      rotation = getNextStepRotation(rotation, 1, lockStep);
      expect(rotation).toBeCloseTo(toViewRotation(step * 15), 10);
    }
  });

  it("uses the options of the host", () => {
    const options = resolveViewRotationOptions({ lockStep: 45, snapRange: 10 });
    expect(turnBy(0, [30], true, options)).toBeCloseTo(45);
    expect(turnBy(30, [-21], false, options)).toBeCloseTo(0);
    const noSnap = resolveViewRotationOptions({ snapRange: 0 });
    expect(turnBy(30, [-29], false, noSnap)).toBeCloseTo(1);
    expect(getSettledRotation(toViewRotation(1), 0)).toBeNull();
  });

  it.each([5.625, 360 / 7, 100 / 3, 360 / 11, 7])(
    "goes on with steps of %s degrees",
    (step) => {
      for (const direction of [-1, 1] as const) {
        let rotation = 0 as Radians;
        for (let count = 1; count * step < 180; count++) {
          rotation = getNextStepRotation(rotation, direction, step);
          expect(toDegrees(rotation)).toBeCloseTo(direction * count * step);
        }
      }
    },
  );

  it("gives the default for a missing or not valid option", () => {
    expect(resolveViewRotationOptions(undefined)).toEqual(
      DEFAULT_VIEW_ROTATION_OPTIONS,
    );
    expect(
      resolveViewRotationOptions({
        dragSpeed: 0,
        lockStep: 0,
        snapRange: -1,
        twistThreshold: NaN,
        showIndicator: undefined,
        indicatorFadeDuration: Infinity,
      }),
    ).toEqual(DEFAULT_VIEW_ROTATION_OPTIONS);
    // everything would be near a right angle, or no step be left
    expect(
      resolveViewRotationOptions({ snapRange: 45, lockStep: 181 }),
    ).toEqual(DEFAULT_VIEW_ROTATION_OPTIONS);
    expect(
      resolveViewRotationOptions({ snapRange: 0, indicatorFadeDuration: 0 }),
    ).toMatchObject({ snapRange: 0, indicatorFadeDuration: 0 });
  });
});
