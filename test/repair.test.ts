import { test } from "node:test";
import assert from "node:assert/strict";
import { repairDay } from "../src/repair.ts";
import type { DayPlan, Slot } from "../src/types.ts";
import type { ZoneTable } from "../src/zones.ts";
import { tokyoDay } from "../examples/tokyo-day.ts";

const names = (d: DayPlan) => d.slots.map((s) => s.name);
const day = (slots: Slot[], extra: Partial<DayPlan> = {}): DayPlan => ({ day: 1, slots, ...extra });

const BUSAN = { lat: 35.1796, lng: 129.0756 };
const OSAKA = { lat: 34.6654, lng: 135.5061 };

test("demo day: four different defects, four typed drops", () => {
  const { day: fixed, dropped } = repairDay(tokyoDay, { destination: "도쿄" });
  assert.deepEqual(
    dropped.map((d) => [d.name, d.reason]),
    [["신주쿠 소바", "meal-detour"], ["도쿄 타워", "zone-miss"], ["구로몬 시장", "meal-poisoned"], ["나카미세 거리 야경", "backtrack"]],
  );
  assert.deepEqual(names(fixed), ["센소지", "아사쿠사 텐동", "우에노 공원", "도쿄돔 시티", "아메요코 시장"]);
});

test("is pure: the input day is not mutated", () => {
  const snapshot = JSON.stringify(tokyoDay);
  repairDay(tokyoDay, { destination: "도쿄" });
  assert.equal(JSON.stringify(tokyoDay), snapshot);
});

test("recomputes day cost from kept slots", () => {
  const { day: fixed } = repairDay(tokyoDay, { destination: "도쿄" });
  assert.equal(fixed.dayCost, 0 + 1500 + 0 + 2000 + 0);
});

test("meal 400 km away is a geocoding error and so is the next slot sharing its coordinate", () => {
  const { day: fixed, dropped } = repairDay(day([
    { name: "해운대 해수욕장", category: "관광", coord: BUSAN },
    { name: "구로몬 시장", category: "식사", coord: OSAKA },
    { name: "광안리 해변 산책", category: "자연", coord: OSAKA },
  ]), { destination: "부산" });
  assert.deepEqual(names(fixed), ["해운대 해수욕장"]);
  assert.equal(dropped[0].reason, "meal-poisoned");
  assert.equal(dropped[1].reason, "long-leg");
});

test("an ordinary meal a little beyond the leg limit is still allowed", () => {
  const { day: fixed } = repairDay(day([
    { name: "해운대 해수욕장", category: "관광", coord: BUSAN },
    { name: "서면 돼지국밥", category: "식사", coord: { lat: 35.1579, lng: 129.0594 } }, // ~2.8 km
  ]), { destination: "부산" });
  assert.equal(fixed.slots.length, 2);
});

test("an exempted meal never becomes the anchor (exemption must not leak)", () => {
  const { day: fixed, dropped } = repairDay(day([
    { name: "센소지", category: "관광", coord: { lat: 35.7118, lng: 139.7965 } },
    { name: "신주쿠 소바", category: "식사", coord: { lat: 35.6812, lng: 139.6859 } },
    { name: "아사쿠사 카페", category: "식사", coord: { lat: 35.719, lng: 139.7967 } },
    { name: "우에노 공원", category: "자연", coord: { lat: 35.7148, lng: 139.7734 } },
  ], { assignedZone: "아사쿠사/우에노" }), { destination: "도쿄" });
  assert.deepEqual(names(fixed), ["센소지", "아사쿠사 카페", "우에노 공원"]);
  assert.equal(dropped[0].reason, "meal-detour");
});

test("long leg: a non-meal hop over 8 km is dropped in a walkable city", () => {
  const { dropped } = repairDay(day([
    { name: "A", category: "관광", coord: { lat: 37.5, lng: 127.0 } },
    { name: "B", category: "관광", coord: { lat: 37.6, lng: 127.0 } }, // ~11 km
  ]), { destination: "서울" });
  assert.deepEqual(dropped.map((d) => d.reason), ["long-leg"]);
});

test("spread destinations (car-first) allow 25 km legs", () => {
  const { dropped } = repairDay(day([
    { name: "A", category: "관광", coord: { lat: 33.45, lng: 126.5 } },
    { name: "B", category: "관광", coord: { lat: 33.55, lng: 126.5 } }, // ~11 km
  ]), { destination: "제주" });
  assert.equal(dropped.length, 0);
});

