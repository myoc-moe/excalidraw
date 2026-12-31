/** MyOC: where the buttons on images go. All sizes are CSS px, in the
 * coords of the editor container. */

/** the height of the pill that shows, and the width of one with an icon only */
export const IMAGE_BUTTON_PILL_SIZE = 30;

export type ImageButtonMetrics = {
  /** the height of a button, and the width of one with an icon only */
  size: number;
  /** between buttons */
  gap: number;
  /** between a button and the corner of its image */
  inset: number;
};

/** On a touch screen, the button is larger than its pill: a finger needs 44 px.
 * The layout knows that size, so that no button takes the tap of another. */
export const IMAGE_BUTTON_METRICS: Record<
  "mouse" | "touch",
  ImageButtonMetrics
> = {
  mouse: { size: IMAGE_BUTTON_PILL_SIZE, gap: 4, inset: 6 },
  touch: { size: 44, gap: 0, inset: 0 },
};

/** a smaller image (or a smaller part of it in the view) has no buttons */
const MIN_IMAGE_SIZE = 48;

type Box = { left: number; top: number; right: number; bottom: number };

export type ViewStrips = Box;

/** the corners of a convex shape, in order */
export type Outline = readonly (readonly [x: number, y: number])[];

export type ImageButtonStack = {
  /** the image, or the part of it that is drawn. It can be turned. */
  outline: Outline;
  /** one for each button */
  labels: readonly string[];
};

export type PlacedImageButtonStack<T extends ImageButtonStack> = {
  stack: T;
  /** the bottom right corner of the buttons */
  right: number;
  bottom: number;
  /** icons only */
  compact: boolean;
};

/**
 * The strips of the view for the toolbars and the sidebar of the editor, and for
 * those of the host. No button goes there: it would be under them.
 */
export const getToolbarStrips = ({
  isPhone,
  height,
  sidebarWidth,
  isRTL = false,
  hostBottomInset,
}: {
  isPhone: boolean;
  height: number;
  sidebarWidth: number;
  /** the sidebar is on the left then */
  isRTL?: boolean;
  hostBottomInset: number;
}): ViewStrips => ({
  // in landscape, the top of a phone has room for one row only
  top: isPhone && height >= 500 ? 120 : 64,
  left: isRTL ? sidebarWidth : 0,
  right: isRTL ? 0 : sidebarWidth,
  // a phone has two rows at the bottom
  bottom: Math.max(isPhone ? 110 : 64, hostBottomInset),
});

/** The most that a button can take, for the short labels that we use. The button
 * gets it as its `max-width`, so the layout can rely on it. */
export const getImageButtonMaxWidth = (
  label: string,
  compact: boolean,
  { size }: ImageButtonMetrics,
) => (compact ? size : size + 10 + label.length * 9);

const toOutline = ({ left, top, right, bottom }: Box): Outline => [
  [left, top],
  [right, top],
  [right, bottom],
  [left, bottom],
];

/** For each edge of an outline, a function that is positive on the inner side. */
const getSides = (outline: Outline) => {
  const edges = outline.map(
    (a, index) => [a, outline[(index + 1) % outline.length]] as const,
  );
  const area = edges.reduce(
    (sum, [[ax, ay], [bx, by]]) => sum + ax * by - bx * ay,
    0,
  );
  return edges.map(
    ([[ax, ay], [bx, by]]) =>
      ([x, y]: Outline[number]) =>
        ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) * Math.sign(area),
  );
};

/** The part of an outline that is also in another one. Empty when there is
 * none. */
export const intersectOutlines = (outline: Outline, other: Outline): Outline =>
  getSides(other).reduce<Outline>(
    (rest, side) =>
      rest.flatMap((point, index) => {
        const next = rest[(index + 1) % rest.length];
        const a = side(point);
        const b = side(next);
        const part = a / (a - b);
        return [
          ...(a >= 0 ? [point] : []),
          ...(a * b < 0
            ? [
                [
                  point[0] + (next[0] - point[0]) * part,
                  point[1] + (next[1] - point[1]) * part,
                ] as const,
              ]
            : []),
        ];
      }),
    outline,
  );

const getBox = (outline: Outline): Box => {
  const xs = outline.map(([x]) => x);
  const ys = outline.map(([, y]) => y);
  return {
    left: Math.min(...xs),
    top: Math.min(...ys),
    right: Math.max(...xs),
    bottom: Math.max(...ys),
  };
};

