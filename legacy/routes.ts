import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import type { UsageEvent } from "./usage.ts";
import type { DayPlan, EnginePlan } from "./engine.ts";
import { CACHE_TTL_MS, expiresAt } from "./cacheTtl.ts";
// TRANSIT을 물어볼 가치가 있는 목적지·거리인지 판정(국가별 실측 근거는 그 파일 주석).
// 순수 로직이라 cityCoords에 둔다 — routes.ts는 외부 SDK를 임포트해 단위 테스트가 안 걸린다.
import { transitWorthAsking } from "./cityCoords.ts";

const CACHE_VER = "v5"; // 모드 선택 로직 변경 시 올려 캐시 자연 무효화 (v5: 시내 폴백 차량→대중교통 추정)

interface RouteInfo {
  mode: string;           // primary(대표) 이동수단: walk | transit | drive
  durationMin: number;    // primary 소요(분)
  distanceText: string;
  summary: string;        // primary 요약(예: "지하철 긴자선", "도보", "차량")
  walkMin?: number;       // 도보 소요(있을 때) — 프론트 15분 규칙·토글용
  transitMin?: number;    // 대중교통 소요(있을 때) — 프론트 토글용
  transitSummary?: string;// 대중교통 노선 요약(있을 때, 예: "지하철 긴자선")
}

function fmtDistance(m: number): string {
  if (m < 1000) return `${Math.round(m / 10) * 10}m`;
  return `${(m / 1000).toFixed(1)}km`;
}

// 두 좌표 직선거리(m) — 짧은 구간은 대중교통 대신 도보로 안내하기 위한 사전 판단용
function haversineM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371000;
  const dLat = (b.lat - a.lat) * Math.PI / 180;
  const dLng = (b.lng - a.lng) * Math.PI / 180;
  const s = Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

const VEHICLE_KO: Record<string, string> = {
  BUS: "버스", SUBWAY: "지하철", METRO_RAIL: "지하철", HEAVY_RAIL: "기차",
  RAIL: "기차", HIGH_SPEED_TRAIN: "고속열차", LONG_DISTANCE_TRAIN: "기차",
  TRAM: "트램", MONORAIL: "모노레일", FERRY: "페리", CABLE_CAR: "케이블카",
};

// ⚠️ 필드 마스크가 곧 SKU 등급이다 — 요청한 필드 중 가장 비싼 것이 그 호출의 단가를 정한다.
//   routes.duration / distanceMeters 만 = Essentials($5/1K)
//   routes.legs.steps.* 를 하나라도 요청하면 = Pro($10/1K)
//
// 도보·차량 응답은 duration과 distanceMeters만 읽는데(아래 92~93줄) 여태 Pro 마스크를 함께
// 보내 두 배를 내고 있었다. 노선명(`지하철 2호선`)이 필요한 건 TRANSIT뿐이다.
const ROUTE_MASK_BASIC = "routes.duration,routes.distanceMeters";
const ROUTE_MASK_TRANSIT = ROUTE_MASK_BASIC +
  ",routes.legs.steps.travelMode" +
  ",routes.legs.steps.transitDetails.transitLine.nameShort" +
  ",routes.legs.steps.transitDetails.transitLine.name" +
  ",routes.legs.steps.transitDetails.transitLine.vehicle.type";