test("backtrack only counts if the day actually left the area in between", () => {
  const A = { lat: 35.7148, lng: 139.7967 };
  const near = { lat: 35.7156, lng: 139.7745 };   // ~2 km: not "left"
  const far = { lat: 35.7056, lng: 139.7519 };    // ~4 km: left
  const stayed = repairDay(day([
    { name: "A", category: "관광", coord: A },
    { name: "근처", category: "관광", coord: near },
    { name: "A 다시", category: "관광", coord: { lat: 35.7140, lng: 139.7960 } },
  ]));
  assert.equal(stayed.dropped.length, 0);
  const left = repairDay(day([
    { name: "A", category: "관광", coord: A },
    { name: "멀리", category: "관광", coord: far },
    { name: "A 다시", category: "관광", coord: { lat: 35.7140, lng: 139.7960 } },
  ]));
  assert.deepEqual(left.dropped.map((d) => d.reason), ["backtrack"]);
});

test("slots without coordinates are never dropped on geometry", () => {
  const { dropped } = repairDay(day([
    { name: "A", category: "관광", coord: { lat: 37.5, lng: 127.0 } },
    { name: "좌표 없음", category: "관광" },
    { name: "B", category: "관광", coord: { lat: 37.501, lng: 127.001 } },
  ]));
  assert.equal(dropped.length, 0);
});

// ── zone rule and its two safety valves ──────────────────────────────────────
const zones: ZoneTable = {
  도쿄: {
    "신주쿠/시부야": { lat: 35.66299, lng: 139.70714, radius: 1.39, n: 103 },
    "얇은 권역": { lat: 35.66299, lng: 139.70714, radius: 1.39, n: 10 },
  },
};
const around = (label: string, offsets: Array<[string, number, string?]>): DayPlan =>
  day(offsets.map(([name, dLng, cat]) => ({ name, category: cat ?? "관광", coord: { lat: 35.66299, lng: 139.70714 + dLng } })), { assignedZone: label });

test("zone-miss: a slot outside the zone tolerance is dropped", () => {
  const { day: fixed, dropped } = repairDay(around("신주쿠/시부야", [["A", 0], ["B", 0.01], ["먼곳", 0.07], ["C", 0.02]]), { destination: "도쿄", zones });
  assert.ok(!names(fixed).includes("먼곳"));
  assert.equal(dropped[0].reason, "zone-miss");
});

test("valve 1: when the majority is outside, the zone assignment is wrong — keep the day", () => {
  const { dropped } = repairDay(around("신주쿠/시부야", [["먼1", 0.07], ["먼2", 0.072], ["먼3", 0.074], ["가까운", 0]]), { destination: "도쿄", zones });
  assert.ok(!dropped.some((d) => d.reason === "zone-miss"));
});

test("valve 2: a thin zone (< 20 POIs) has nothing to refill with — don't drop on zone", () => {
  const { dropped } = repairDay(around("얇은 권역", [["A", 0], ["B", 0.01], ["먼곳", 0.07]]), { destination: "도쿄", zones });
  assert.ok(!dropped.some((d) => d.reason === "zone-miss"));
});

test("meals are judged by the detour rule, not the zone circle", () => {
  const { day: fixed } = repairDay(around("신주쿠/시부야", [["앵커", 0.055], ["식당", 0.088, "식사"]]), { destination: "도쿄", zones });
  assert.ok(names(fixed).includes("식당"));
});

test("shortened LLM label ('신주쿠 교엔') still resolves to the zone", () => {
  const d = day([
    { name: "A", category: "관광", coord: { lat: 35.6932, lng: 139.70196 } },
    { name: "B", category: "관광", coord: { lat: 35.6942, lng: 139.70296 } },
    { name: "먼곳", category: "관광", coord: { lat: 35.6932, lng: 139.77 } },
    { name: "C", category: "관광", coord: { lat: 35.6952, lng: 139.70396 } },
  ], { zone: "신주쿠 교엔" });
  const { dropped } = repairDay(d, { destination: "도쿄" });
  assert.equal(dropped[0]?.reason, "zone-miss");
});
