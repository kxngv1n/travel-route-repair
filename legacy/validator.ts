import type { DayPlan, EnginePlan } from "./engine.ts";
import { sharesLocationKeyword, isMealSlot, NIGHT_AXIS_MIN } from "./names.ts";
import { zoneCenter } from "./zoneCoords.ts";

export interface Violation {
  day: number;
  slot_index: number;
  type: string;
  message: string;
}

export interface ValidationResult {
  passed: boolean;
  violations: Violation[];
}

export const VALID_CATS = ["자연", "식사", "관광", "힐링", "쇼핑", "액티비티"];
export const DUR_RANGES: Record<string, [number, number]> = {
  "식사": [60, 90], "관광": [60, 120], "자연": [90, 180],
  "힐링": [90, 150], "쇼핑": [60, 90], "액티비티": [90, 180],
};

function toMinutes(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

// ── 시간대 상궤 — 관광객 행동 연구 규칙(engine 프롬프트)과 동일 기준의 결정론 검사 ──
// 식사 시작 시간창: 아침 06:30~10:00 / 점심 11:00~14:30 / 저녁 17:00~21:30
const MEAL_WINDOWS: [number, number][] = [[390, 600], [660, 870], [1020, 1290]];
// 야간 전용 명소(야경·야시장·일몰류)가 이 시각 전에 시작하면 위반
const NIGHT_RE = /야경|야시장|일몰|선셋|노을|나이트/;
const NIGHT_EARLIEST = 16 * 60;

// ── 존(권역) 이탈 — 좌표 기반. Google 보강(coord) 후에만 검사 가능 ──
// 하루 슬롯들 중 "다른 모든 슬롯에서 12km 이상 떨어진" 고립 슬롯만 위반(예: 해운대 Day의 감천·다대포·시외).
// 근교 투어처럼 슬롯이 군집(가마쿠라+요코하마)을 이루면 이웃 거리가 짧아 통과. 3개 미만이면 근거 부족으로 생략.
// ⚠ 한계: 같은 도시 안 미세 이탈(해운대 Day의 서면, ~6km)은 정상 도시 일정과 거리 분포가 겹쳐
// 순수 거리로는 오탐 없이 못 잡는다 — 존 이름 지오코딩 확보(지도 P2) 후 조이는 게 다음 단계.
// ZONE_BREAK_KM: 이 날 다른 슬롯들과 이만큼 떨어지면 외톨이로 본다
const ZONE_BREAK_KM = 12;
// 하루 최대이격 상한 — '하루 한 권역'을 크기로 잰다(인접 레그만으로는 체인을 못 잡는다).
const SPAN_MAX_KM = 8;
const SPAN_MAX_KM_SPREAD = 25;
function kmBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371, d = Math.PI / 180;
  const s1 = Math.sin(((b.lat - a.lat) * d) / 2), s2 = Math.sin(((b.lng - a.lng) * d) / 2);
  const h = s1 * s1 + Math.cos(a.lat * d) * Math.cos(b.lat * d) * s2 * s2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// ── candidate_id 화이트리스트 — LLM이 준 ID를 그대로 믿지 않는다 ──────────────
//
// 2026-08-03 실장애의 근본 원인: 부산 일정인데 LLM이 후보 풀에 없는 Place ID를
// candidate_id로 뱉었고, 보강(places.ts)이 그 ID로 Google Details를 사서 오사카
// 장소의 이름·사진·별점·좌표를 슬롯에 덮어썼다. `pid:<id>` 캐시 키엔 도시가 없고
// poi 자산 조회(byId)도 전역이라 아무도 그걸 못 걸렀다.
//
// 목적지 반경 게이트(places.ts)가 피해는 막지만, 그건 잘못된 장소를 *사고 나서*
// 버리는 사후 처리다. 여기서는 애초에 안 산다 — 풀에 없는 id는 'custom'으로 강등해
// 이름 검색 경로(도시 위치 바이어스가 걸린)로 보낸다.
//
// ⚠️ 풀이 비어 있으면(당일치기인데 전용 풀 수집 실패 등) 전부 강등된다. 그게 맞다 —
//    그라운딩이 없는 상태에서 LLM이 내놓은 ID는 신뢰할 근거가 전혀 없다.
/**
 * 풀에 없는 candidate_id를 'custom'으로 강등한다. day를 직접 수정하고,
 * 강등된 슬롯 설명 목록을 반환한다(빈 배열이면 전부 정상).
 */
export function sanitizeCandidateIds(day: DayPlan, allowedIds: Set<string>): string[] {
  const demoted: string[] = [];
  for (const slot of day.slots ?? []) {
    const id = (slot as { candidate_id?: unknown }).candidate_id;
    if (typeof id !== "string" || id === "custom" || !id) continue;
    if (allowedIds.has(id)) continue;
    demoted.push(`${slot.name}(${id.slice(0, 12)}…)`);
    (slot as { candidate_id?: string }).candidate_id = "custom";
  }
  return demoted;
}

// ── 좌표 기반 동선 수리 — 프롬프트 지시만으로 못 막는 과이동 레그·백트래킹(A→B→A)을 결정론 제거 ──
// 호출 시점: enrich(coord 주입) 직후·Routes 경로 계산 전 — 드롭될 슬롯에 경로 비용을 쓰지 않게.
// 식사 슬롯은 끼니 증발 방지를 위해 드롭하지 않는다(잔여 위반은 validateDayGeo가 정직하게 보고).
const LEG_MAX_KM = 8;        // 도시 여행 기준 인접 슬롯 간 직선거리 상한
const LEG_MAX_KM_SPREAD = 25; // 차량 이동이 기본인 광역 목적지
const SPREAD_DESTS = ["제주", "강릉", "여수", "경주", "다낭", "나트랑"];
const BACKTRACK_KM = 1.2;    // 이 반경 안 재진입이면 같은 구역으로 본다
const LEFT_ZONE_KM = 3;      // 중간에 이만큼 벗어났으면 '구역을 떠났다'
// 식사 슬롯의 절대 상한 — '끼니 증발 방지' 예외가 데이터 오염까지 봐주면 안 된다.
// 2026-08-03 실장애: 부산 일정의 식사 슬롯이 오사카(약 330km) 좌표를 받았는데 식사라서
// 이 검사를 통째로 건너뛰었고, 다음 슬롯은 그 오사카 좌표와 비교돼 0m로 또 통과했다.
// 100km는 어떤 도시 여행에서도 '점심 먹으러 갈 거리'가 아니다 — 여기 걸리면 보강 오염이다.
const MEAL_ABSURD_KM = 100;
// 식사가 '경로에서 벗어나도 되는' 한도. 끼니는 지키되 도시를 가로지르진 않는다.
// 걸어서/한 정거장으로 갈 만한 거리를 넘으면 그건 취향이 아니라 동선 파괴다.
const MEAL_DETOUR_KM = 5;
const MEAL_DETOUR_KM_SPREAD = 15;
// 권역 이탈을 드롭하려면 그 권역에 이만큼은 자산이 있어야 한다 — 빈자리를 그 안에서
// 다시 채울 수 있어야 드롭이 개선이 된다. 얇은 권역에서 걷어내면 공백만 남는다.
const MIN_ZONE_ASSETS_FOR_DROP = 20;

/**
 * 배정 권역 중심에서 이만큼까지는 '그 권역 활동'으로 본다.
 * ⚠️ 집행(repairDayGeo)과 보고(validateDayGeo)가 **같은 값**을 써야 한다.
 * 2026-08-08 실측: 검사는 zone_miss를 보고하는데 집행은 legMax(8km)만 봐서
 * '구 후루카와 정원'(신주쿠 교엔 담당 날, 7km)이 위반으로 찍힌 채 일정에 남았다.
 * 두 숫자가 갈리면 "위반이라면서 왜 남아 있나"가 된다 — 그래서 여기 한 곳에서 정의한다.
 * '강남/잠실'처럼 두 지역을 묶은 이름은 라벨이 두 곳을 약속하므로 여유를 더 준다.
 */
export function zoneTolerance(zc: { radius: number }, zoneName?: string, spread = false): number {
  const parts = (zoneName ?? "").split("/").filter(Boolean).length;
  const fromZone = zc.radius * 2 + 2 + Math.max(0, parts - 1) * 2.5;
  // ⚠️ 여기에 '하루 최대이격의 절반'을 천장으로 씌워봤다가 되돌렸다(2026-08-09).
  // 논리는 이랬다: 모든 슬롯이 중심에서 tol 안이면 하루 최대이격은 최대 2×tol이므로
  // tol > SPAN_MAX/2면 "권역은 통과인데 하루는 너무 넓다"가 성립한다 — 모순처럼 보였다.
  // 실측 결과 **더 나빠졌다**(3회 중 1회만 통과, 4.5시간 공백). 그 천장은 최악의 경우
  // (두 슬롯이 정반대로 벌어진 경우)에서 나온 값이라 실제 일정엔 지나치게 조인다.
  // 그리고 전제 자체가 틀렸다 — zone_miss(이 슬롯이 그 권역 소속인가)와
  // day_too_wide(하루가 넓은가)는 **서로 다른 걸 재는 두 제약**이지 모순이 아니다.
  // 둘 다 가끔 걸리는 건 정상이고, 하나로 묶으려 한 게 잘못이었다.
  // 하루 최대이격 상한의 75%를 천장으로 둔다.
  // 50%(=4km)로 조였더니 과했고(3회 중 1회 통과·4.5시간 공백), 천장이 없으면 넓은 권역에서
  // 하루가 샌다(오다이바 반경 2.22 → 허용 8.9km라 8km 떨어진 가사이 임해공원이 통과, 2/3 실패).
  // 두 규칙은 서로 다른 걸 재지만(슬롯 소속 vs 하루 크기) 완전히 독립일 수는 없다 —
  // 권역 허용치가 하루 상한에 근접하면 '권역은 통과인데 하루는 초과'가 흔해진다.
  return Math.min(fromZone, (spread ? SPAN_MAX_KM_SPREAD : SPAN_MAX_KM) * 0.75);
}

/** 하루치 동선 수리 — 드롭한 슬롯 설명 목록을 반환(빈 배열이면 무수정). day를 직접 수정한다. */
export function repairDayGeo(day: DayPlan, destination?: string): string[] {
  const slots = day.slots ?? [];
  if (slots.length < 2) return [];
  const spread = SPREAD_DESTS.some((d) =>
    (destination ?? "").includes(d) || ((day as { city?: string }).city ?? "").includes(d));
  const legMax = spread ? LEG_MAX_KM_SPREAD : LEG_MAX_KM;
  const mealDetourMax = spread ? MEAL_DETOUR_KM_SPREAD : MEAL_DETOUR_KM;

  // ── 배정 권역 이탈 드롭 ──
  // 검사(validateDayGeo)가 zone_miss를 보고하는데 집행은 legMax(8km)만 봐서, 위반으로
  // 찍힌 슬롯이 그대로 일정에 남아 있었다(실측 2026-08-08: '구 후루카와 정원' 7km).
  // 여기서 같은 기준(zoneTolerance)으로 실제로 걷어낸다. 빈자리는 dayFix가 후보 풀에서 채운다.
  //
  // ⚠️ 안전판: 이탈이 과반이면 적용하지 않는다. 그 경우 잘못된 건 슬롯이 아니라 권역 배정일
  // 가능성이 크고(LLM이 하루를 통째로 다른 권역으로 재구성했거나 라벨이 어긋났거나),
  // 그대로 드롭하면 하루가 통째로 사라진다. 그럴 땐 손대지 않고 validateDayGeo가 보고하게 둔다.
  // 판정은 코드가 배정한 권역으로 한다 — day.zone은 LLM이 10자로 줄여 쓴 표시용 문자열이다.
  const judgeZone = (day as { assigned_zone?: string }).assigned_zone || day.zone;
  const zc = destination && judgeZone ? zoneCenter(destination, judgeZone) : undefined;
  const zoneOut = new Set<number>();
  if (zc) {
    const tol = zoneTolerance(zc, judgeZone, spread);
    slots.forEach((s, i) => {
      if (!s.coord || s.category === "식사") return; // 끼니는 mealDetour 규칙이 담당한다
      if (kmBetween({ lat: zc.lat, lng: zc.lng }, s.coord) > tol) zoneOut.add(i);
    });
    const nonMeal = slots.filter((s) => s.category !== "식사").length;
    if (zoneOut.size * 2 > nonMeal) zoneOut.clear(); // 과반 이탈 = 권역 배정 쪽 문제
    // ⚠️ 두 번째 안전판: **그 권역 안에서 빈자리를 다시 채울 수 있을 때만** 드롭한다.
    // 권역이 얇으면(오다이바 자산 10곳) dayFix가 그 권역에서 대체 후보를 못 찾는다 —
    // 예전엔 인근에서 끌어와 메웠지만 권역 드롭이 그 길을 막았다. 그래서 슬롯 수·공백
    // 항목이 흔들렸다(2026-08-08 실측: 도쿄 ⑦⑧이 3회 중 1회씩).
    // 권역은 품질을 높이려는 수단이지 목적이 아니다 — 채울 재고도 없이 걷어내면 본말전도다.
    // ⚠️ 판정 기준을 '남는 슬롯 수'로 두면 안 된다 — 느긋 여행(3~4슬롯)은 권역 강제가
    //    영영 안 걸리게 된다(그렇게 짰다가 테스트가 잡아냈다). 재고로 판정해야 맞다.
    if (zc.n < MIN_ZONE_ASSETS_FOR_DROP) zoneOut.clear();
  }

  const dropped: string[] = [];
  const kept: typeof slots = [];
  // ⚠️ 앵커는 '마지막으로 남긴 비식사 슬롯'이다 — 식사를 앵커로 삼으면 면제가 전이된다.
  // 2026-08-07 실측: 식사가 레그 검사를 면제받고 그대로 다음 비교의 기준점이 되는 바람에
  // 센소지 →(신주쿠 점심 10.6km)→ 아사쿠사 21km 왕복이 통째로 통과했다. 면제된 슬롯은
  // 동선상 '들른 곳'이지 '이동한 곳'이 아니므로 경로 위치를 옮기면 안 된다.
  let anchor: { lat: number; lng: number } | undefined;
  for (let si = 0; si < slots.length; si++) {
    const s = slots[si];
    const c = s.coord;
    const isMeal = s.category === "식사";
    if (zoneOut.has(si) && c && zc) {
      dropped.push(`${s.name}(배정 권역 ${judgeZone}에서 ${Math.round(kmBetween({ lat: zc.lat, lng: zc.lng }, c))}km)`);
      continue;
    }
    if (c && isMeal) {
      // 식사는 끼니 증발 방지로 legMax를 면제하되, '경로에서 벗어난 정도'는 잰다.
      // 100km 절대상한만 두면(2026-08-03 부산/오사카 대응) 도시를 가로지르는 10km급
      // 이탈이 그대로 통과한다 — 실제로 통과했다.
      if (anchor) {
        const d = kmBetween(anchor, c);
        if (d > MEAL_ABSURD_KM) {
          // 취향 문제가 아니라 좌표 오염이다(다른 도시 장소를 물어온 보강).
          dropped.push(`${s.name}(식사인데 경로에서 ${Math.round(d)}km — 좌표 오염)`);
          continue;
        }
        if (d > mealDetourMax) {
          dropped.push(`${s.name}(식사인데 경로에서 ${Math.round(d)}km 이탈)`);
          continue;
        }
      }
    }
    if (c && !isMeal) {
      // (a) 과이동 레그: 직전 '경로 위치'에서 legMax 초과 — '하루 한 권역'의 물리적 강제
      if (anchor && kmBetween(anchor, c) > legMax) {
        dropped.push(`${s.name}(직전과 ${Math.round(kmBetween(anchor, c))}km)`);
        continue;
      }
      // (b) 백트래킹: 이미 떠난 구역(BACKTRACK_KM 이내 재진입)으로 되돌아오는 슬롯 제거
      const back = kept.some((earlier, i) => {
        if (!earlier.coord || kmBetween(earlier.coord, c) > BACKTRACK_KM) return false;
        return kept.slice(i + 1).some((mid) => mid.coord && kmBetween(earlier.coord!, mid.coord) > LEFT_ZONE_KM);
      });
      if (back) {
        dropped.push(`${s.name}(백트래킹)`);
        continue;
      }
    }
    kept.push(s);
    // 식사는 경로 위치를 옮기지 않는다(위 앵커 주석 참조). 좌표 있는 비식사만 앵커가 된다.
    if (c && !isMeal) anchor = c;
  }
  if (dropped.length) {
    day.slots = kept;
    day.day_cost = kept.reduce((sum, s) => sum + (Number(s.cost) || 0), 0);
  }
  return dropped;
}

// ── 날짜 간 같은 장소 중복 제거 — 보강(coord) 이후에만 정확하다 ──
// 후보는 날짜별로 서로소 분배되지만 LLM이 지어낸 장소(candidate_id=custom)는 그 방어를 우회한다
// (실측: Day2 '나카미세 도리 거리' + Day5 '카미나리몬 및 나카미세 거리' — 같은 곳을 두 번).
// 지명 키워드로 판정하면 다른 날이 먼저 쓴 지명 탓에 그 권역 담당 날의 대표 장소가 희생되므로,
// "정말 같은 장소"(좌표 300m 이내 또는 이름 동일)만 뒤의 것을 드롭한다. 식사는 끼니 보존을 위해 제외.
// 좌표만으로는 부족하다 — 도심에선 시부야 스카이(전망대)와 시부야 스크램블 교차로가 180m 거리다.
// 그래서 "150m 이내 + 이름에 공통 지명"을 모두 만족할 때만 같은 장소로 본다(또는 이름 완전 일치).
const SAME_PLACE_KM = 0.15;
function normPlaceName(s: string): string {
  return (s ?? "").replace(/[\s()\[\]·,\-|&]/g, "").toLowerCase();
}

/** 전체 일정의 날짜 간 중복 장소 드롭. 드롭한 설명 목록 반환(day를 직접 수정). */
/**
 * 그 요일에 문 닫는 슬롯을 드롭한다. dayFix가 그 구멍을 후보 풀에서 다시 채운다.
 *
 * 왜 코드로 하나: 휴무 회피는 지금까지 **프롬프트 지시**뿐이었다(engine.ts의 "이 요일에 휴무가
 * 흔한 장소는 피하라"). 이 레포가 스스로 적어둔 대로 프롬프트 지시는 회차마다 안 지켜진다 —
 * 2026-08-21 실측: 8/24(월) 일정에 '신주쿠 교엔'(월요일 휴무)이 들어갔고, 화면은 그걸
 * 막는 대신 "월요일 휴무" 배지로 **알려주고만** 있었다. 아는 정보로 막을 수 있으면 막는다.
 *
 * ⚠️ 반드시 places.ts 보강 **이후**에 부른다 — closedDay가 그때 채워진다.
 *
 * @param weekday "월"~"일" 한 글자. 날짜를 모르면(퀵 선택으로 만든 일정) 호출하지 않는다.
 */
/**
 * "월요일" · "월·화요일" 같은 휴무 표기가 특정 요일과 겹치는지.
 *
 * ⚠️ **첫 글자로 비교한다.** 모든 요일 이름이 "요일"로 끝나므로 `includes(weekday)`로 쓰면
 *    "일요일" 검사가 "월요일"까지 잡는다(2026-08-21에 실제로 밟을 뻔한 버그).
 *
 * 일정 생성(dropClosedSlots)과 교체 후보 필터가 **같은 규칙**을 써야 한다 —
 * 한쪽만 고치면 "생성은 피하는데 교체는 넣어주는" 모순이 생긴다.
 */
export function isClosedOn(closedDay: string | undefined, weekday: string | undefined): boolean {
  if (!closedDay || !weekday) return false;
  return closedDay.split("·").some((part) => part.trim().charAt(0) === weekday);
}

export function dropClosedSlots(day: DayPlan, weekday?: string): string[] {
  if (!weekday) return [];
  const slots = day.slots ?? [];
  if (slots.length < 3) return []; // 슬롯이 원래 적으면 드롭이 더 나쁘다

  const isClosed = (s: { closedDay?: string }) => isClosedOn(s.closedDay, weekday);

  const closed = slots.filter(isClosed);
  if (closed.length === 0) return [];

  // 절반 넘게 닫혀 있으면 드롭하지 않는다 — 그건 슬롯 문제가 아니라 그 요일에 그 도시가
  // 통째로 쉬는 것이거나 데이터가 이상한 것이다. 일정을 반토막 내는 게 더 나쁘다.
  if (closed.length * 2 > slots.length) return [];

  day.slots = slots.filter((s) => !isClosed(s));
  return closed.map((s) => `${s.name}(${s.closedDay} 휴무)`);
}

export function dedupeAcrossDays(days: DayPlan[]): string[] {
  const dropped: string[] = [];
  const seen: { name: string; id?: string; coord?: { lat: number; lng: number } }[] = [];

  for (const day of days) {
    const kept = (day.slots ?? []).filter((s) => {
      // 신원은 두 곳에서 온다: LLM이 인용한 풀 후보 id, 그리고 보강이 실제로 해결한 Place ID.
      // 후자가 없으면 'LLM이 다른 이름으로 부른 같은 장소'를 영원히 못 잡는다(places.ts 주석 참조).
      const sid = (s as { candidate_id?: string }).candidate_id;
      const resolved = (s as { resolved_place_id?: string }).resolved_place_id;
      const sRealId = (sid && sid !== "custom" ? sid : undefined) ?? resolved;
      // 식사는 '끼니 증발 방지'로 이름·좌표 중복 판정을 면제한다. 하지만 **같은 Place ID**는
      // 예외가 아니다 — 같은 가게를 두 번 가는 건 어떤 이유로도 정상이 아니다.
      // 실측 2026-08-07: '모헤지 시부야 스크램블 스퀘어점'이 16:15(힐링)·18:00(식사)에
      // 같은 ID로 두 번 들어갔고, 식사 면제 때문에 그대로 통과했다.
      if (s.category === "식사") {
        if (sRealId && seen.some((p) => p.id === sRealId)) {
          dropped.push(`Day${day.day} ${s.name}(같은 가게 재방문)`);
          return false;
        }
        seen.push({ name: s.name, id: sRealId, coord: s.coord });
        return true;
      }
      const nm = normPlaceName(s.name);
      // 신원은 이름이 아니라 candidate_id다. 같은 Place ID면 이름이 뭐든 같은 장소다.
      // 2026-08-07 실측: '남산 공원'(13:45)과 '남산 공원 노을 전망 산책'(16:45)이 같은
      // Place ID였고, '키요스미 공원'/'키요스미 공원 산책'도 그랬다. 이름 비교로는
      // 영원히 못 잡는다 — 좌표가 0m여도 지명 키워드 판정을 통과해야 해서 새어나갔다.
      const isDup = seen.some((p) => {
        if (sRealId && p.id === sRealId) return true;
        if (nm.length >= 2 && normPlaceName(p.name) === nm) return true;
        if (!s.coord || !p.coord) return false;
        return kmBetween(p.coord, s.coord) <= SAME_PLACE_KM && sharesLocationKeyword(p.name, s.name);
      });
      if (isDup) {
        dropped.push(`Day${day.day} ${s.name}`);
        return false;
      }
      seen.push({ name: s.name, id: sRealId, coord: s.coord });
      return true;
    });
    if (kept.length !== (day.slots ?? []).length) {
      day.slots = kept;
      day.day_cost = kept.reduce((sum, s) => sum + (Number(s.cost) || 0), 0);
    }
  }
  return dropped;
}

/**
 * 낮에 놓인 슬롯 이름에서 시간대 단어를 떼어낸다("여의도한강공원 일몰 산책" 14:30 → "…산책").
 *
 * 실측 2026-08-08(서울, 두 회차 연속): LLM이 낮 슬롯 이름에 '일몰·노을'을 붙여
 * night_slot_daytime 위반이 났다. 장소 자체는 낮에도 멀쩡하므로 드롭은 과하다 —
 * 잘못된 건 장소가 아니라 이름이다. 이름만 고치면 위반도 사라지고 슬롯도 지킨다.
 *
 * ⚠️ 두 가지는 손대지 않는다:
 *  · candidate_id가 실제 Place ID인 슬롯 — 그건 구글 상호다. 남의 가게 이름을 고치면 안 된다.
 *  · night_axis가 붙은 슬롯 — 진짜 야간 명소가 낮에 배치된 것이므로 이름을 지우면 문제가
 *    숨는다. 그건 위반으로 남겨 validateDayGeo/validateDay가 보고하게 둔다.
 * 반환: 고친 설명 목록(빈 배열이면 무수정).
 */
export function stripDaytimeNightWords(day: DayPlan): string[] {
  const fixed: string[] = [];
  for (const slot of day.slots ?? []) {
    const startMin = toMinutes(slot.time ?? "00:00");
    if (startMin >= NIGHT_EARLIEST) continue;
    if (!NIGHT_RE.test(slot.name ?? "")) continue;
    // ⚠️ 기준은 'candidate_id가 실제인가'가 아니라 **'이 이름이 구글 상호인가'**다.
    // 실측 2026-08-08: '히비야 공원 산책·노을 포토' 13:30이 안 걸렸다 — 풀 후보를 인용해
    // candidate_id는 실제 ID였지만, 비식사 슬롯의 이름은 보강이 안 건드려 LLM 묘사형 그대로다.
    // 보강이 이름을 덮어쓴 슬롯만 보존하면 된다(places.ts가 name_from_google로 표시한다).
    if ((slot as { name_from_google?: boolean }).name_from_google) continue;
    if (((slot as { night_axis?: number }).night_axis ?? 0) >= NIGHT_AXIS_MIN) continue; // 진짜 야간 명소
    // 단어를 떼면 구분자 찌꺼기가 남는다("산책·노을 포토" → "산책· 포토"). 사용자에게 보이는
    // 문자열이므로 고아가 된 구분자·중복 공백까지 정리한다.
    const cleaned = (slot.name ?? "")
      .replace(NIGHT_RE, "")
      .replace(/([·・|,])\s*(?=[·・|,])/g, "")   // 연속 구분자
      .replace(/\s*([·・|,])\s+/g, " ")          // 구분자 뒤가 공백
      .replace(/\s+([·・|,])\s*/g, " ")          // 구분자 앞이 공백
      .replace(/^[\s·・|,\-]+|[\s·・|,\-]+$/g, "")
      .replace(/\s{2,}/g, " ")
      .trim();
    if (cleaned.length < 2 || cleaned === slot.name) continue;             // 이름이 사라지면 그대로 둔다
    fixed.push(`${slot.name} → ${cleaned}`);
    slot.name = cleaned;
  }
  return fixed;
}

/** 하루치 존 이탈 검사 — enrich(coord 주입) 이후에 호출해야 의미 있음. */
export function validateDayGeo(day: DayPlan, destination?: string): Violation[] {
  const pts = (day.slots ?? [])
    .map((s, i) => ({ i, c: s.coord, name: s.name }))
    .filter((x): x is { i: number; c: { lat: number; lng: number }; name: string } => !!x.c);
  if (pts.length < 3) return [];
  const violations: Violation[] = [];
  const spread = SPREAD_DESTS.some((d) => (destination ?? "").includes(d));

  // ① 외톨이 검사(최근접 이웃) — 혼자 멀리 떨어진 슬롯을 잡는다.
  for (const p of pts) {
    let nearest = Infinity;
    for (const q of pts) if (q.i !== p.i) nearest = Math.min(nearest, kmBetween(p.c, q.c));
    if (nearest > ZONE_BREAK_KM) {
      violations.push({
        day: day.day, slot_index: p.i, type: "zone_break",
        message: `권역 이탈: ${p.name} — 이 날 다른 장소들과 ${Math.round(nearest)}km 떨어짐`,
      });
    }
  }

  // ② 하루 footprint — ①만으로는 '하루 한 권역'을 못 잰다.
  // 최근접 이웃 검사는 체인(5km씩 세 번 뛰어 15km 벌어짐)을 원리상 못 잡는다. 모든 점이
  // 이웃을 가지므로 위반 0건이 나온다. 실측 2026-08-07: 도쿄 Day2가 최대이격 10.9km·
  // 총이동 36.8km인데 zone_break 0건이었다. 하루의 '크기'는 따로 재야 한다.
  const spanMax = spread ? SPAN_MAX_KM_SPREAD : SPAN_MAX_KM;
  let span = 0, a = "", b = "";
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      const d = kmBetween(pts[i].c, pts[j].c);
      if (d > span) { span = d; a = pts[i].name; b = pts[j].name; }
    }
  }
  if (span > spanMax) {
    violations.push({
      day: day.day, slot_index: 0, type: "day_too_wide",
      message: `하루가 너무 넓다: ${a} ↔ ${b} ${Math.round(span)}km (상한 ${spanMax}km)`,
    });
  }

  // ③ 권역 적중 — 배정 권역 중심에서 얼마나 벗어났나. 좌표가 있는 권역에서만 판정한다.
  // 권역이 문자열이던 시절엔 이 질문 자체가 불가능했다(zoneCoords.ts 도입으로 가능해짐).
  // 판정은 코드가 배정한 권역으로 한다 — day.zone은 LLM이 10자로 줄여 쓴 표시용 문자열이다.
  const judgeZone = (day as { assigned_zone?: string }).assigned_zone || day.zone;
  const zc = destination && judgeZone ? zoneCenter(destination, judgeZone) : undefined;
  if (zc) {
    const tol = zoneTolerance(zc, judgeZone, spread); // 집행(repairDayGeo)과 같은 기준
    for (const p of pts) {
      const d = kmBetween({ lat: zc.lat, lng: zc.lng }, p.c);
      if (d > tol) {
        violations.push({
          day: day.day, slot_index: p.i, type: "zone_miss",
          message: `배정 권역(${day.zone}) 밖: ${p.name} — 중심에서 ${Math.round(d)}km`,
        });
      }
    }
  }
  return violations;
}

