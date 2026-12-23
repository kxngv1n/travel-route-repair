import { haversineKm } from "./geo.ts";
import { RULES, isSpread } from "./rules.ts";
import { MEAL } from "./types.ts";
import type { Coord, DayPlan, Drop, RepairResult, Slot } from "./types.ts";
import { findZone, zoneTolerance } from "./zones.ts";
import type { ZoneCenter, ZoneTable } from "./zones.ts";

export interface RepairOptions {
  /** Trip destination, e.g. "도쿄". Drives zone lookup and the city/spread distance regime. */
  destination?: string;
  /** Inject a custom zone table (tests, other cities). Defaults to the bundled table. */
  zones?: ZoneTable;
}

/**
 * Deterministically repair one day's route. Pure: the input is never mutated.
 *
 * An LLM picks interesting places well and handles geometry poorly. Prompt rules
 * ("stay in one area", "don't go back and forth") are followed most of the time, which at
 * service scale still means a broken day every few itineraries. This pass enforces them in code,
 * after geocoding and before paid routing calls, so dropped slots never cost a Routes request.
 * Removed slots are reported with typed reasons so a later stage can refill them from
 * the candidate pool.
 *
 * Rules, applied in one forward sweep:
 *   1. zone-miss      non-meal slot outside the assigned zone tolerance (with two safety valves)
 *   2. meal-poisoned  meal > 100 km from the route: a geocoding error
 *   3. meal-detour    meal farther than the detour limit from the route
 *   4. long-leg       non-meal hop longer than the leg limit
 *   5. backtrack      non-meal slot re-entering an area the day already left
 */
export function repairDay(input: DayPlan, options: RepairOptions = {}): RepairResult {
  const day: DayPlan = { ...input, slots: input.slots.map((s) => ({ ...s })) };
  const slots = day.slots;
  if (slots.length < 2) return { day, dropped: [] };

  const spread = isSpread(options.destination, day.city);
  const legMax = spread ? RULES.legMaxKmSpread : RULES.legMaxKm;
  const mealDetourMax = spread ? RULES.mealDetourKmSpread : RULES.mealDetourKm;

  // Judge by the zone the code assigned; the LLM's label is a shortened display string.
  const zoneLabel = day.assignedZone || day.zone;
  const zone = findZone(options.destination, zoneLabel, options.zones);
  const zoneOut = zone ? zoneMisses(slots, zone, zoneTolerance(zone, zoneLabel, spread)) : new Map<number, number>();

  const kept: Slot[] = [];
  const dropped: Drop[] = [];
  // The anchor is the last KEPT NON-MEAL position. A meal is a stop on the way, not a move:
  // if an exempted meal became the anchor, its exemption would leak into the next leg
  // (Sensō-ji → lunch in Shinjuku → back to Asakusa would pass as two "short" legs).
  let anchor: Coord | undefined;

  slots.forEach((slot, index) => {
    const c = slot.coord;
    const isMeal = slot.category === MEAL;
    const drop = (reason: Drop["reason"], km: number) => dropped.push({ index, name: slot.name, reason, km: round1(km) });

    if (zoneOut.has(index)) return drop("zone-miss", zoneOut.get(index)!);

    if (c && isMeal && anchor) {
      const d = haversineKm(anchor, c);
      if (d > RULES.mealAbsurdKm) return drop("meal-poisoned", d);
      if (d > mealDetourMax) return drop("meal-detour", d);
    }

    if (c && !isMeal) {
      if (anchor) {
        const d = haversineKm(anchor, c);
        if (d > legMax) return drop("long-leg", d);
      }
      if (isBacktrack(kept, c)) return drop("backtrack", nearestKm(kept, c));
    }

    kept.push(slot);
    if (c && !isMeal) anchor = c;
  });

  if (dropped.length) {
    day.slots = kept;
    day.dayCost = kept.reduce((sum, s) => sum + (Number(s.cost) || 0), 0);
  }
  return { day, dropped };
}

/** Repair every day of a trip. */
export function repairTrip(days: DayPlan[], options: RepairOptions = {}): RepairResult[] {
  return days.map((d) => repairDay(d, options));
}

/**
 * Non-meal slots outside the zone tolerance, with their distance to the centre.
 * Meals are handled by the detour rule instead, so a lunch spot never vanishes for
 * being 300 m past an arbitrary circle.
 *
 * Two safety valves return an empty set:
 *  - a MAJORITY is outside → the zone assignment is wrong, not the slots; dropping would
 *    erase the day. Leave it for the validator to report.
 *  - the zone is THIN (< 20 POIs) → there is nothing to refill the gap with; dropping
 *    would trade a slightly-off stop for a hole in the schedule.
 */
function zoneMisses(slots: Slot[], zone: ZoneCenter, tolerance: number): Map<number, number> {
  const out = new Map<number, number>();
  slots.forEach((s, i) => {
    if (!s.coord || s.category === MEAL) return;
    const d = haversineKm(zone, s.coord);
    if (d > tolerance) out.set(i, d);
  });
  const nonMeal = slots.filter((s) => s.category !== MEAL).length;
  if (out.size * 2 > nonMeal) return new Map();
  if (zone.n < RULES.minZoneAssetsForDrop) return new Map();
  return out;
}

/** A → B → A: c re-enters (within backtrackKm) a kept stop the day later moved away from (> leftZoneKm). */
function isBacktrack(kept: Slot[], c: Coord): boolean {
  return kept.some((earlier, i) => {
    if (!earlier.coord || haversineKm(earlier.coord, c) > RULES.backtrackKm) return false;
    return kept.slice(i + 1).some((mid) => mid.coord && haversineKm(earlier.coord!, mid.coord) > RULES.leftZoneKm);
  });
}

function nearestKm(kept: Slot[], c: Coord): number {
  let best = Infinity;
  for (const s of kept) if (s.coord) best = Math.min(best, haversineKm(s.coord, c));
  return best;
}

function round1(x: number): number {
  return Math.round(x * 10) / 10;
}
