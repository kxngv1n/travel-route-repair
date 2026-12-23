/** WGS84 coordinate in decimal degrees. */
export interface Coord {
  lat: number;
  lng: number;
}

/** The six slot categories the itinerary engine produces. "식사" (meal) gets special treatment. */
export type Category = "자연" | "식사" | "관광" | "힐링" | "쇼핑" | "액티비티";

export const MEAL: Category = "식사";

/** One stop in a day. `coord` is optional: un-geocoded slots are never dropped on geometry. */
export interface Slot {
  name: string;
  category: Category | string;
  time?: string;
  cost?: number;
  coord?: Coord;
}

/** One day of an itinerary, typically produced by an LLM and then geocoded. */
export interface DayPlan {
  day: number;
  /** Zone the *code* assigned to this day. Preferred for judging. */
  assignedZone?: string;
  /** Zone label echoed back by the LLM (often shortened, e.g. "신주쿠 교엔"). Display only. */
  zone?: string;
  /** City override for day trips (e.g. a Kamakura day inside a Tokyo trip). */
  city?: string;
  slots: Slot[];
  dayCost?: number;
}

/** Why a slot was removed. Typed so callers can count, log or re-fill by reason. */
export type DropReason =
  | "zone-miss"      // outside the assigned zone's tolerance
  | "meal-poisoned"  // a meal more than 100 km off route: a geocoding error, not a taste choice
  | "meal-detour"    // a meal that drags the route across the city
  | "long-leg"       // a non-meal hop longer than the leg limit
  | "backtrack";     // returns to an area the day already left (A → B → A)

export interface Drop {
  index: number;
  name: string;
  reason: DropReason;
  /** The distance (km) that triggered the rule. */
  km: number;
}

export interface RepairResult {
  day: DayPlan;
  dropped: Drop[];
}

export type ViolationType = "isolated" | "day-too-wide" | "zone-miss";

export interface Violation {
  type: ViolationType;
  slotIndex: number;
  km: number;
  message: string;
}
