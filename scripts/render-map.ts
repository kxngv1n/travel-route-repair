// Render the README figure: node scripts/render-map.ts  → docs/img/tokyo-before-after.svg
import { writeFileSync } from "node:fs";
import { repairDay } from "../src/repair.ts";
import { findZone, zoneTolerance } from "../src/zones.ts";
import { pathKm } from "../src/geo.ts";
import type { Coord, DayPlan, Drop } from "../src/types.ts";
import { tokyoDay, destination } from "../examples/tokyo-day.ts";

const W = 980, H = 660, PW = 450, PH = 340, TOP = 84, LIST = TOP + PH + 26;
const PANELS = [30, 500];
const FONT = `font-family="Pretendard, 'Apple SD Gothic Neo', 'Noto Sans KR', 'Segoe UI', sans-serif"`;
const C = { ink: "#1f2328", muted: "#656d76", grid: "#eaeef2", route: "#0969da", bad: "#cf222e", zone: "#8250df", meal: "#bf8700" };

const zone = findZone(destination, tokyoDay.assignedZone)!;
const tol = zoneTolerance(zone, tokyoDay.assignedZone);
const { day: fixed, dropped } = repairDay(tokyoDay, { destination });

// Projection: equirectangular around the zone centre, fit to the local (Tokyo) stops + zone circle.
const isLocal = (c?: Coord) => !!c && Math.abs(c.lng - zone.lng) < 1;
const kx = 111.32 * Math.cos((zone.lat * Math.PI) / 180), ky = 110.574;
const local = tokyoDay.slots.map((s) => s.coord).filter(isLocal) as Coord[];
const xs = local.map((c) => (c.lng - zone.lng) * kx);
const ys = local.map((c) => (c.lat - zone.lat) * ky);
const pad = 1.4;
const [x0, x1, y0, y1] = [Math.min(...xs) - pad, Math.max(...xs) + pad, Math.min(...ys) - pad, Math.max(...ys) + pad];
const s = Math.min(PW / (x1 - x0), PH / (y1 - y0));
const proj = (c: Coord, ox: number) => [ox + (PW - (x1 - x0) * s) / 2 + ((c.lng - zone.lng) * kx - x0) * s, TOP + (PH - (y1 - y0) * s) / 2 + (y1 - (c.lat - zone.lat) * ky) * s];

const REASON_KO: Record<Drop["reason"], string> = {
  "zone-miss": "권역 이탈", "meal-poisoned": "좌표 오염", "meal-detour": "식사 우회", "long-leg": "과이동", backtrack: "되돌아가기",
};

