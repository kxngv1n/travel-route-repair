import { test } from "node:test";
import assert from "node:assert/strict";
import { chooseMode, planQueries, transitWorthAsking, estimateWalk } from "../src/mode.ts";
import type { RouteInfo } from "../src/mode.ts";

const api = (mode: RouteInfo["mode"], durationMin: number): RouteInfo => ({ mode, durationMin, distanceM: 0, estimated: false });

test("under 900 m: no paid calls, local walking estimate", () => {
  assert.deepEqual(planQueries(899, "서울"), { walk: false, transit: false });
  assert.equal(chooseMode(500).mode, "walk");
});

test("walking estimate floors at 1 minute (40 m must not read '3 min')", () => {
  assert.equal(estimateWalk(40).durationMin, 1);
});

test("900–1800 m asks for both walk and transit; beyond that, transit only", () => {
  assert.deepEqual(planQueries(1200, "서울"), { walk: true, transit: true });
  assert.deepEqual(planQueries(3000, "서울"), { walk: false, transit: true });
});

test("transit gate: Japan only below 4 km, China never, unknown places always", () => {
  assert.equal(transitWorthAsking("도쿄", 3999), true);
  assert.equal(transitWorthAsking("도쿄", 4000), false);
  assert.equal(transitWorthAsking("가마쿠라", 8000), false);
  assert.equal(transitWorthAsking("상하이", 2000), false);
  assert.equal(transitWorthAsking("부산", 9000), true);
  assert.equal(transitWorthAsking("다낭", 9000), true);
  assert.equal(transitWorthAsking("어딘가", 9000), true);
  assert.equal(transitWorthAsking(undefined, 9000), true);
  assert.equal(transitWorthAsking("도쿄, 일본", 9000), false);
  assert.equal(transitWorthAsking(" 도쿄 ", 3000), true);
});

test("walk wins when it is 15 minutes or less", () => {
  const r = chooseMode(1200, { walk: api("walk", 14), transit: api("transit", 12) });
  assert.equal(r.mode, "walk");
  assert.equal(r.transitMin, 12);
});

test("transit wins when walking is longer than 15 minutes", () => {
  assert.equal(chooseMode(1700, { walk: api("walk", 22), transit: api("transit", 12) }).mode, "transit");
});

test("a transit answer that is really all-walking is treated as walking", () => {
  assert.equal(chooseMode(1000, { transit: api("walk", 13) }).mode, "walk");
});

test("implausible transit (too slow per km, or over 70 min) is rejected", () => {
  assert.equal(chooseMode(5000, { transit: api("transit", 60) }).mode, "transit");    // 12 min/km → rejected → estimate
  assert.equal(chooseMode(5000, { transit: api("transit", 60) }).estimated, true);
  assert.equal(chooseMode(9000, { transit: api("transit", 71) }).estimated, true);
});

test("no API data: in-city legs are estimated as transit, intercity as driving", () => {
  assert.equal(chooseMode(8000).mode, "transit");
  assert.equal(chooseMode(30000).mode, "drive");
});
