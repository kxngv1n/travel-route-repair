<div align="center">

# travel-route-repair

LLM이 만든 여행 일정에서 동선 오류를 찾아 고치는 규칙 기반 후처리

[![CI](https://github.com/kxngv1n/travel-route-repair/actions/workflows/ci.yml/badge.svg)](https://github.com/kxngv1n/travel-route-repair/actions/workflows/ci.yml)
![Node](https://img.shields.io/badge/node-%E2%89%A522.18-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![deps](https://img.shields.io/badge/runtime%20deps-0-brightgreen)
![License](https://img.shields.io/badge/license-MIT-blue)

</div>

<p align="center"><img src="docs/img/tokyo-before-after.svg" alt="도쿄 하루 일정, 수리 전후" width="100%"></p>

## Summary

LLM은 여행지에서 갈 만한 곳은 잘 고르지만 거리 감각이 약하다. "하루는 한 권역에서", "왔던 곳으로 다시 가지 말 것"을 프롬프트에 써도 일정 몇 개마다 한 번꼴로 도시 반대편 점심, 다른 도시 좌표, A→B→A 왕복이 섞여 나왔다.

이 저장소는 그런 오류를 코드로 처리한다. 좌표를 붙인 직후, 유료 경로 API를 부르기 전에 `repairDay()`가 다섯 가지 규칙으로 문제 장소를 빼고 그 이유를 기록한다. 검사기 `validateDay()`는 같은 기준값으로 남은 위반을 보고한다.

실서비스에 적용했을 때 과이동·되돌아가기 위반은 매번 나오던 상태에서 0건이 됐고, 도쿄 4박 5일 일정을 10번 다시 만들어 10번 모두 품질 기준을 통과했다. 경로 API 호출은 약 26% 줄었다. 결함을 일부러 심은 합성 일정 2만 개에서는 결함을 98.4–100% 찾아냈고, 정상 장소를 잘못 뺀 비율은 0.3%였다.

## 결과

### 실서비스 적용 (2026)

엔진 전체를 10개 품질 기준으로 반복 검증했다. 이 모듈이 맡은 항목(과이동, 되돌아가기)은 적용 전에는 매 회차 실패했고 적용 후 0건이었다. 도쿄 4박 5일 반복 생성은 10회 중 10회 통과했다.

비용 쪽에서는 세 가지를 바꿨다. 900m 미만 구간은 API 대신 로컬 추정을 써서 Routes 호출을 약 26% 줄였다(저장된 일정 666구간 기준). 일본·중국처럼 대중교통 응답이 오지 않는 지역은 아예 묻지 않게 했다. 도보·차량 조회는 필요한 필드만 요청해 단가를 절반으로 낮췄다. 자세한 근거는 [0006](docs/decisions/0006-ask-before-you-pay.md)에 있다.

서비스는 웹, iOS, Android로 출시했고 3주 동안 가입 90명, 생성 일정 906건이 쌓였다.

### 합성 스트레스 테스트 (`npm run bench`)

실제 권역 16곳(4개 도시)에서 정상 일정을 만들고, 일정마다 알려진 결함 하나를 심은 뒤 고쳐지는지 쟀다.

| 결함 유형 | 심은 수 | 찾은 수 | 탐지율 |
|---|---:|---:|---:|
| 권역 이탈 `zone-miss` | 4,998 | 4,998 | 100.0% |
| 식사 우회 `meal-detour` | 5,055 | 5,052 | 99.9% |
| 좌표 오염 `meal-poisoned` | 5,005 | 5,005 | 100.0% |
| 되돌아가기 `backtrack` | 4,942 | 4,862 | 98.4% |

정상 장소 119,893곳 중 342곳(0.3%)이 잘못 빠졌다. 검사기 위반은 36,421건에서 5건으로 줄었고, 일정 하나를 처리하는 데 약 3µs가 걸렸다. 되돌아가기를 놓친 1.6%는 "떠났던 지점"이 다른 규칙에 먼저 걸려 빠지면서 되돌아가기 자체가 성립하지 않은 경우다.

## 동작 방식

```mermaid
flowchart LR
  A[LLM 생성] --> B[좌표 보강]
  B --> C["repairDay()"]
  C --> D[빈자리 채우기]
  D --> C
  D --> E["validateDay()"]
  E --> F["planQueries()"]
```

규칙은 일정을 앞에서부터 한 번 훑으며 적용한다. 거리를 잴 기준점은 마지막으로 남긴 식사 외 장소다.

| 순서 | 규칙 | 조건 (도보 도시 / 차량 위주 지역) | 설계 기록 |
|---|---|---|---|
| 1 | `zone-miss` | 식사 외 장소가 배정 권역의 허용 반경 밖 | [0002](docs/decisions/0002-one-source-of-truth.md), [0004](docs/decisions/0004-safety-valves.md) |
| 2 | `meal-poisoned` | 식사 장소가 경로에서 100km 넘게 떨어짐 (좌표 오류) | [0003](docs/decisions/0003-meals-are-stops-not-moves.md) |
| 3 | `meal-detour` | 식사 장소가 경로에서 5km / 15km 넘게 벗어남 | [0003](docs/decisions/0003-meals-are-stops-not-moves.md) |
| 4 | `long-leg` | 식사 외 이동 한 번이 8km / 25km 초과 | [0001](docs/decisions/0001-code-enforces-llm-chooses.md) |
| 5 | `backtrack` | 3km 넘게 벗어났던 지점의 1.2km 안으로 돌아옴 | [0001](docs/decisions/0001-code-enforces-llm-chooses.md) |

검사기는 세 가지를 본다. 혼자 멀리 떨어진 장소(`isolated`), 사슬처럼 길게 퍼진 하루(`day-too-wide`), 배정 권역 밖 장소(`zone-miss`). 세 검사가 필요한 이유는 [0005](docs/decisions/0005-measure-the-day-size.md)에 적었다.

## 실행

Node 22.18 이상은 TypeScript를 그대로 실행한다. 런타임 의존성은 없다.

```bash
git clone https://github.com/kxngv1n/travel-route-repair && cd travel-route-repair
npm install        # 개발용 typescript, @types/node
npm test           # 테스트 30개
npm run demo       # 위 그림의 도쿄 일정을 수리하고 구간별 API 계획 출력
npm run bench      # 합성 일정 2만 개 스트레스 테스트
```

```ts
import { repairDay, validateDay, planDayLegs } from "travel-route-repair";

const { day, dropped } = repairDay(llmDay, { destination: "도쿄" });
// dropped: [{ name: "신주쿠 소바", reason: "meal-detour", km: 9.1 }, ...]

validateDay(day, { destination: "도쿄" });   // []
planDayLegs(day, "도쿄");                    // 구간마다 조회할 API와 표시할 이동수단
```

<details>
<summary><code>npm run demo</code> 출력</summary>

```
■ 도쿄 Day 2 · zone 아사쿠사/우에노

Dropped:
  - 신주쿠 소바       meal-detour    9.1 km
  - 도쿄 타워        zone-miss      6.5 km
  - 구로몬 시장       meal-poisoned  404.9 km
  - 나카미세 거리 야경   backtrack      0.1 km

Validator:
  before  5 violations  (isolated, day-too-wide, zone-miss)
  after   0 violations

Geometry (Tokyo-side stops):
  path     35.9 km →    6.7 km
  span      9.1 km →    4.2 km

Legs after repair (offline mode choice + paid queries we would make):
  센소지 → 아사쿠사 텐동                 263 m  walk      4 min  API calls: 0
  아사쿠사 텐동 → 우에노 공원             1971 m  transit  16 min  API calls: 1
  우에노 공원 → 도쿄돔 시티              2324 m  transit  18 min  API calls: 1
  도쿄돔 시티 → 아메요코 시장             2098 m  transit  17 min  API calls: 1
  total paid calls: 3 (naive: 8)
```
</details>

## 설계 기록

| # | 결정 |
|---|---|
| [0001](docs/decisions/0001-code-enforces-llm-chooses.md) | 장소 선택은 LLM이 하고, 거리 규칙은 코드가 지킨다 |
| [0002](docs/decisions/0002-one-source-of-truth.md) | 수리와 검사는 같은 기준값을 쓴다 |
| [0003](docs/decisions/0003-meals-are-stops-not-moves.md) | 식사 장소는 다음 거리 계산의 기준점이 되지 않는다 |
| [0004](docs/decisions/0004-safety-valves.md) | 고치면 더 나빠지는 두 경우에는 손대지 않는다 |
| [0005](docs/decisions/0005-measure-the-day-size.md) | 하루가 차지하는 넓이를 따로 잰다 |
| [0006](docs/decisions/0006-ask-before-you-pay.md) | 경로 API는 필요한 구간에만 부른다 |

## 코드 리뷰 노트

[legacy/](legacy)의 원본 코드를 독립 모듈로 옮기면서 바꾼 점이다.

| 원래 코드 | 이 저장소 | 이유 |
|---|---|---|
| 입력 객체를 직접 수정 | 복사본을 돌려주는 순수 함수 (테스트로 확인) | 호출 순서에 따라 결과가 달라지는 문제를 막으려고 |
| 제거 이유를 문자열로 반환 | `DropReason` 타입과 거리값 | 이유별로 다시 채우거나 집계할 때 문자열을 파싱하지 않게 |
| 권역표를 전역에서 import | `zones` 옵션으로 주입 | 다른 도시나 테스트용 데이터로 바꿔 끼울 수 있게 |
| 수리기와 검사기가 광역지 판정을 각자 함 | `isSpread()` 하나로 통일 | 두 곳의 기준이 어긋나지 않게 |
| 이동수단 결정과 네트워크 호출이 한 함수 | `planQueries` / `chooseMode`로 분리 | 비용 로직을 API 키 없이 테스트하려고 |
| Deno 전용 | Node 22+, 의존성 없음, `tsc --strict` 통과 | `npm test` 한 줄로 누구나 확인할 수 있게 |

## 한계와 다음 단계

지금은 문제 장소를 빼기만 하고, 빈자리는 다음 단계가 후보 목록에서 채운다. 순서만 잘못된 A→B→A는 빼지 않고 순서를 바꿔도 풀리므로, 빼기 전에 2-opt 재정렬을 먼저 시도하는 것이 다음 작업이다.

거리는 직선거리로 잰다. 강이나 철도로 끊긴 곳은 실제 이동이 더 길기 때문에, 경로 API에서 받은 실제 소요 시간을 규칙에 다시 넣으면 판정이 정확해진다.

8km, 5km, 1.2km 같은 기준값은 사람이 정했다. 운영 데이터로 조정했지만 모든 도시에 같은 값을 쓴다. 도시별 이동 분포에서 기준값을 학습하는 쪽으로 확장할 수 있다.

영업시간이나 식사 시간대 같은 시간 제약은 이 모듈이 다루지 않는다.

## 개발 기록

원래 코드는 2026년 6–8월에 직접 작성했다. 이 모듈과 관련된 원본 커밋 27개는 [docs/HISTORY.md](docs/HISTORY.md)에 날짜와 당시 메시지 그대로 옮겼고, 원본 소스(validator.ts, routes.ts, cityCoords.ts)는 [legacy/](legacy)에 수정 없이 두었다. 이 저장소는 그 코드를 독립 모듈로 옮기면서 순수 함수로 바꾸고 테스트, 실험, 문서를 붙인 것이다. 정리 과정에는 AI 코딩 도구(Claude Code)를 함께 썼다.

## 배경

LLM 기반 여행 일정 생성을 연구하면서 만든 모듈이다. 일정 생성 전체는 "LLM은 후보 안에서 고르기만 하고, 이동·시간·예산처럼 틀리면 안 되는 제약은 코드가 검증한다"는 구조로 설계했고, 2026년 웹·iOS·Android 서비스에 적용해 검증했다. 이 저장소는 그중 동선 부분이다.

같은 연구의 다른 모듈: [geo-zone-clustering](https://github.com/kxngv1n/geo-zone-clustering) (권역 생성), [taste-vector-scoring](https://github.com/kxngv1n/taste-vector-scoring) (개인화 점수), 여행 성향 테스트, LLM 일정 검증기 (순차 공개)

---

<sub>MIT License · © 2026 Kangbin Kim (김강빈) · 인하대학교 산업경영공학과</sub>
