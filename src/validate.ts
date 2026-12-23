import { haversineKm } from "./geo.ts";
import { RULES, isSpread } from "./rules.ts";
import type { DayPlan, Violation } from "./types.ts";
import { findZone, zoneTolerance } from "./zones.ts";
import type { ZoneTable } from "./zones.ts";

export interface ValidateOptions {
  destination?: string;
  zones?: ZoneTable;
}

/**
 * Report geographic problems in a day without changing it.
 *
 * Three complementary checks. Each catches a shape the others are blind to:
 *  1. isolated      nearest-neighbour > 12 km: one stop stranded far from the rest.
 *  2. day-too-wide  max pairwise distance > 8 km. Needed because (1) cannot see CHAINS:
 *                   four stops 5 km apart span 15 km, yet every stop has a close neighbour.
 *  3. zone-miss     distance from the assigned zone centre > tolerance (same formula
 *                   the repairer enforces with).
 * Fewer than three located slots is too little evidence; nothing is reported.
 */
export function validateDay(day: DayPlan, options: ValidateOptions = {}): Violation[] {
  const pts = day.slots
    .map((s, i) => ({ i, name: s.name, c: s.coord }))
    .filter((p): p is { i: number; name: string; c: { lat: number; lng: number } } => !!p.c);
  if (pts.length < 3) return [];

  const spread = isSpread(options.destination, day.city);
  const out: Violation[] = [];

  for (const p of pts) {
    let nearest = Infinity;
    for (const q of pts) if (q.i !== p.i) nearest = Math.min(nearest, haversineKm(p.c, q.c));
    if (nearest > RULES.isolatedKm) {
      out.push({ type: "isolated", slotIndex: p.i, km: round1(nearest), message: `${p.name}: nearest other stop ${Math.round(nearest)} km away` });
    }
  }

  const spanMax = spread ? RULES.spanMaxKmSpread : RULES.spanMaxKm;
  let span = 0;
  let pair: [string, string] = ["", ""];
  for (let a = 0; a < pts.length; a++) {
    for (let b = a + 1; b < pts.length; b++) {
      const d = haversineKm(pts[a].c, pts[b].c);
      if (d > span) { span = d; pair = [pts[a].name, pts[b].name]; }
    }
  }
  if (span > spanMax) {
    out.push({ type: "day-too-wide", slotIndex: 0, km: round1(span), message: `${pair[0]} ↔ ${pair[1]} ${Math.round(span)} km (limit ${spanMax} km)` });
  }

  const label = day.assignedZone || day.zone;
  const zone = findZone(options.destination, label, options.zones);
  if (zone) {
    const tol = zoneTolerance(zone, label, spread);
    for (const p of pts) {
      const d = haversineKm(zone, p.c);
      if (d > tol) out.push({ type: "zone-miss", slotIndex: p.i, km: round1(d), message: `${p.name}: ${d.toFixed(1)} km from ${label} centre (tolerance ${tol.toFixed(1)} km)` });
    }
  }
  return out;
}

function round1(x: number): number {
  return Math.round(x * 10) / 10;
}
