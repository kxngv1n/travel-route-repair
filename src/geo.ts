import type { Coord } from "./types.ts";

const EARTH_RADIUS_KM = 6371;
const RAD = Math.PI / 180;

/** Great-circle distance in kilometres (haversine). Accurate to well under 1% at city scale. */
export function haversineKm(a: Coord, b: Coord): number {
  const s1 = Math.sin(((b.lat - a.lat) * RAD) / 2);
  const s2 = Math.sin(((b.lng - a.lng) * RAD) / 2);
  const h = s1 * s1 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * s2 * s2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(h));
}

export function haversineM(a: Coord, b: Coord): number {
  return haversineKm(a, b) * 1000;
}

/** Sum of consecutive straight-line legs over the slots that have coordinates. */
export function pathKm(points: Array<Coord | undefined>): number {
  let total = 0;
  let prev: Coord | undefined;
  for (const p of points) {
    if (!p) continue;
    if (prev) total += haversineKm(prev, p);
    prev = p;
  }
  return total;
}

/** Largest pairwise distance: the physical "size" of a day. */
export function spanKm(points: Array<Coord | undefined>): number {
  const pts = points.filter((p): p is Coord => !!p);
  let span = 0;
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) span = Math.max(span, haversineKm(pts[i], pts[j]));
  }
  return span;
}
