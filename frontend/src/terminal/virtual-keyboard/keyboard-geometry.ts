// Overlap math between the floating keyboard and a terminal pane. The shift
// moves terminal content up by exactly the occluded amount so nothing the
// keyboard covers is lost, while the terminal grid and PTY size stay fixed.
export interface RectLike {top: number; bottom: number; left: number; right: number; height: number}

export function computeOverlapShift(host: RectLike | null, keyboard: RectLike | null): number {
  if (!host || !keyboard || host.height <= 0) return 0;
  const horizontal = Math.min(host.right, keyboard.right) - Math.max(host.left, keyboard.left);
  if (horizontal <= 0) return 0;
  const overlap = Math.min(host.bottom, keyboard.bottom) - Math.max(host.top, keyboard.top);
  if (overlap <= 0) return 0;
  // Never push the whole pane away: keep at least a few rows of content in
  // view even if a freely resized keyboard covers most of it.
  return Math.round(Math.min(overlap, Math.max(0, host.height - 48)));
}
