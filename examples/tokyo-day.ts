import type { DayPlan } from "../src/types.ts";

/**
 * A realistic LLM-generated Tokyo day assigned to the "아사쿠사/우에노" zone.
 * Each problem below is a pattern seen in real LLM output.
 */
export const tokyoDay: DayPlan = {
  day: 2,
  assignedZone: "아사쿠사/우에노",
  slots: [
    { time: "09:30", name: "센소지", category: "관광", cost: 0, coord: { lat: 35.7148, lng: 139.7967 } },
    { time: "11:00", name: "신주쿠 소바", category: "식사", cost: 1200, coord: { lat: 35.6905, lng: 139.7005 } },        // lunch across town
    { time: "12:00", name: "아사쿠사 텐동", category: "식사", cost: 1500, coord: { lat: 35.7125, lng: 139.796 } },
    { time: "13:30", name: "우에노 공원", category: "자연", cost: 0, coord: { lat: 35.7156, lng: 139.7745 } },
    { time: "15:00", name: "도쿄돔 시티", category: "액티비티", cost: 2000, coord: { lat: 35.7056, lng: 139.7519 } },
    { time: "16:30", name: "도쿄 타워", category: "관광", cost: 1200, coord: { lat: 35.6586, lng: 139.7454 } },          // outside the zone
    { time: "17:30", name: "아메요코 시장", category: "쇼핑", cost: 0, coord: { lat: 35.71, lng: 139.7745 } },
    { time: "18:30", name: "구로몬 시장", category: "식사", cost: 3000, coord: { lat: 34.6654, lng: 135.5061 } },        // geocoded to Osaka
    { time: "20:00", name: "나카미세 거리 야경", category: "관광", cost: 0, coord: { lat: 35.7118, lng: 139.7966 } },    // back to Sensō-ji
  ],
};

export const destination = "도쿄";