// Routes API computeRoutes 1회 호출. 실패/무경로 시 null.
async function computeRoute(
  from: { lat: number; lng: number },
  to: { lat: number; lng: number },
  travelMode: "TRANSIT" | "WALK" | "DRIVE",
  apiKey: string,
): Promise<RouteInfo | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask": travelMode === "TRANSIT" ? ROUTE_MASK_TRANSIT : ROUTE_MASK_BASIC,
      },
      body: JSON.stringify({
        origin: { location: { latLng: { latitude: from.lat, longitude: from.lng } } },
        destination: { location: { latLng: { latitude: to.lat, longitude: to.lng } } },
        travelMode,
        languageCode: "ko",
        units: "METRIC",
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      console.error(`routes 실패 (${res.status}, ${travelMode})`);
      return null;
    }
    const data = await res.json();
    const route = data.routes?.[0];
    if (!route) return null;

    const durationMin = Math.max(1, Math.round(parseInt(String(route.duration ?? "0s"), 10) / 60));
    const distanceText = fmtDistance(route.distanceMeters ?? 0);

    if (travelMode === "TRANSIT") {
      // 첫 대중교통 구간의 노선명/차종을 대표로 사용
      const steps = (route.legs ?? []).flatMap((l: { steps?: unknown[] }) => l.steps ?? []);
      const transitStep = steps.find((s: { travelMode?: string }) => s.travelMode === "TRANSIT") as
        | { transitDetails?: { transitLine?: { nameShort?: string; name?: string; vehicle?: { type?: string } } } }
        | undefined;
      if (transitStep?.transitDetails) {
        const line = transitStep.transitDetails.transitLine;
        const vehicle = VEHICLE_KO[line?.vehicle?.type ?? ""] ?? "대중교통";
        const lineName = line?.nameShort || line?.name || "";
        const summary = lineName ? `${vehicle} ${lineName}` : vehicle;
        return { mode: "transit", durationMin, distanceText, summary };
      }
      // 대중교통 구간이 없으면(가까운 거리) 도보로 간주
      return { mode: "walk", durationMin, distanceText, summary: "도보" };
    }
    if (travelMode === "WALK") return { mode: "walk", durationMin, distanceText, summary: "도보" };
    return { mode: "drive", durationMin, distanceText, summary: "차량" };
  } catch (e) {
    console.error(`routes 예외 (${travelMode}):`, String(e));
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

// 차량 소요 추정(직선거리 기반). Routes API DRIVE 모드가 이 프로젝트에서 빈 응답을 줘서
// 대중교통이 비현실적인 구간(제주·시외 등)은 추정값으로 대체한다. (추가 API 호출 없음)
function driveEstimate(straightM: number): RouteInfo {
  const roadKm = (straightM / 1000) * 1.3; // 실제 도로는 직선의 ~1.3배
  const durationMin = Math.max(5, Math.round((roadKm / 40) * 60)); // 평균 40km/h(시내+국도 혼합)
  return { mode: "drive", durationMin, distanceText: `약 ${fmtDistance(roadKm * 1000)}`, summary: "차량" };
}

// 이 거리 미만은 Google에 묻지 않는다 — 도보가 자명하고 오차가 제품을 바꾸지 않는다.
const WALK_ONLY_M = 900;

// 도보 소요 추정(직선거리 기반). 실제 보행로는 직선의 ~1.25배, 보행 속도 4.5km/h.
// 원래 900m 미만 조회 실패 시의 폴백이었는데, 그 구간은 이제 이 값을 그대로 쓴다(호출 0).
function walkEstimate(straightM: number): RouteInfo {
  const walkKm = (straightM / 1000) * 1.25;
  // 하한은 1분 — 3분으로 두면 40m도 "도보 3분"으로 떠 신뢰를 깎는다(2026-08-10 관찰: 40m·60m·140m가 전부 3분)
  const walkMin = Math.max(1, Math.round((walkKm / 4.5) * 60));
  return { mode: "walk", durationMin: walkMin, distanceText: `약 ${fmtDistance(walkKm * 1000)}`, summary: "도보", walkMin };
}

// 대중교통 소요 추정(직선거리 기반). 구글 TRANSIT 데이터가 부실한 지역(특히 한국)에서
// 시내 구간까지 차량으로 떨어지는 문제 보정 — 여행자 다수는 뚜벅이(지하철·버스)가 현실.
// 18km/h(도심 대중교통 체감 속도) + 대기·환승 8분. 시외 장거리(12km 초과)만 차량 추정 유지.
function transitEstimate(straightM: number): RouteInfo {
  const km = (straightM / 1000) * 1.25;
  const durationMin = Math.max(10, Math.round((km / 18) * 60) + 8);
  return { mode: "transit", durationMin, distanceText: `약 ${fmtDistance(km * 1000)}`, summary: "대중교통 (추정)" };
}

// 이동수단을 고른다 (현실성 최우선). 도보/대중교통 소요를 함께 담아 프론트에서 토글·15분 규칙에 쓴다.
//  - 900m 미만: 도보만
//  - 900m~1.8km: 도보 15분 규칙 판단을 위해 도보 + 대중교통 둘 다 조회
//  - 1.8km 이상: 도보 무의미(22분+) → 대중교통 우선, 비현실적/없으면 차량 추정
//  primary(대표): 도보 15분 이내면 도보, 아니면 대중교통, 그것도 없으면 도보/차량.
async function bestRoute(
  from: { lat: number; lng: number },
  to: { lat: number; lng: number },
  apiKey: string,
  destination?: string,
): Promise<{ info: RouteInfo | null; calls: number }> {
  const d = haversineM(from, to);
  const km = d / 1000;

  // 짧은 구간(900m 미만): API를 부르지 않고 로컬 추정으로 끝낸다.
  //
  // 이 거리는 어차피 걸어서 3~13분이고, 사용자가 보는 건 "도보 N분" 한 줄이다.
  // Google이 11분이라 하든 우리가 13분이라 하든 일정 구성도 사용자의 선택도 바뀌지 않는다 —
  // 정확도를 돈 주고 사도 제품에 아무 차이를 만들지 못하는 구간이다.
  // 게다가 아래 추정식은 원래 '조회 실패 폴백'으로 이미 쓰던 것이라 새 로직이 아니다.
  // 실측(2026-08-03, 저장 일정 666레그): 전체의 29.6%가 여기 해당 → Routes 호출 약 26% 감소.
  if (d < WALK_ONLY_M) return { info: walkEstimate(d), calls: 0 };

  // 중거리는 도보+대중교통 병렬 조회, 장거리는 대중교통만.
  // 단 대중교통 데이터가 없는 나라·거리대는 아예 묻지 않는다(위 transitWorthAsking 실측 근거) —
  // 물어봐도 빈 응답이 오고 아래 로직이 어차피 추정으로 떨어뜨린다. 출력은 그대로, 호출만 준다.
  const wantWalk = d < 1800;
  const wantTransit = transitWorthAsking(destination, d);
  const [walkRaw, transitRaw] = await Promise.all([
    wantWalk ? computeRoute(from, to, "WALK", apiKey) : Promise.resolve(null),
    wantTransit ? computeRoute(from, to, "TRANSIT", apiKey) : Promise.resolve(null),
  ]);
  const calls = (wantWalk ? 1 : 0) + (wantTransit ? 1 : 0);

  // 대중교통 응답이 실제로는 도보면 도보로 흡수
  const walk = walkRaw?.mode === "walk" ? walkRaw : (transitRaw?.mode === "walk" ? transitRaw : null);
  let transit = transitRaw?.mode === "transit" ? transitRaw : null;
  const transitOk = transit && transit.durationMin <= 70 && (km < 3 || transit.durationMin / km <= 8);
  if (!transitOk) transit = null;

  const walkMin = walk?.durationMin;
  const transitMin = transit?.durationMin;
  const transitSummary = transit?.summary;

  let primary: RouteInfo;
  if (walkMin != null && walkMin <= 15) primary = walk!;       // 도보 15분 이내 → 도보 대표
  else if (transit) primary = transit;                          // 아니면 대중교통
  else if (walk) primary = walk;                                // 대중교통 없으면 도보
  else if (d <= 12000) primary = transitEstimate(d);            // 시내 구간은 뚜벅이 추정(차량 X)
  else primary = driveEstimate(d);                              // 시외 장거리만 차량 추정

  return { info: { ...primary, walkMin, transitMin, transitSummary }, calls };
}

// 한 Day의 연속 슬롯 사이 실제 경로를 보강. 좌표 있는 쌍만 계산하고 결과는 30일 캐싱.
export async function enrichDayRoutes(day: DayPlan, destination?: string, usage?: UsageEvent[]): Promise<void> {
  const apiKey = Deno.env.get("GOOGLE_PLACES_API_KEY") ?? "";
  if (!apiKey) return;

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
  );

  const slots = day.slots ?? [];
  let calls = 0;

  for (let i = 1; i < slots.length; i++) {
    const from = slots[i - 1].coord;
    const to = slots[i].coord;
    if (!from || !to) continue;

    // 짧은 구간은 계산이 즉시 끝나므로 캐시(DB 왕복 2회)조차 거치지 않는다 — 비용도 지연도 준다.
    const straightM = haversineM(from, to);
    if (straightM < WALK_ONLY_M) {
      slots[i].routeFromPrev = walkEstimate(straightM);
      continue;
    }

    // 좌표를 소수점 4자리로 반올림해 캐시 키 생성(동일 구간 재사용)
    const k = (c: { lat: number; lng: number }) => `${c.lat.toFixed(4)},${c.lng.toFixed(4)}`;
    const cacheKey = `${k(from)}>${k(to)}:${CACHE_VER}`;

    // 만료 판정은 DB가 한다(expires_at) — 만료 행은 아예 안 넘어온다.
    const { data: cached } = await supabase
      .from("route_cache")
      .select("data")
      .eq("cache_key", cacheKey)
      .gt("expires_at", new Date().toISOString())
      .maybeSingle();

    let info: RouteInfo | null = null;
    if (cached) {
      info = cached.data as RouteInfo;
    } else {
      const res = await bestRoute(from, to, apiKey, destination);
      calls += res.calls;
      info = res.info;
      if (info) {
        await supabase.from("route_cache").upsert({
          cache_key: cacheKey,
          data: info,
          created_at: new Date().toISOString(),
          expires_at: expiresAt(CACHE_TTL_MS.route),
        });
      }
    }

    if (info) {
      slots[i].routeFromPrev = info;
    }
  }

  if (calls > 0) usage?.push({ provider: "google_routes", model: "compute_routes", requests: calls });
}

// 전체 일정 경로 보강(검증 통과 후). 스트리밍 때 이미 계산된 구간은 route_cache 적중만 일어나 빠르게 끝남.
// 최종 result는 finalDays(스트리밍과 다른 객체)를 쓰므로 여기서 한 번 더 채워줘야 routeFromPrev가 남는다.
export async function enrichPlanRoutes(plan: EnginePlan, destination?: string, usage?: UsageEvent[]): Promise<void> {
  for (const day of plan.days ?? []) {
    await enrichDayRoutes(day, destination, usage);
  }
}
