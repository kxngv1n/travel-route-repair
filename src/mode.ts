import { haversineM } from "./geo.ts";
import type { Coord, DayPlan } from "./types.ts";

/**
 * Travel-mode decision for one leg, separated from the network call.
 *
 * The first version asked Google Routes for every leg, and most of those calls changed
 * nothing the user could see. This module decides (a) which paid queries are worth making and
 * (b) which mode to show, given whatever came back. Both halves are pure functions,
 * so the cost logic is unit-tested without an API key.
 */

export type Mode = "walk" | "transit" | "drive";

export interface RouteInfo {
  mode: Mode;
  durationMin: number;
  distanceM: number;
  /** true when computed locally instead of returned by a routing API. */
  estimated: boolean;
  walkMin?: number;
  transitMin?: number;
}

export const MODE_RULES = {
  /** Below this, walking is obvious and API precision changes nothing: zero calls. */
  walkOnlyM: 900,
  /** Below this, also ask for a walking route so the 15-minute walk rule can apply. */
  walkProbeMaxM: 1800,
  /** Show walking as the primary mode when it takes at most this long. */
  walkPrimaryMaxMin: 15,
  /** Reject implausible transit answers... */
  transitMaxMin: 70,
  /** ...or slower than this many minutes per km beyond 3 km. */
  transitMaxMinPerKm: 8,
  /** Fallback: in-city legs are estimated as transit (most travellers have no car)... */
  cityEstimateMaxM: 12000,
  /** Japan: no transit data via the Routes API; real walking answers top out near 4 km. */
  japanTransitBlindM: 4000,
} as const;

// Google Routes returns no transit for Japan and China (rail licensing).
// Measured on 3,500+ cached legs: Japan ≥ 4 km 0 / 1,161 usable; China 2 / 380.
const JAPAN = ["도쿄", "오사카", "교토", "후쿠오카", "삿포로", "나고야", "히로시마", "나라", "고베", "오키나와", "우지", "가마쿠라", "요코하마", "하코네", "유후인"];
const CHINA = ["베이징", "상하이", "청두", "시안", "광저우", "장가계", "황산", "계림", "쿤밍", "항저우"];

/**
 * Is a TRANSIT query worth paying for at this destination and distance?
 * Unknown destinations default to yes: a missing route costs more than a wasted call.
 * Matching is exact-then-contains, so "도쿄, 일본" still gates.
 */
export function transitWorthAsking(destination: string | undefined, meters: number): boolean {
  const d = destination?.trim();
  if (!d) return true;
  if (CHINA.some((c) => d === c || d.includes(c))) return false;
  if (JAPAN.some((c) => d === c || d.includes(c))) return meters < MODE_RULES.japanTransitBlindM;
  return true;
}

/** Which paid queries to make for a leg of `meters`. */
export function planQueries(meters: number, destination?: string): { walk: boolean; transit: boolean } {
  if (meters < MODE_RULES.walkOnlyM) return { walk: false, transit: false };
  return { walk: meters < MODE_RULES.walkProbeMaxM, transit: transitWorthAsking(destination, meters) };
}

// Local estimates. Detour factors and speeds were calibrated against API answers.
export function estimateWalk(meters: number): RouteInfo {
  const m = meters * 1.25;                                   // footpaths ≈ 1.25 × straight line
  const min = Math.max(1, Math.round((m / 1000 / 4.5) * 60)); // 4.5 km/h; floor 1 min, not 3
  return { mode: "walk", durationMin: min, distanceM: Math.round(m), estimated: true, walkMin: min };
}

export function estimateTransit(meters: number): RouteInfo {
  const m = meters * 1.25;
  const min = Math.max(10, Math.round((m / 1000 / 18) * 60) + 8); // 18 km/h door-to-door + 8 min wait/transfer
  return { mode: "transit", durationMin: min, distanceM: Math.round(m), estimated: true };
}

export function estimateDrive(meters: number): RouteInfo {
  const m = meters * 1.3;                                    // roads ≈ 1.3 × straight line
  const min = Math.max(5, Math.round((m / 1000 / 40) * 60)); // 40 km/h mixed urban/rural
  return { mode: "drive", durationMin: min, distanceM: Math.round(m), estimated: true };
}

/**
 * Pick the mode to show, given the straight-line distance and whatever the API returned.
 * Priority: walk ≤ 15 min → plausible transit → walk → transit estimate (in city) → drive estimate.
 */
export function chooseMode(meters: number, api: { walk?: RouteInfo | null; transit?: RouteInfo | null } = {}): RouteInfo {
  if (meters < MODE_RULES.walkOnlyM) return estimateWalk(meters);

  // A TRANSIT answer that is actually all-walking is a walking answer.
  const walk = api.walk?.mode === "walk" ? api.walk : api.transit?.mode === "walk" ? api.transit : null;
  let transit = api.transit?.mode === "transit" ? api.transit : null;
  const km = meters / 1000;
  if (transit && (transit.durationMin > MODE_RULES.transitMaxMin || (km >= 3 && transit.durationMin / km > MODE_RULES.transitMaxMinPerKm))) {
    transit = null;
  }

  const extras = { walkMin: walk?.durationMin, transitMin: transit?.durationMin };
  if (walk && walk.durationMin <= MODE_RULES.walkPrimaryMaxMin) return { ...walk, ...extras };
  if (transit) return { ...transit, ...extras };
  if (walk) return { ...walk, ...extras };
  if (meters <= MODE_RULES.cityEstimateMaxM) return { ...estimateTransit(meters), ...extras };
  return { ...estimateDrive(meters), ...extras };
}

export interface LegPlan {
  from: string;
  to: string;
  meters: number;
  queries: { walk: boolean; transit: boolean };
  route: RouteInfo;
}

/** Plan every leg of a day offline: what we'd pay for, and what we'd show without paying. */
export function planDayLegs(day: DayPlan, destination?: string): LegPlan[] {
  const legs: LegPlan[] = [];
  let prev: { name: string; coord: Coord } | undefined;
  for (const s of day.slots) {
    if (!s.coord) continue;
    if (prev) {
      const meters = Math.round(haversineM(prev.coord, s.coord));
      legs.push({ from: prev.name, to: s.name, meters, queries: planQueries(meters, destination), route: chooseMode(meters) });
    }
    prev = { name: s.name, coord: s.coord };
  }
  return legs;
}