/** 하루치 슬롯 위반 검사 (예산 외 모든 규칙). 엔진의 날짜별 재생성에서 재사용. */
export function validateDay(day: DayPlan): Violation[] {
  const violations: Violation[] = [];
  const slots = day.slots ?? [];

  // ── 시간축 불변식 (2026-08-10 다낭 새벽 일정 사고에서 도출) ──
  // 이 검사들이 없어서 "01:14 의류쇼핑·02:29 스파·슬롯 14개"가 통과로 보고됐다.
  // 개별 결함(클램프·랩·채움 폭주)을 고쳐도, 불변식 검사가 없으면 다음 결함이 또 조용히 나간다.
  if (slots.length > 8) {
    violations.push({
      day: day.day, slot_index: -1, type: "slot_overflow",
      message: `슬롯 ${slots.length}개 — 하루 상한(8) 초과. 채움 로직 폭주 신호`,
    });
  }
  let catRun = 1;
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    // end_time이 time보다 앞선다 = 자정 랩 오염(addMin mod24의 잔재)
    if (s.end_time && toMinutes(s.end_time) < toMinutes(s.time)) {
      violations.push({
        day: day.day, slot_index: i, type: "time_travel",
        message: `종료가 시작보다 앞섬(자정 랩): ${s.name} ${s.time}–${s.end_time}`,
      });
    }
    // 새벽 활동 — 00:00~05:59에 시작하는 슬롯은 어떤 여행에도 없다(자정 랩의 산물이거나 오류).
    // 형식이 깨진 time은 별개 문제라 여기서 오탐 내지 않는다.
    const st = toMinutes(s.time);
    if (/^\d{2}:\d{2}$/.test(s.time ?? "") && st < 6 * 60) {
      violations.push({
        day: day.day, slot_index: i, type: "dawn_slot",
        message: `새벽 슬롯: ${s.name} ${s.time}`,
      });
    }
    // 같은 카테고리 3연속 — 채움이 같은 축 상위 후보만 뽑을 때의 시그니처(스파 3연속)
    if (i > 0 && s.category === slots[i - 1].category) {
      catRun++;
      if (catRun === 3) {
        violations.push({
          day: day.day, slot_index: i, type: "category_run",
          message: `같은 카테고리 3연속: ${s.category} (${slots[i - 2].name} → ${slots[i - 1].name} → ${s.name})`,
        });
      }
    } else catRun = 1;
  }
  // 늦게 시작한 날(도착일 오후 체크인 등)의 '첫 끼니'는 점심 시간창을 벗어나도 정상이다.
  // 13:00 도착 → 14:00 첫 슬롯 → 16:00 첫 식사는 늦은 점심이지 위반이 아니다.
  const dayStart = slots.length ? toMinutes(slots[0].time) : 0;
  const firstMealIdx = slots.findIndex((s) => s.category === "식사");

  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];

    // 카테고리 유효성
    if (!VALID_CATS.includes(slot.category)) {
      violations.push({
        day: day.day, slot_index: i, type: "invalid_category",
        message: `잘못된 카테고리 '${slot.category}': ${slot.name}`,
      });
    }

    // rain_alternative 빈 값
    if (!slot.rain_alternative || slot.rain_alternative.trim() === "") {
      violations.push({
        day: day.day, slot_index: i, type: "missing_rain_alt",
        message: `rain_alternative 비어있음: ${slot.name}`,
      });
    }

    // 시간 겹침 (다음 슬롯과 비교)
    if (i < slots.length - 1) {
      const next = slots[i + 1];
      if (slot.end_time && next.time) {
        if (toMinutes(slot.end_time) > toMinutes(next.time)) {
          violations.push({
            day: day.day, slot_index: i, type: "time_overlap",
            message: `시간 겹침: ${slot.name} ~${slot.end_time} / ${next.name} ${next.time}`,
          });
        }
      }
    }

    // duration 범위
    const range = DUR_RANGES[slot.category];
    if (range && (slot.duration < range[0] || slot.duration > range[1])) {
      violations.push({
        day: day.day, slot_index: i, type: "duration_out_of_range",
        message: `duration ${slot.duration}분 범위 초과 (${slot.category}: ${range[0]}~${range[1]}분): ${slot.name}`,
      });
    }

    // 식사 시간창 이탈 (15시 점심·22시 저녁 같은 비현실 배치)
    const startMin = toMinutes(slot.time);
    const lateStartFirstMeal = i === firstMealIdx && dayStart >= 11 * 60 && startMin <= dayStart + 180;
    // 끼니만 시간창을 지켜야 한다 — 카페·디저트는 오후 아무 때나 정상이다(names.isMealSlot).
    if (isMealSlot(slot.category, slot.food_type) && !lateStartFirstMeal &&
        !MEAL_WINDOWS.some(([a, b]) => startMin >= a && startMin <= b)) {
      violations.push({
        day: day.day, slot_index: i, type: "meal_time_odd",
        message: `식사 시간 이탈: ${slot.name} ${slot.time} (식사 시간대 밖)`,
      });
    }

    // 야간 명소가 낮 시간에 배치 (야경 명소 오전 방문 등)
    // ⚠️ 이름 정규식만으로는 샌다 — '도쿄도청 북쪽 전망대'가 13:00에 들어갔는데 안 걸렸다
    // (실측 2026-08-07). 후보엔 axes.night=0.8이 붙어 있었으니 데이터로 판정할 수 있었다.
    // 슬롯이 야간 축을 들고 오면 그걸 먼저 믿고, 없을 때만 이름으로 추정한다.
    const slotNight = (slot as { night_axis?: number }).night_axis ?? 0;
    if ((slotNight >= NIGHT_AXIS_MIN || NIGHT_RE.test(slot.name ?? "")) && startMin < NIGHT_EARLIEST) {
      violations.push({
        day: day.day, slot_index: i, type: "night_slot_daytime",
        message: `야간 명소 낮 배치: ${slot.name} ${slot.time}`,
      });
    }
  }

  return violations;
}

/** 전체 검증 — 좌표 기반 존 검사가 포함되므로 enrich(coord 주입) 이후에 호출할 것. */
export function validate(plan: EnginePlan, budgetTotal: number, destination?: string): ValidationResult {
  const violations: Violation[] = [];

  // 전체 예산
  if (plan.budget_planned > budgetTotal * 0.9) {
    violations.push({
      day: 0, slot_index: -1, type: "budget_over",
      message: `예산 초과: ${plan.budget_planned}원 > 한도 ${Math.floor(budgetTotal * 0.9)}원`,
    });
  }

  for (const day of plan.days) {
    violations.push(...validateDay(day));
    violations.push(...validateDayGeo(day, destination));
  }

  return { passed: violations.length === 0, violations };
}
