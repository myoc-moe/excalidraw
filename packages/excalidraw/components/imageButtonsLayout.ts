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

export type ViewStrips = { top: number; right: number; bottom: number };

type Box = { left: number; top: number; right: number; bottom: number };

/** the box is the one around the part of the image that is drawn */
export type ImageButtonStack = Box & {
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
  hostBottomInset,
}: {
  isPhone: boolean;
  height: number;
  sidebarWidth: number;
  hostBottomInset: number;
}): ViewStrips => ({
  // in landscape, the top of a phone has room for one row only
  top: isPhone && height >= 500 ? 120 : 64,
  right: sidebarWidth,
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

/**
 * Puts the buttons of each image in its bottom right corner on screen, or in
 * that of the part between the toolbars. Buttons never cover each other: the
 * image in front keeps its corner, and the buttons of an image behind it move
 * up. Buttons that would leave their image do not show.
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
  const taken: Box[] = [];
  const placed: PlacedImageButtonStack<T>[] = [];

  for (let index = stacks.length - 1; index >= 0; index--) {
    const stack = stacks[index];
    const { labels } = stack;
    const left = Math.max(stack.left, 0);
    const top = Math.max(stack.top, strips.top);
    const right = Math.min(stack.right, view.width - strips.right);
    const bottom = Math.min(stack.bottom, view.height - strips.bottom);
    if (right - left < MIN_IMAGE_SIZE || bottom - top < MIN_IMAGE_SIZE) {
      continue;
    }

    const widthOf = (compact: boolean) =>
      Math.max(
        ...labels.map((label) =>
          getImageButtonMaxWidth(label, compact, metrics),
        ),
      );
    const compact = widthOf(false) > right - left - 2 * inset;
    const height = labels.length * (size + gap) - gap;
    const rect: Box = {
      left: right - inset - widthOf(compact),
      right: right - inset,
      top: bottom - inset - height,
      bottom: bottom - inset,
    };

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
    if (rect.top < top) {
      continue;
    }
    taken.push(rect);
    placed.push({ stack, right: rect.right, bottom: rect.bottom, compact });
  }

  return placed;
};
