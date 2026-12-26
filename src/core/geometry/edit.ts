import type { Polygon, Point } from '../model/types';
import { distance, area, validHoles } from './contours';

export type Handle = { polygon: number; hole: number; index: number; edge: boolean };
export function locate(polygons: Polygon[], point: Point, tolerance: number) {
  let best: Handle | undefined,
    nearest = tolerance;
  for (const edge of [false, true]) {
    for (const [polygon, poly] of polygons.entries()) {
      for (let hole = -1; hole < poly.holes.length; hole++) {
        const ring = poly.holes[hole] ?? poly.outer;
        for (const [index, p] of ring.entries()) {
          const d = edge
            ? distance(point, p, ring[(index + 1) % ring.length]!)
            : Math.hypot(p.x - point.x, p.y - point.y);
          if (d <= nearest) {
            nearest = d;
            best = { polygon, hole, index, edge };
          }
        }
      }
    }
    if (best) return best;
  }
}
export function editRing(polygons: Polygon[], handle: Handle, point?: Point) {
  const { polygon, hole, index, edge } = handle;
  const poly = polygons[polygon]!,
    ring = (poly.holes[hole] ?? poly.outer).slice();
  if (!point && ring.length <= 3) return polygons;
  if (point) ring.splice(index + Number(edge), Number(!edge), point);
  else ring.splice(index, 1);
  if (!area(ring)) return polygons;
  const holes = poly.holes.slice();
  if (hole >= 0) holes[hole] = ring;
  const outer = hole < 0 ? ring : poly.outer;
  if (!validHoles(outer, holes, hole)) return polygons;
  const result = polygons.slice();
  result[polygon] = { outer, holes };
  return result;
}
export function translate(
  polygons: Polygon[],
  dx: number,
  dy: number,
  width: number,
  height: number,
) {
  for (const poly of polygons)
    for (const p of poly.outer) {
      dx = Math.max(-p.x, Math.min(width - p.x, dx));
      dy = Math.max(-p.y, Math.min(height - p.y, dy));
    }
  function shift(p: Point) {
    return { x: p.x + dx, y: p.y + dy };
  }
  return polygons.map((poly) => ({
    outer: poly.outer.map(shift),
    holes: poly.holes.map((h) => h.map(shift)),
  }));
}

// Если вырез строго внутри, сохраняем исходные вершины без привязки к сетке пикселей.
export function insertHole(polygons: Polygon[], ring: Point[]) {
  if (polygons.length !== 1) return;
  const poly = polygons[0]!;
  const holes = [...poly.holes, ring];
  if (validHoles(poly.outer, holes, holes.length - 1)) return [{ ...poly, holes }];
}
