// Synthetic stress test: node scripts/bench.ts [days=5000] [seed=7]
//
// Generates clean days inside real zones, injects exactly one known defect per day,
// then measures (a) recall per defect type, (b) false drops of clean slots, (c) speed.
// Synthetic data, not real traffic. It checks the rules do what they claim at scale.
import { repairDay } from "../src/repair.ts";
import { validateDay } from "../src/validate.ts";
import { ZONES } from "../src/zones.ts";
import type { Coord, DayPlan, DropReason, Slot } from "../src/types.ts";
import { haversineKm as dist } from "../src/geo.ts";

const DAYS = Number(process.argv[2] ?? 5000);
let seed = Number(process.argv[3] ?? 7) >>> 0;
const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
const pick = <T>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)];

const KM_LAT = 1 / 110.574;
const kmLng = (lat: number) => 1 / (111.32 * Math.cos((lat * Math.PI) / 180));
/** Point at `km` from c in a random direction. */
const offset = (c: Coord, km: number): Coord => {
  const a = rnd() * 2 * Math.PI;
  return { lat: c.lat + Math.sin(a) * km * KM_LAT, lng: c.lng + Math.cos(a) * km * kmLng(c.lat) };
};

const zones = Object.entries(ZONES).flatMap(([city, zs]) =>
  Object.entries(zs).filter(([, z]) => z.n >= 20).map(([label, z]) => ({ city, label, z })));
const cities = Object.keys(ZONES);
const CATS = ["관광", "자연", "쇼핑", "힐링", "액티비티"];
const DEFECTS: DropReason[] = ["zone-miss", "meal-detour", "meal-poisoned", "backtrack"];

function cleanDay(z: (typeof zones)[number]["z"]): Slot[] {
  const slots: Slot[] = [];
  const n = 4 + Math.floor(rnd() * 3);
  for (let i = 0; i < n; i++) slots.push({ name: `S${i}`, category: pick(CATS), coord: offset(z, rnd() * z.radius) });
  // A clean day is a sensible route: order stops by greedy nearest-neighbour, not at random
  // (a random order of points 6 km apart is itself a zig-zag, i.e. a real backtrack).
  const ordered: Slot[] = [slots.shift()!];
  while (slots.length) {
    const last = ordered[ordered.length - 1].coord!;
    let best = 0;
    slots.forEach((s, i) => { if (dist(last, s.coord!) < dist(last, slots[best].coord!)) best = i; });
    ordered.push(slots.splice(best, 1)[0]);
  }
  ordered.splice(2, 0, { name: "Lunch", category: "식사", coord: offset(z, rnd() * z.radius) });
  return ordered;
}

const recall: Record<string, { injected: number; caught: number }> = {};
let cleanSlots = 0, falseDrops = 0, violBefore = 0, violAfter = 0, daysCleanAfter = 0;
let elapsed = 0;
const whyFalse: Record<string, number> = {};

for (let d = 0; d < DAYS; d++) {
  const { city, label, z } = pick(zones);
  const slots = cleanDay(z);
  const defect = pick(DEFECTS);
  const bad: Slot = { name: "BAD", category: "관광" };
  const at = 3 + Math.floor(rnd() * (slots.length - 3));

  if (defect === "zone-miss") bad.coord = offset(z, 6.5 + rnd() * 1.5);       // just outside the 6 km tolerance cap
  if (defect === "meal-detour") { bad.category = "식사"; bad.coord = offset(slots[at - 1].coord!, 6 + rnd() * 30); }
  if (defect === "meal-poisoned") {
    bad.category = "식사";
    const other = pick(cities.filter((c) => c !== city));
    const oz = Object.values(ZONES[other])[0];
    bad.coord = offset(oz, rnd());
  }
  if (defect === "backtrack") {
    // leave the area (≥ 3.2 km from the first stop, still inside the zone), then come back to it
    slots.push({ name: "Away", category: "관광", coord: offset(slots[0].coord!, 3.2 + rnd() * 0.6) });
    bad.coord = offset(slots[0].coord!, rnd() * 0.5);
    slots.push(bad);
  } else slots.splice(at, 0, bad);

  const day: DayPlan = { day: 1, assignedZone: label, slots };
  violBefore += validateDay(day, { destination: city }).length;
  const t0 = performance.now();
  const { day: fixed, dropped } = repairDay(day, { destination: city });
  elapsed += performance.now() - t0;
  const v = validateDay(fixed, { destination: city });
  violAfter += v.length;
  if (v.length === 0) daysCleanAfter++;

  const r = (recall[defect] ??= { injected: 0, caught: 0 });
  r.injected++;
  if (dropped.some((x) => x.name === "BAD")) r.caught++;
  const clean = slots.filter((s) => s.name !== "BAD" && s.name !== "Away").length;
  cleanSlots += clean;
  for (const x of dropped) if (x.name !== "BAD" && x.name !== "Away") { falseDrops++; whyFalse[x.reason] = (whyFalse[x.reason] ?? 0) + 1; }
}

const pct = (a: number, b: number) => ((100 * a) / b).toFixed(1) + "%";
console.log(`\nSynthetic days: ${DAYS} · zones: ${zones.length} in ${cities.length} cities · seed ${process.argv[3] ?? 7}\n`);
console.log("defect          injected  caught   recall");
for (const k of DEFECTS) {
  const r = recall[k];
  console.log(`${k.padEnd(15)} ${String(r.injected).padStart(8)} ${String(r.caught).padStart(7)}   ${pct(r.caught, r.injected).padStart(6)}`);
}
console.log(`\nclean slots dropped by mistake: ${falseDrops} / ${cleanSlots} (${pct(falseDrops, cleanSlots)})${falseDrops ? " " + JSON.stringify(whyFalse) : ""}`);
console.log(`validator violations: ${violBefore} → ${violAfter} · days with 0 violations after repair: ${pct(daysCleanAfter, DAYS)}`);
console.log(`repair speed: ${((elapsed / DAYS) * 1000).toFixed(1)} µs / day\n`);
