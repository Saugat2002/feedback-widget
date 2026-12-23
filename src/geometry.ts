/** Rectangles and points in screenshot pixels, and the maths between screen and image. */

export type Point = { x: number; y: number };
export type Rect = { x: number; y: number; w: number; h: number };

/** A rectangle from two corners dragged in any direction. */
export function rectFrom(a: Point, b: Point): Rect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(b.x - a.x),
    h: Math.abs(b.y - a.y),
  };
}

/** `r` cut to lie inside `bounds`; null when nothing of it is left. */
export function clampRect(r: Rect, bounds: Rect): Rect | null {
  const x = Math.max(r.x, bounds.x);
  const y = Math.max(r.y, bounds.y);
  const right = Math.min(r.x + r.w, bounds.x + bounds.w);
  const bottom = Math.min(r.y + r.h, bounds.y + bounds.h);
  return right > x && bottom > y ? { x, y, w: right - x, h: bottom - y } : null;
}

/** The scale that fits a `w`×`h` image inside `maxW`×`maxH`, never enlarging it. */
export function fitScale(w: number, h: number, maxW: number, maxH: number): number {
  return Math.min(1, maxW / w, maxH / h);
}

/** A point on the shown canvas (client pixels) as image pixels, given where the canvas
 * sits on screen, how big the shown part of the image is, and where that part starts. */
export function toImagePoint(
  client: Point,
  canvasBox: { left: number; top: number; width: number; height: number },
  view: Rect,
): Point {
  return {
    x: view.x + ((client.x - canvasBox.left) / canvasBox.width) * view.w,
    y: view.y + ((client.y - canvasBox.top) / canvasBox.height) * view.h,
  };
}

/** The ends of an arrow's two head strokes, `size` long, at the `to` end. */
export function arrowHead(from: Point, to: Point, size: number): [Point, Point] {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const spread = Math.PI / 7;
  return [
    { x: to.x - size * Math.cos(angle - spread), y: to.y - size * Math.sin(angle - spread) },
    { x: to.x - size * Math.cos(angle + spread), y: to.y - size * Math.sin(angle + spread) },
  ];
}
