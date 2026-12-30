/** MyOC: where the buttons on images go. All sizes are CSS px, in the
 * coords of the editor container. */

/** the height of a button, and the width of one with an icon only */
export const IMAGE_BUTTON_SIZE = 30;
export const IMAGE_BUTTON_GAP = 4;
/** between a button and the corner of its image */
export const IMAGE_BUTTON_INSET = 6;
/** a smaller image (or a smaller part of it in the view) has no buttons */
const MIN_IMAGE_SIZE = 48;

/** The strips of the view for the toolbars of the editor and of the host. No
 * button goes there: it would be under a toolbar. */
export const TOOLBAR_STRIPS = {
  desktop: { top: 64, bottom: 64 },
  phone: { top: 120, bottom: 110 },
};

export type ImageButtonStack = {
  id: string;
  /** the box around the image on screen */
  left: number;
  top: number;
  right: number;
  bottom: number;
  /** one for each button */
  labels: readonly string[];
};

export type PlacedImageButtonStack = {
  id: string;
  /** the bottom right corner of the stack */
  right: number;
  bottom: number;
  /** icons only */
  compact: boolean;
};

/** The most that a button can take: wide enough for each letter of the label.
 * The button gets it as its `max-width`, so the layout can rely on it. */
export const getImageButtonMaxWidth = (label: string, compact: boolean) =>
  compact ? IMAGE_BUTTON_SIZE : 40 + label.length * 9;

/**
 * Puts the buttons of each image in its bottom right corner on screen, or in
 * that of the part between the toolbars. Buttons never cover each other: the image in
 * front keeps its corner, and the buttons of an image behind it move up.
 *
 * @param stacks in the order of the scene, the front one last
 */
export const layoutImageButtons = (
  stacks: readonly ImageButtonStack[],
  view: { width: number; height: number },
  strips: { top: number; bottom: number },
): PlacedImageButtonStack[] => {
  type Rect = { left: number; top: number; right: number; bottom: number };
  const taken: Rect[] = [];
  const placed: PlacedImageButtonStack[] = [];

  for (let index = stacks.length - 1; index >= 0; index--) {
    const { id, labels, ...image } = stacks[index];
    const left = Math.max(image.left, 0);
    const top = Math.max(image.top, strips.top);
    const right = Math.min(image.right, view.width);
    const bottom = Math.min(image.bottom, view.height - strips.bottom);
    if (right - left < MIN_IMAGE_SIZE || bottom - top < MIN_IMAGE_SIZE) {
      continue;
    }

    const widthOf = (compact: boolean) =>
      Math.max(
        ...labels.map((label) => getImageButtonMaxWidth(label, compact)),
      );
    const compact = widthOf(false) > right - left - 2 * IMAGE_BUTTON_INSET;
    const height =
      labels.length * (IMAGE_BUTTON_SIZE + IMAGE_BUTTON_GAP) - IMAGE_BUTTON_GAP;
    const rect: Rect = {
      left: right - IMAGE_BUTTON_INSET - widthOf(compact),
      right: right - IMAGE_BUTTON_INSET,
      top: bottom - IMAGE_BUTTON_INSET - height,
      bottom: bottom - IMAGE_BUTTON_INSET,
    };

    // each step moves it above one more stack, so this ends
    for (;;) {
      const blocker = taken.find(
        (other) =>
          rect.left < other.right + IMAGE_BUTTON_GAP &&
          other.left < rect.right + IMAGE_BUTTON_GAP &&
          rect.top < other.bottom + IMAGE_BUTTON_GAP &&
          other.top < rect.bottom + IMAGE_BUTTON_GAP,
      );
      if (!blocker) {
        break;
      }
      rect.bottom = blocker.top - IMAGE_BUTTON_GAP;
      rect.top = rect.bottom - height;
    }
    // no room in the view
    if (rect.top < strips.top) {
      continue;
    }
    taken.push(rect);
    placed.push({ id, right: rect.right, bottom: rect.bottom, compact });
  }

  return placed;
};
