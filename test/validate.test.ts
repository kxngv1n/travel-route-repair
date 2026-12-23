import { test } from "node:test";
import assert from "node:assert/strict";
import { validateDay } from "../src/validate.ts";
import { repairDay } from "../src/repair.ts";
import { zoneTolerance } from "../src/zones.ts";
import type { DayPlan } from "../src/types.ts";
import { tokyoDay } from "../examples/tokyo-day.ts";

const line = (step: number, n: number): DayPlan => ({
  day: 1,
  slots: Array.from({ length: n }, (_, i) => ({ name: `P${i}`, category: "관광", coord: { lat: 35.65 + i * step, lng: 139.7 } })),
});

test("a chain (5 km hops) is invisible to nearest-neighbour but caught by span", () => {
  const v = validateDay(line(0.045, 4), { destination: "도쿄" });
  assert.ok(v.some((x) => x.type === "day-too-wide"));
  assert.ok(!v.some((x) => x.type === "isolated"));
});

test("a compact day passes", () => {
  assert.equal(validateDay(line(0.008, 3), { destination: "도쿄" }).length, 0);
});

test("an isolated stop is flagged", () => {
  const d: DayPlan = { day: 1, slots: [
    { name: "A", category: "관광", coord: { lat: 37.5, lng: 127.0 } },
    { name: "B", category: "관광", coord: { lat: 37.505, lng: 127.0 } },
    { name: "섬", category: "관광", coord: { lat: 37.7, lng: 127.0 } },
  ] };
  assert.ok(validateDay(d).some((v) => v.type === "isolated" && v.slotIndex === 2));
});

test("fewer than three located slots is not enough evidence", () => {
  assert.equal(validateDay(line(0.2, 2)).length, 0);
});

test("repair → validate: the demo day goes from violations to none", () => {
  assert.ok(validateDay(tokyoDay, { destination: "도쿄" }).length > 0);
  const { day } = repairDay(tokyoDay, { destination: "도쿄" });
  assert.deepEqual(validateDay(day, { destination: "도쿄" }), []);
});

test("zone tolerance: two-area labels get extra room, and everything is capped at 75% of the span limit", () => {
  assert.equal(zoneTolerance({ radius: 1 }, "종로"), 4);
  assert.equal(zoneTolerance({ radius: 1 }, "강남/잠실"), 6);           // 4 + 2.5 = 6.5 → capped at 6
  assert.equal(zoneTolerance({ radius: 5 }, "제주 서부", true), 12);
  assert.equal(zoneTolerance({ radius: 9 }, "제주 동부", true), 18.75);  // 20 → capped at 25 × 0.75
});
