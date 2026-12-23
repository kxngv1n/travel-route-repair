/**
 * Every threshold the repairer and validator use, in one place.
 *
 * Enforcement (repair.ts) and reporting (validate.ts) read the SAME constants.
 * If they ever diverge, the product shows "violation" on a slot it then keeps;
 * see docs/decisions/0002-one-source-of-truth.md.
 */
export const RULES = {
  /** Max straight-line hop between consecutive non-meal slots in a walkable city. */
  legMaxKm: 8,
  /** Same, for car-first destinations (Jeju, Da Nang, ...). */
  legMaxKmSpread: 25,

  /** A meal may leave the route by this much: walk or one stop, not a cross-town trip. */
  mealDetourKm: 5,
  mealDetourKmSpread: 15,
  /** No city trip has lunch 100 km away. Beyond this the coordinate is wrong, not the taste. */
  mealAbsurdKm: 100,

  /** Re-entering within this radius means "same area again". */
  backtrackKm: 1.2,
  /** ...but only if the day really left in between (some kept stop farther than this). */
  leftZoneKm: 3,

  /** A slot with no neighbour within this distance is isolated. */
  isolatedKm: 12,
  /** Max pairwise distance in one day ("one day, one area"). */
  spanMaxKm: 8,
  spanMaxKmSpread: 25,

  /** Zone tolerance never exceeds this share of the day-span limit. */
  zoneToleranceSpanShare: 0.75,
  /** Only drop zone-misses when the zone has enough inventory to refill the gap. */
  minZoneAssetsForDrop: 20,
} as const;

/** Destinations where a rental car is the default, so distances are looser. */
export const SPREAD_DESTINATIONS = ["제주", "강릉", "여수", "경주", "다낭", "나트랑"] as const;

export function isSpread(...names: Array<string | undefined>): boolean {
  return names.some((n) => !!n && SPREAD_DESTINATIONS.some((d) => n.includes(d)));
}