/** a point inside, and not on an edge as the middle of the box can be */
const getMiddle = (outline: Outline): Outline[number] => [
  outline.reduce((sum, [x]) => sum + x, 0) / outline.length,
  outline.reduce((sum, [, y]) => sum + y, 0) / outline.length,
];

const contains = (outline: Outline, box: Box) => {
  const corners = toOutline(box);
  return getSides(outline).every((side) =>
    // of rounding
    corners.every(
      (corner) => side(corner) > -1e-6 * Math.abs(box.right) - 1e-3,
    ),
  );
};

/** The place of a box in an outline that is closest to its bottom right corner,
 * on the way there from the middle. */
const findCorner = (
  outline: Outline,
  { width, height, inset }: { width: number; height: number; inset: number },
): Box | null => {
  const { right, bottom } = getBox(outline);
  const [middleX, middleY] = getMiddle(outline);
  const at = (part: number): Box => {
    const x = right - inset - part * (right - inset - middleX - width / 2);
    const y = bottom - inset - part * (bottom - inset - middleY - height / 2);
    return { left: x - width, top: y - height, right: x, bottom: y };
  };
  const fits = (part: number) => {
    const box = at(part);
    return contains(outline, {
      left: box.left - inset,
      top: box.top - inset,
      right: box.right + inset,
      bottom: box.bottom + inset,
    });
  };
  if (fits(0)) {
    return at(0);
  }
  if (!fits(1)) {
    return null;
  }
  let outside = 0;
  let inside = 1;
  for (let step = 0; step < 12; step++) {
    const middle = (outside + inside) / 2;
    if (fits(middle)) {
      inside = middle;
    } else {
      outside = middle;
    }
  }
  return at(inside);
};

/**
 * Puts the buttons of each image in its bottom right corner on screen, or in
 * that of the part between the toolbars. Buttons never cover each other: the
 * image in front keeps its corner, and the buttons of an image behind it move
 * up. Buttons that would leave their image do not show. In a turned image, they
 * go as far to that corner as the image reaches.
 *
 * @param stacks in the order of the scene, the front one last
 */
export const layoutImageButtons = <T extends ImageButtonStack>(
  stacks: readonly T[],
  view: { width: number; height: number },
  strips: ViewStrips,
  metrics: ImageButtonMetrics,
): PlacedImageButtonStack<T>[] => {
  const { size, gap, inset } = metrics;
  const freeBox: Box = {
    left: strips.left,
    top: strips.top,
    right: view.width - strips.right,
    bottom: view.height - strips.bottom,
  };
  if (freeBox.right <= freeBox.left || freeBox.bottom <= freeBox.top) {
    return [];
  }
  const free = toOutline(freeBox);
  const taken: Box[] = [];
  const placed: PlacedImageButtonStack<T>[] = [];

  for (let index = stacks.length - 1; index >= 0; index--) {
    const stack = stacks[index];
    const { labels } = stack;
    const outline = intersectOutlines(stack.outline, free);
    const box = getBox(outline);
    if (
      !outline.length ||
      box.right - box.left < MIN_IMAGE_SIZE ||
      box.bottom - box.top < MIN_IMAGE_SIZE
    ) {
      continue;
    }

    const widthOf = (compact: boolean) =>
      Math.max(
        ...labels.map((label) =>
          getImageButtonMaxWidth(label, compact, metrics),
        ),
      );
    const height = labels.length * (size + gap) - gap;
    const find = (compact: boolean) =>
      findCorner(outline, { width: widthOf(compact), height, inset });
    const full = find(false);
    const compact = !full;
    const rect = full ?? find(true);
    if (!rect) {
      continue;
    }

    // each step moves it above one more stack, so this ends
    for (;;) {
      const blocker = taken.find(
        (other) =>
          rect.left < other.right + gap &&
          other.left < rect.right + gap &&
          rect.top < other.bottom + gap &&
          other.top < rect.bottom + gap,
      );
      if (!blocker) {
        break;
      }
      rect.bottom = blocker.top - gap;
      rect.top = rect.bottom - height;
    }
    if (!contains(outline, rect)) {
      continue;
    }
    taken.push(rect);
    placed.push({ stack, right: rect.right, bottom: rect.bottom, compact });
  }

  return placed;
};
