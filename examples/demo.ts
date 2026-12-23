// Run: node examples/demo.ts
import { repairDay, validateDay, planDayLegs, pathKm, spanKm } from "../src/index.ts";
import { tokyoDay, destination } from "./tokyo-day.ts";

const fmt = (n: number) => n.toFixed(1).padStart(6);

const before = validateDay(tokyoDay, { destination });
const { day, dropped } = repairDay(tokyoDay, { destination });
const after = validateDay(day, { destination });

const local = (d: typeof tokyoDay) => d.slots.map((s) => s.coord).filter((c) => c && c.lng > 139);

console.log(`\n■ ${destination} Day ${tokyoDay.day} · zone ${tokyoDay.assignedZone}\n`);
console.log("Dropped:");
for (const d of dropped) console.log(`  - ${d.name.padEnd(12)} ${d.reason.padEnd(14)} ${d.km} km`);

console.log("\nValidator:");
console.log(`  before  ${before.length} violations  (${[...new Set(before.map((v) => v.type))].join(", ")})`);
console.log(`  after   ${after.length} violations`);

console.log("\nGeometry (Tokyo-side stops):");
console.log(`  path   ${fmt(pathKm(local(tokyoDay)))} km → ${fmt(pathKm(local(day)))} km`);
console.log(`  span   ${fmt(spanKm(local(tokyoDay)))} km → ${fmt(spanKm(local(day)))} km`);

console.log("\nLegs after repair (offline mode choice + paid queries we would make):");
let calls = 0;
for (const leg of planDayLegs(day, destination)) {
  const q = (leg.queries.walk ? 1 : 0) + (leg.queries.transit ? 1 : 0);
  calls += q;
  console.log(`  ${leg.from} → ${leg.to}`.padEnd(30) + `${String(leg.meters).padStart(5)} m  ${leg.route.mode.padEnd(7)} ${String(leg.route.durationMin).padStart(3)} min  API calls: ${q}`);
}
console.log(`  total paid calls: ${calls} (naive: ${planDayLegs(day, destination).length * 2})\n`);