function panel(day: DayPlan, ox: number, title: string, subtitle: string, showDrops: boolean): string {
  const out: string[] = [];
  out.push(`<clipPath id="clip${ox}"><rect x="${ox}" y="${TOP}" width="${PW}" height="${PH}" rx="12"/></clipPath>`);
  out.push(`<rect x="${ox}" y="${TOP}" width="${PW}" height="${PH}" rx="12" fill="#fff" stroke="${C.grid}"/>`);
  out.push(`<g clip-path="url(#clip${ox})">`);
  for (let k = 1; k < 6; k++) {
    out.push(`<line x1="${ox + (PW * k) / 6}" y1="${TOP}" x2="${ox + (PW * k) / 6}" y2="${TOP + PH}" stroke="${C.grid}" stroke-width="1"/>`);
    out.push(`<line x1="${ox}" y1="${TOP + (PH * k) / 6}" x2="${ox + PW}" y2="${TOP + (PH * k) / 6}" stroke="${C.grid}" stroke-width="1"/>`);
  }
  const [cx, cy] = proj(zone, ox);
  out.push(`<circle cx="${cx}" cy="${cy}" r="${tol * s}" fill="${C.zone}" fill-opacity="0.05" stroke="${C.zone}" stroke-dasharray="6 5" stroke-width="1.5"/>`);
  out.push(`</g>`);
  out.push(`<text x="${ox + 14}" y="${TOP + 22}" font-size="12" fill="${C.zone}" ${FONT}>┅ 배정 권역 ${day.assignedZone} · 중심에서 ${tol.toFixed(0)}km</text>`);

  const pts = day.slots.map((sl) => (isLocal(sl.coord) ? proj(sl.coord!, ox) : null));
  const routePts = pts.filter(Boolean) as number[][];
  out.push(`<polyline points="${routePts.map((p) => p.join(",")).join(" ")}" fill="none" stroke="${showDrops ? C.muted : C.route}" stroke-width="${showDrops ? 2 : 3}" stroke-linejoin="round" ${showDrops ? 'stroke-dasharray="1 0"' : ""} opacity="${showDrops ? 0.55 : 0.9}"/>`);

  const dropOf = (name: string) => dropped.find((d) => d.name === name);
  const placed: number[][] = [];
  day.slots.forEach((sl, i) => {
    const d = showDrops ? dropOf(sl.name) : undefined;
    const color = d ? C.bad : sl.category === "식사" ? C.meal : C.route;
    const n = i + 1;
    // list row under the map
    const row = LIST + i * 21;
    const where = !isLocal(sl.coord) ? " (오사카 좌표)" : "";
    out.push(`<circle cx="${ox + 10}" cy="${row - 4}" r="8" fill="${d ? "#fff" : color}" stroke="${color}" stroke-width="2"/>`);
    out.push(`<text x="${ox + 10}" y="${row}" text-anchor="middle" font-size="10" font-weight="700" fill="${d ? color : "#fff"}" ${FONT}>${n}</text>`);
    out.push(`<text x="${ox + 26}" y="${row}" font-size="12.5" fill="${d ? C.bad : C.ink}" ${d ? 'font-weight="600"' : ""} ${FONT}>${sl.time ?? ""}  ${sl.name}${where}${d ? `  (${REASON_KO[d.reason]} ${d.km}km, 제거)` : ""}</text>`);
    const p = pts[i];
    if (!p) {
      const ey = TOP + PH - 26;
      out.push(`<line x1="${ox + PW - 120}" y1="${ey}" x2="${ox + PW - 18}" y2="${ey}" stroke="${C.bad}" stroke-width="2" marker-end="url(#arrow)"/>`);
      out.push(`<text x="${ox + PW - 120}" y="${ey - 8}" font-size="11.5" fill="${C.bad}" stroke="#fff" stroke-width="4" paint-order="stroke" ${FONT}>${n} → 오사카 ${d ? Math.round(d.km) : ""}km</text>`);
      return;
    }
    let [x, y] = p;
    // nudge markers that would overlap an earlier one (stops 100 m apart)
    for (let k = 0; k < 8 && placed.some(([px, py]) => Math.hypot(px - x, py - y) < 22); k++) { x += 14 * Math.cos(k * 1.3); y += 14 * Math.sin(k * 1.3); }
    placed.push([x, y]);
    out.push(`<circle cx="${x}" cy="${y}" r="11" fill="${d ? "#fff" : color}" stroke="${color}" stroke-width="2.5"/>`);
    out.push(`<text x="${x}" y="${y + 4}" text-anchor="middle" font-size="11" font-weight="700" fill="${d ? color : "#fff"}" ${FONT}>${n}</text>`);
  });

  out.push(`<text x="${ox}" y="${TOP - 34}" font-size="18" font-weight="700" fill="${C.ink}" ${FONT}>${title}</text>`);
  out.push(`<text x="${ox}" y="${TOP - 12}" font-size="13" fill="${C.muted}" ${FONT}>${subtitle}</text>`);
  return out.join("\n");
}

const km = (d: DayPlan) => pathKm(d.slots.map((x) => x.coord).filter(isLocal));
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
<defs><marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="${C.bad}"/></marker></defs>
<rect width="${W}" height="${H}" fill="#f6f8fa"/>
${panel(tokyoDay, PANELS[0], "Before: LLM 생성 그대로", `${tokyoDay.slots.length}곳 · 도쿄 내 이동 ${km(tokyoDay).toFixed(1)}km + 오사카 좌표 1곳`, true)}
${panel(fixed, PANELS[1], "After: repairDay()", `${fixed.slots.length}곳 · 이동 ${km(fixed).toFixed(1)}km · 규칙 위반 0건 · 4곳 제거(사유 기록)`, false)}
<text x="${W / 2}" y="${H - 14}" text-anchor="middle" font-size="12" fill="${C.muted}" ${FONT}>● 일반  ● 식사  ○ 제거됨(사유·거리)  ┅ 배정 권역 허용 반경 · 좌표는 실제 장소 기준</text>
</svg>`;
writeFileSync(new URL("../docs/img/tokyo-before-after.svg", import.meta.url), svg);
console.log("wrote docs/img/tokyo-before-after.svg");
